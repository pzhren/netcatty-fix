"use strict";

/**
 * ZCode (智谱 Z.AI agentic CLI) turn runner — one-shot `zcode --prompt` mode.
 *
 * ZCode has no native ACP / streaming automation surface today (its desktop
 * app and TUI are interactive; the CLI exposes `zcode --prompt "<task>"` for
 * scripted single-shot runs). This driver:
 *   - spawns `<bin> --prompt <prompt>` in the target cwd,
 *   - captures stdout as the assistant reply (emitted as one text block),
 *   - is stateless: no sessionId, so the renderer replays history each turn
 *     (sdkStreamHandlers' shouldReplaySdkHistory handles this).
 *
 * Model selection is left to the CLI's own config (`zcode login` / TUI).
 */
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");

const ZCODE_TURN_TIMEOUT_MS = 30 * 60_000;
const MAX_ZCODE_OUTPUT_CHARS = 2 * 1024 * 1024;
const MAX_ZCODE_STDERR_CHARS = 64 * 1024;

function signalZcodeProcessTree(child, signal) {
  if (!child) return;
  if (process.platform === "win32" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => {});
      killer.unref?.();
      return;
    } catch {
      // fall through
    }
  }
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // fall through
    }
  }
  try { child.kill(signal); } catch { /* ignore */ }
}

function resolveZcodeCwd(cwd) {
  const raw = String(cwd || process.cwd() || ".").trim() || ".";
  try {
    return require("node:path").resolve(raw);
  } catch {
    return raw;
  }
}

function buildZcodeSpawnArgs({ prompt, systemPrompt } = {}) {
  const system = String(systemPrompt || "").trim();
  const body = String(prompt || "");
  const fullPrompt = system ? `[Host context]\n${system}\n\n[Prompt]\n${body}` : body;
  return ["--prompt", fullPrompt];
}

function formatZcodeError(stderr, message) {
  const errText = String(message || "").trim();
  const stderrText = String(stderr || "").trim();
  if (/AUTH_REQUIRED|not logged in|auth required|未登录|请先登录/i.test(`${errText}\n${stderrText}`)) {
    return "ZCode is not logged in. Run `zcode login zai` (or `zcode login bigmodel`) in a terminal, then retry.";
  }
  if (/command not found|not recognized|ENOENT/i.test(`${errText}\n${stderrText}`)) {
    return "ZCode CLI not found. Install it (`npm install -g zcode`) and ensure `zcode` is on PATH.";
  }
  const combined = [errText, stderrText].filter(Boolean).join("\n");
  return combined || "ZCode turn failed";
}

/**
 * Run one ZCode turn. Stateless: resolves after the CLI process exits.
 */
async function runZcodeTurn({
  prompt,
  systemPrompt,
  binPath,
  cwd,
  env,
  permissionMode,
  resumeSessionId,
  emitter,
  signal,
  spawnImpl,
  forceKillImpl,
}) {
  const displayName = "ZCode";
  const cliPath = String(binPath || "").trim();
  if (!cliPath) {
    emitter.emitError(
      `${displayName} CLI not found. Install it and ensure the command is on PATH, or set the path in Settings → AI → Agent.`,
    );
    return { sessionId: null, runtime: "cli" };
  }

  const childEnv = { ...(env || process.env) };
  // ZCode has no observer flag in --prompt mode; permission handling follows
  // the CLI's own defaults (non-interactive runs auto-approve like TUI yolo).
  const spawnArgs = buildZcodeSpawnArgs({ prompt, systemPrompt });

  let child;
  try {
    const spawnFn = spawnImpl || spawn;
    child = spawnFn(cliPath, spawnArgs, {
      cwd: resolveZcodeCwd(cwd),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (err) {
    emitter.emitError(formatZcodeError("", err?.message || String(err)));
    return { sessionId: null, runtime: "cli" };
  }

  const result = await new Promise((resolve) => {
    let stdoutText = "";
    let stderrText = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let settled = false;
    let timedOut = false;
    let forceKillTimer = null;
    let abortHandler = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      if (signal && abortHandler) signal.removeEventListener("abort", abortHandler);
      resolve(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      signalZcodeProcessTree(child, "SIGKILL");
    }, ZCODE_TURN_TIMEOUT_MS);
    timer.unref?.();

    abortHandler = () => {
      if (settled) return;
      signalZcodeProcessTree(child, "SIGTERM");
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        signalZcodeProcessTree(child, "SIGKILL", forceKillImpl);
      }, 1_500);
      forceKillTimer.unref?.();
    };
    if (signal) {
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }

    child.stdout?.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (stdoutBytes < MAX_ZCODE_OUTPUT_CHARS) {
        stdoutText += stdoutDecoder.write(buffer);
      }
      stdoutBytes += buffer.length;
    });
    child.stderr?.on("data", (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (stderrBytes < MAX_ZCODE_STDERR_CHARS) {
        stderrText += stderrDecoder.write(buffer);
      }
      stderrBytes += buffer.length;
    });
    child.on("error", (err) => {
      finish({ ok: false, error: formatZcodeError(stderrText, err?.message || String(err)) });
    });
    child.on("close", (code) => {
      stdoutText += stdoutDecoder.end();
      stderrText += stderrDecoder.end();
      if (signal?.aborted) {
        finish({ ok: false, aborted: true, error: "cancelled" });
        return;
      }
      if (timedOut) {
        finish({ ok: false, error: formatZcodeError(stderrText, `${displayName} turn timed out`) });
        return;
      }
      const output = stdoutText.trim();
      if (code !== 0 && !output) {
        finish({ ok: false, error: formatZcodeError(stderrText, `zcode exited with code ${code}`) });
        return;
      }
      finish({ ok: true, output });
    });
  });

  if (result.aborted) {
    return { sessionId: null, runtime: "cli" };
  }
  if (!result.ok) {
    emitter.emitError(result.error || "ZCode turn failed");
    return { sessionId: null, runtime: "cli" };
  }
  if (result.output) {
    emitter.text(result.output);
  }
  emitter.emitDone();
  return { sessionId: null, runtime: "cli" };
}

module.exports = {
  buildZcodeSpawnArgs,
  formatZcodeError,
  runZcodeTurn,
  resolveZcodeCwd,
};
