"use strict";

/**
 * Generic ACP turn runner for agents that ship a native Agent Client Protocol
 * server: `kimi acp` (Kimi Code CLI) and `qwen --acp` (Qwen Code).
 *
 * Reuses the Grok ACP protocol layer (JSON-RPC client, session establish,
 * update translation, permission auto-response) — those pieces are
 * agent-agnostic; only spawn args / auth hints differ per backend.
 *
 * Lifecycle: initialize → authenticate (only when the agent advertises
 * authMethods) → session/resume | session/load | session/new → session/prompt
 * → session/update notifications → canonical Netcatty emitter events.
 */
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const {
  createLineBuffer,
  formatGrokErrorForUser,
  resolveGrokTurnPrompt,
  emitGrokUsage,
  extractGrokAcpPromptUsage,
  shouldReportGrokProcessExitFailure,
  spawnGrokProcess,
} = require("./grokDriver.cjs");
const {
  buildGrokAcpInitializeParams,
  buildGrokAcpPromptParams,
  buildGrokAcpSessionResumeOrLoadParams,
  createJsonRpcClient,
  handleGrokAcpMessage,
  parseGrokAcpAgentCapabilities,
  planGrokAcpSessionEstablish,
  resolveGrokAcpCwd,
  toAcpMcpServers,
  signalProcessTree,
} = require("./grokAcpDriver.cjs");

const ACP_AGENT_ABORT_GRACE_MS = 1_500;
const MAX_ACP_AGENT_LINE_BYTES = 10 * 1024 * 1024;
const MAX_ACP_AGENT_STDERR_CHARS = 64 * 1024;

/**
 * Per-backend spawn config. `acpArgs` is appended verbatim after the binary —
 * keep it minimal and aligned with each CLI's documented ACP entrypoint:
 *   kimi  → `kimi acp` (Kimi Code CLI ACP server)
 *   qwen  → `qwen --acp` (Qwen Code, gemini-cli fork; older builds used
 *           `--experimental-acp`)
 */
const ACP_AGENT_BACKENDS = {
  kimi: {
    displayName: "Kimi CLI",
    acpArgs: ["acp"],
    loginHint: "kimi login",
  },
  qwen: {
    displayName: "Qwen Code",
    acpArgs: ["--acp"],
    loginHint: "qwen login",
  },
};

function getAcpAgentBackend(agentKey) {
  return ACP_AGENT_BACKENDS[String(agentKey || "").toLowerCase()] || null;
}

/**
 * Generic authenticate: only run when the agent explicitly advertises methods.
 * Kimi gates at session/new with an AUTH_REQUIRED RPC error instead of
 * authMethods; that error surfaces to the user with the login hint attached.
 */
async function authenticateAcpAgent(rpc, initResult, backend) {
  const methods = Array.isArray(initResult?.authMethods) ? initResult.authMethods : [];
  if (methods.length === 0) return { skipped: true };
  const methodId = String(methods[0]?.id || "").trim();
  if (!methodId) throw new Error(`${backend.displayName} requires login. Run \`${backend.loginHint}\` first.`);
  try {
    await rpc.request("authenticate", { methodId }, { timeoutMs: 60_000 });
  } catch (err) {
    throw new Error(
      `${backend.displayName} authentication failed. Run \`${backend.loginHint}\` first. (${err?.message || String(err)})`,
    );
  }
  return { skipped: false, methodId };
}

function buildAcpAgentSessionNewParams({
  cwd,
  injectedMcpServers,
  permissionMode,
} = {}) {
  const params = {
    cwd: resolveGrokAcpCwd(cwd),
    mcpServers: toAcpMcpServers(injectedMcpServers),
    _meta: {},
  };
  // Generic agents ignore unknown _meta fields; sending yoloMode mirrors the
  // Grok driver so non-interactive turns auto-approve tool calls when the
  // backend supports it.
  if (String(permissionMode || "confirm").toLowerCase() !== "observer") {
    params._meta.yoloMode = true;
  } else {
    params._meta.autoMode = true;
  }
  return params;
}

/**
 * Standard ACP has no system-prompt slot; prepend host context to the first
 * turn so agent profiles / workspace context still reach the model.
 */
function buildAcpAgentTurnPrompt({ systemPrompt, prompt, historySeed, resumeSessionId, establishMethod }) {
  const effectivePrompt = resolveGrokTurnPrompt({
    turnPrompt: prompt,
    historySeed,
    resumeSessionId,
    establishMethod,
  });
  const system = String(systemPrompt || "").trim();
  if (!system) return effectivePrompt;
  const body = String(effectivePrompt || "");
  return body ? `[Host context]\n${system}\n\n[Prompt]\n${body}` : `[Host context]\n${system}`;
}

function closeReasoning(state, emitter) {
  if (state?.reasoningOpen) {
    emitter.reasoningEnd();
    state.reasoningOpen = false;
  }
}

async function establishAcpAgentSession(rpc, {
  resumeSessionId,
  cwd,
  injectedMcpServers,
  permissionMode,
  agentCapabilities,
} = {}) {
  const methods = planGrokAcpSessionEstablish({ resumeSessionId, agentCapabilities });
  let lastError = null;
  for (const method of methods) {
    try {
      if (method === "new") {
        const created = await rpc.request(
          "session/new",
          buildAcpAgentSessionNewParams({ cwd, injectedMcpServers, permissionMode }),
          { timeoutMs: 30_000 },
        );
        const sessionId = created?.sessionId || created?.session_id;
        if (!sessionId) throw new Error("ACP session/new did not return a sessionId");
        return { sessionId, method: "new" };
      }
      const result = await rpc.request(
        method === "resume" ? "session/resume" : "session/load",
        buildGrokAcpSessionResumeOrLoadParams({
          sessionId: resumeSessionId,
          cwd,
          injectedMcpServers,
        }),
        { timeoutMs: 30_000 },
      );
      const sessionId = result?.sessionId || result?.session_id || resumeSessionId;
      return { sessionId, method };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("ACP session establish failed");
}

/**
 * Run one ACP turn for a generic backend (kimi / qwen).
 * Mirrors runGrokAcpTurn's process lifecycle with per-backend spawn args.
 */
async function runAcpAgentTurn({
  agentKey,
  prompt,
  systemPrompt,
  binPath,
  cwd,
  env,
  permissionMode,
  resumeSessionId,
  historySeed,
  injectedMcpServers,
  emitter,
  signal,
  spawnImpl,
  abortGraceMs = ACP_AGENT_ABORT_GRACE_MS,
  forceKillImpl,
  rpcClientFactory,
}) {
  const backend = getAcpAgentBackend(agentKey);
  if (!backend) {
    emitter.emitError(`Unknown ACP agent backend: ${agentKey}`);
    return { sessionId: resumeSessionId || null, runtime: "acp" };
  }
  const displayName = backend.displayName;
  const cliPath = String(binPath || "").trim();
  if (!cliPath) {
    emitter.emitError(
      `${displayName} CLI not found. Install it and ensure the command is on PATH, or set the path in Settings → AI → Agent.`,
    );
    return { sessionId: resumeSessionId || null, runtime: "acp" };
  }

  const effectiveCwd = resolveGrokAcpCwd(cwd);
  const childEnv = { ...(env || process.env) };
  const spawnArgs = [...backend.acpArgs];

  const state = {
    sessionId: resumeSessionId || null,
    reasoningOpen: false,
    streamedAssistantText: false,
    failed: false,
    turnCompleted: false,
    acceptUpdates: false,
    autoAllowPermissions: String(permissionMode || "confirm").toLowerCase() !== "observer",
    promptRequestId: null,
    writeResponse: null,
  };

  // Test inject path: pure RPC loop without process.
  if (typeof rpcClientFactory === "function") {
    const client = rpcClientFactory({ state, emitter });
    try {
      const initResult = await client.request("initialize", buildGrokAcpInitializeParams());
      await authenticateAcpAgent(client, initResult, backend);
      const established = await establishAcpAgentSession(client, {
        resumeSessionId,
        cwd: effectiveCwd,
        injectedMcpServers,
        permissionMode,
        agentCapabilities: parseGrokAcpAgentCapabilities(initResult),
      });
      state.sessionId = established.sessionId;
      emitter.sessionId?.(established.sessionId);
      const effectivePrompt = buildAcpAgentTurnPrompt({
        systemPrompt,
        prompt,
        historySeed,
        resumeSessionId,
        establishMethod: established.method,
      });
      state.acceptUpdates = true;
      const promptResult = await client.request(
        "session/prompt",
        buildGrokAcpPromptParams(state.sessionId, effectivePrompt),
      );
      state.turnCompleted = true;
      emitGrokUsage(emitter, extractGrokAcpPromptUsage(promptResult));
      closeReasoning(state, emitter);
      if (!state.failed && !signal?.aborted) emitter.emitDone();
    } catch (err) {
      if (!state.failed && !signal?.aborted) {
        state.failed = true;
        emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
      }
    }
    return { sessionId: state.sessionId, runtime: "acp" };
  }

  let child;
  try {
    child = spawnGrokProcess(spawnImpl, cliPath, spawnArgs, {
      cwd: effectiveCwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (err) {
    emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
    return { sessionId: state.sessionId, runtime: "acp" };
  }

  let stderrText = "";
  let stderrBytes = 0;
  let stderrTruncated = false;
  let stderrEnded = false;
  const stderrDecoder = new StringDecoder("utf8");
  let settled = false;
  let forceKillTimer = null;
  let abortHandler = null;
  let rpc = null;

  const isBenignStdinError = (err) => {
    const code = err?.code;
    return code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
  };
  const failTurnFromStdin = (err) => {
    if (settled || state.failed || signal?.aborted || state.turnCompleted) return;
    if (isBenignStdinError(err)) return;
    state.failed = true;
    emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
    try { rpc?.rejectAll?.(err || new Error(`${displayName} ACP stdin error`)); } catch { /* ignore */ }
  };
  if (typeof child.stdin?.on === "function") {
    child.stdin.on("error", (err) => {
      if (isBenignStdinError(err) || settled || state.failed || signal?.aborted || state.turnCompleted) return;
      failTurnFromStdin(err);
    });
  }

  const writeLine = (line) => {
    const stdin = child?.stdin;
    if (!stdin || stdin.destroyed || stdin.writable === false) return;
    try {
      stdin.write(line, (err) => {
        if (err) failTurnFromStdin(err);
      });
    } catch (err) {
      failTurnFromStdin(err);
    }
  };

  state.writeResponse = (id, result) => {
    writeLine(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  };

  rpc = createJsonRpcClient({
    write: writeLine,
    onMessage: (message, pending) => {
      if (signal?.aborted) return;
      handleGrokAcpMessage(message, { emitter, state, pending });
    },
  });

  const originalRequest = rpc.request.bind(rpc);
  rpc.request = (method, params, options) => {
    const idBefore = rpc.getNextId();
    if (method === "session/prompt") {
      state.promptRequestId = idBefore;
    }
    return originalRequest(method, params, options);
  };

  const lineBuffer = createLineBuffer((line) => {
    if (signal?.aborted) return;
    try {
      rpc.handleLine(line);
    } catch (err) {
      if (!state.failed) {
        state.failed = true;
        emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
      }
    }
  }, MAX_ACP_AGENT_LINE_BYTES);

  child.stdout?.on("data", (chunk) => {
    if (signal?.aborted) return;
    try {
      lineBuffer.push(chunk);
    } catch (err) {
      if (!state.failed) {
        state.failed = true;
        emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
      }
      signalProcessTree(child, "SIGKILL", forceKillImpl);
    }
  });
  child.stderr?.on("data", (chunk) => {
    if (signal?.aborted) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    const remaining = Math.max(0, MAX_ACP_AGENT_STDERR_CHARS - stderrBytes);
    const accepted = buffer.length <= remaining ? buffer : buffer.subarray(0, remaining);
    if (accepted.length > 0) stderrText += stderrDecoder.write(accepted);
    stderrBytes += accepted.length;
    if (accepted.length < buffer.length) stderrTruncated = true;
  });

  const closePromise = new Promise((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKillTimer);
      if (!signal?.aborted) {
        try { lineBuffer.flush(); } catch { /* ignore */ }
      }
      resolve();
    };
    child.on("error", (err) => {
      if (!state.failed && !signal?.aborted) {
        state.failed = true;
        emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, err?.message || String(err)));
      }
      rpc.rejectAll(err || new Error(`${displayName} ACP process error`));
      finish();
    });
    child.on("close", (code, exitSignal) => {
      if (!stderrEnded) {
        stderrEnded = true;
        if (!stderrTruncated || stderrDecoder.lastNeed === 0) stderrText += stderrDecoder.end();
      }
      if (shouldReportGrokProcessExitFailure(state, signal, code, exitSignal)) {
        const stderr = stderrText.trim();
        const detail = code != null && code !== 0
          ? `exited with code ${code}`
          : (exitSignal ? `terminated by signal ${exitSignal}` : "exited before the turn completed");
        state.failed = true;
        emitter.emitError(formatAcpAgentError(
          displayName,
          backend.loginHint,
          stderr || `${displayName} ACP ${detail}`,
        ));
      }
      rpc.rejectAll(new Error(`${displayName} ACP process closed`));
      finish();
    });

    let terminationStarted = false;
    abortHandler = () => {
      if (settled || terminationStarted) return;
      terminationStarted = true;
      if (state.sessionId) {
        try {
          rpc.notify("session/cancel", { sessionId: state.sessionId });
        } catch { /* ignore */ }
      }
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        signalProcessTree(child, "SIGKILL", forceKillImpl);
        finish();
      }, Math.max(0, abortGraceMs));
      forceKillTimer.unref?.();
      signalProcessTree(child, "SIGTERM");
      try { child.stdin?.end(); } catch { /* ignore */ }
    };
    if (signal) {
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }
  });

  try {
    const initResult = await rpc.request(
      "initialize",
      buildGrokAcpInitializeParams(),
      { timeoutMs: 30_000 },
    );
    await authenticateAcpAgent(rpc, initResult, backend);

    const established = await establishAcpAgentSession(rpc, {
      resumeSessionId,
      cwd: effectiveCwd,
      injectedMcpServers,
      permissionMode,
      agentCapabilities: parseGrokAcpAgentCapabilities(initResult),
    });
    state.sessionId = established.sessionId;
    emitter.sessionId?.(established.sessionId);
    const effectivePrompt = buildAcpAgentTurnPrompt({
      systemPrompt,
      prompt,
      historySeed,
      resumeSessionId,
      establishMethod: established.method,
    });

    state.acceptUpdates = true;
    await rpc.request(
      "session/prompt",
      buildGrokAcpPromptParams(state.sessionId, effectivePrompt),
      { timeoutMs: 30 * 60_000 },
    );
  } catch (err) {
    if (!state.failed && !signal?.aborted) {
      state.failed = true;
      const message = err?.message || String(err);
      const stderr = stderrText.trim();
      emitter.emitError(formatAcpAgentError(
        displayName,
        backend.loginHint,
        stderr && !message.includes(stderr) ? `${message} (${stderr})` : message,
      ));
    }
  } finally {
    try { child.stdin?.end(); } catch { /* ignore */ }
    if (!settled && child.exitCode == null && !child.killed) {
      signalProcessTree(child, "SIGTERM", forceKillImpl);
    }
    await closePromise;
    if (signal) signal.removeEventListener("abort", abortHandler);
  }

  closeReasoning(state, emitter);
  if (signal?.aborted) {
    // User cancel.
  } else if (state.failed) {
    // Already reported.
  } else if (state.turnCompleted) {
    emitter.emitDone();
  } else {
    state.failed = true;
    emitter.emitError(formatAcpAgentError(displayName, backend.loginHint, `${displayName} ACP ended before the turn completed`));
  }

  return { sessionId: state.sessionId, runtime: "acp" };
}

/**
 * Attach a login hint to common auth failures so users know the fix.
 */
function formatAcpAgentError(displayName, loginHint, message) {
  const text = String(message || "").trim();
  if (/AUTH_REQUIRED|not logged in|auth required|unauthenticated|需要登录/i.test(text)) {
    return `${displayName} is not logged in. Run \`${loginHint}\` in a terminal, then retry.`;
  }
  return text || `${displayName} turn failed`;
}

module.exports = {
  ACP_AGENT_BACKENDS,
  authenticateAcpAgent,
  buildAcpAgentSessionNewParams,
  buildAcpAgentTurnPrompt,
  establishAcpAgentSession,
  formatAcpAgentError,
  getAcpAgentBackend,
  runAcpAgentTurn,
};
