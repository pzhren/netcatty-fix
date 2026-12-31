"use strict";

/**
 * monitorServerBridge — phone monitoring for AI agent conversations.
 *
 * Runs a small read-mostly HTTP server from the main process:
 *   GET  /                → dashboard page (token required)
 *   GET  /api/status      → { enabled, port, token, urls }
 *   GET  /api/config      → monitor config
 *   POST /api/config      → merge config (restarts server if needed)
 *   GET  /api/sessions    → latest AI session snapshot (pushed from renderer)
 *   POST /api/send        → forward remote message to the renderer
 *   POST /api/stop        → ask the renderer to stop streaming a session
 *
 * Supervisor Agent (in-app, visible & manually stoppable):
 *   GET  /api/supervisor         → authoritative supervisor session state
 *   POST /api/supervisor/start   → begin a rule-driven supervisor run
 *   POST /api/supervisor/stop    → manual kill switch (blocks all dispatch)
 *   POST /api/supervisor/clear   → reset the transcript
 *   POST /api/supervisor/complete→ think mode: LLM brain decided the goal is met
 *   POST /api/supervisor/event   → append a supervisor note / external event
 *
 * `POST /api/send` is guarded by the supervisor halt flag, so a manual stop
 * also stops an external CLI supervisor driving the same dashboard. Every
 * dispatch opens a round and every new assistant message from the pushed
 * snapshot closes it, producing the two-party transcript shown in the UI.
 *
 * Security: every route requires the per-install random `token`. The server is
 * intended for LAN / VPN (Tailscale) use only — never expose it to the public
 * internet.
 */

const http = require("http");
const https = require("https");
const { loadOrCreateMonitorCert } = require("./monitorTls.cjs");
const { transcribeAudio } = require("./monitorStt.cjs");
const crypto = require("crypto");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { renderMonitorDashboardHtml } = require("./monitorDashboard.cjs");
const {
  createLocalArtifactCache,
  extractLoopbackUrls,
  isLoopbackHttpUrl,
} = require("./monitorLocalArtifactCache.cjs");
const supervisor = require("./supervisorSession.cjs");
const streamHub = require("./monitorStreamHub.cjs");

const SUPERVISOR_STATE_FILE = "supervisor-session.json";
const SUPERVISOR_HISTORY_FILE = "supervisor-history.json";
// Session snapshots used to live only in memory, so restarting the app (or a
// deploy) wiped them and the phone dashboard showed "no snapshot" until the
// desktop AI panel happened to mount and push again. Persist the last good
// snapshot so the dashboard has data immediately after any restart.
const MONITOR_SNAPSHOT_FILE = "monitor-snapshot.json";
const MAX_PERSISTED_SNAPSHOT_CHARS = 8 * 1024 * 1024;
const SNAPSHOT_PERSIST_THROTTLE_MS = 1500;
// Remote /api/send commands used to be fire-and-forget broadcasts: if the AI
// side panel was not mounted (e.g. the user sat on the "AI 监控台" tab), the
// message reached the main process but nobody executed it, so the phone saw
// "sent" with no update forever. Queue + ack makes delivery durable.
const MONITOR_PENDING_SENDS_FILE = "monitor-pending-sends.json";
const MAX_PENDING_SENDS = 100;

function createMonitorServerBridge({ app }) {
  let config = null;
  let server = null;
  let httpsServer = null;
  let httpsReady = false;
  let latestSnapshot = null;
  // Durable cache for loopback artifact links in chat (SVG/PNG/HTML) so both
  // desktop and phone render images inline without 127.0.0.1 / expiry issues.
  const localArtifacts = createLocalArtifactCache({
    cacheDir: path.join(app.getPath("userData"), "artifact-cache"),
  });
  const pendingArtifactUrls = new Set();
  let artifactScanTimer = null;
  let pendingSends = [];
  const pendingSteers = new Map();
  // Remember recently accepted clientIds even after ack, so a phone retry
  // arriving after the command was delivered does not dispatch a duplicate.
  const seenClientIds = new Map();
  const CLIENT_ID_TTL_MS = 60 * 60 * 1000;
  let supervisorState = supervisor.createInitialState();
  // Message ids already turned into transcript events. Bounded so a long-lived
  // instance cannot grow without limit.
  const seenReplyKeys = new Set();
  const MAX_SEEN_REPLY_KEYS = 800;
  // Single runtime leader across windows (heartbeat based, no extra service).
  let runtimeLeader = null;

  const getConfigFilePath = () => path.join(app.getPath("userData"), "monitor-config.json");
  const getSupervisorStateFilePath = () => path.join(app.getPath("userData"), SUPERVISOR_STATE_FILE);
  const getSupervisorHistoryFilePath = () => path.join(app.getPath("userData"), SUPERVISOR_HISTORY_FILE);
  const getSnapshotFilePath = () => path.join(app.getPath("userData"), MONITOR_SNAPSHOT_FILE);
  const getPendingSendsFilePath = () => path.join(app.getPath("userData"), MONITOR_PENDING_SENDS_FILE);
  let lastSnapshotPersistAt = 0;

  /** Durable remote-command queue. Corrupt / oversized files degrade to empty. */
  function loadPendingSends() {
    try {
      const parsed = JSON.parse(fs.readFileSync(getPendingSendsFilePath(), "utf8"));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item) => item && typeof item.id === "string" && typeof item.text === "string")
        .slice(-MAX_PENDING_SENDS);
    } catch {
      return [];
    }
  }

  function savePendingSends() {
    try {
      fs.writeFileSync(getPendingSendsFilePath(), JSON.stringify(pendingSends), "utf8");
    } catch (err) {
      console.warn("[Monitor] Failed to persist pending sends:", err?.message || err);
    }
  }

  function enqueuePendingSend(cmd) {
    pendingSends.push(cmd);
    if (pendingSends.length > MAX_PENDING_SENDS) pendingSends = pendingSends.slice(-MAX_PENDING_SENDS);
    savePendingSends();
  }

  function ackPendingSend(id) {
    const before = pendingSends.length;
    pendingSends = pendingSends.filter((item) => item.id !== id);
    if (pendingSends.length !== before) savePendingSends();
    return pendingSends.length !== before;
  }

  /** Restore the last good snapshot on boot; corrupt / stale files are ignored. */
  function loadPersistedSnapshot() {
    try {
      const parsed = JSON.parse(fs.readFileSync(getSnapshotFilePath(), "utf8"));
      if (parsed && Array.isArray(parsed.sessions)) return parsed;
    } catch {}
    return null;
  }

  /** Throttled best-effort write. Never blocks the push path or throws upward. */
  function persistSnapshot(payload) {
    const now = Date.now();
    if (now - lastSnapshotPersistAt < SNAPSHOT_PERSIST_THROTTLE_MS) return;
    lastSnapshotPersistAt = now;
    try {
      let body = JSON.stringify(payload);
      if (body.length > MAX_PERSISTED_SNAPSHOT_CHARS) {
        body = JSON.stringify({
          savedAt: payload.savedAt || null,
          streamingIds: payload.streamingIds || [],
          sessions: (payload.sessions || []).map((session) => ({
            ...session,
            messages: (session.messages || []).slice(-20),
          })),
        });
      }
      if (body.length > MAX_PERSISTED_SNAPSHOT_CHARS) return;
      fs.writeFileSync(getSnapshotFilePath(), body, "utf8");
    } catch (err) {
      console.warn("[Monitor] Failed to persist snapshot:", err?.message || err);
    }
  }

  /** Archived supervisor runs. Loaded lazily so a corrupt file never blocks boot. */
  let supervisorHistory = null;

  function ensureSupervisorHistory() {
    if (supervisorHistory) return supervisorHistory;
    try {
      const raw = fs.readFileSync(getSupervisorHistoryFilePath(), "utf8");
      supervisorHistory = supervisor.normalizeRunHistory(JSON.parse(raw));
    } catch {
      supervisorHistory = [];
    }
    return supervisorHistory;
  }

  function saveSupervisorHistory() {
    try {
      fs.writeFileSync(getSupervisorHistoryFilePath(), JSON.stringify(supervisorHistory || []), "utf8");
    } catch (err) {
      console.warn("[Monitor] Failed to save supervisor history:", err?.message || err);
    }
  }

  /**
   * Detach the current run into the history list before it is overwritten by a
   * new run or a clear. Without this, "新建会话" would erase the transcript —
   * the supervisor console has only one live slot.
   */
  function archiveSupervisorRun(now = Date.now()) {
    if (!supervisor.hasArchiveContent(supervisorState)) return false;
    supervisorHistory = supervisor.pushRunHistory(ensureSupervisorHistory(), supervisorState, now);
    saveSupervisorHistory();
    return true;
  }

  function supervisorHistoryList() {
    return { ok: true, runs: supervisor.summarizeRunHistory(ensureSupervisorHistory()) };
  }

  function supervisorHistoryRun(id) {
    const key = typeof id === "string" ? id : "";
    if (!key) return { ok: false, error: "missing-id", run: null };
    const run = ensureSupervisorHistory().find((item) => item.id === key) || null;
    return run ? { ok: true, run } : { ok: false, error: "not-found", run: null };
  }

  function loadSupervisorState() {
    try {
      const raw = fs.readFileSync(getSupervisorStateFilePath(), "utf8");
      supervisorState = supervisor.normalizeState(JSON.parse(raw));
      // A persisted "running" state cannot survive a restart: the round driver
      // lived in the previous process and is gone, so budget/stall guards
      // (evaluated only at round completion) would never fire again. The run
      // would stay "running" forever — phantom banner on every new chat, and
      // wall clock far over budget. Demote it to a stopped run at restore.
      if (supervisorState.status === "running") {
        supervisorState = supervisor.stopSession(
          supervisorState,
          { reason: "应用重启，运行中断", actor: "system" },
          Date.now(),
        );
        saveSupervisorState();
      }
    } catch {
      supervisorState = supervisor.createInitialState();
    }
  }

  function saveSupervisorState() {
    try {
      fs.writeFileSync(getSupervisorStateFilePath(), JSON.stringify(supervisorState), "utf8");
    } catch (err) {
      console.warn("[Monitor] Failed to save supervisor state:", err?.message || err);
    }
  }

  function publishSupervisorState(next, { persist = true } = {}) {
    supervisorState = next;
    if (persist) saveSupervisorState();
    broadcast("netcatty:supervisor:state", supervisorState);
    return supervisorState;
  }

  /** Supervisor-facing mutation helpers shared by IPC and HTTP routes. */
  function supervisorStart(payload, now = Date.now()) {
    // An explicit start always begins a fresh run. This also lets the user take
    // over a passive session that an external CLI opened via /api/send.
    // A follow-up run (preserveHistory) keeps its transcript; anything else
    // replaces the live slot, so archive it first to keep the history intact.
    if (!(payload && payload.preserveHistory)) archiveSupervisorRun(now);
    seenReplyKeys.clear();
    return { ok: true, state: publishSupervisorState(supervisor.startSession(supervisorState, payload, now)) };
  }

  function supervisorStop(payload, now = Date.now()) {
    const stopped = publishSupervisorState(supervisor.stopSession(supervisorState, payload, now));
    // Abort the currently streaming turn so "stop" takes effect immediately,
    // not only at the next round boundary.
    if (stopped.targetSessionId) {
      broadcast("netcatty:monitor:stop", { sessionId: stopped.targetSessionId });
    }
    return { ok: true, state: stopped };
  }

  function supervisorClear(now = Date.now()) {
    // 新建会话 / 清空记录: the live transcript moves to the run history instead
    // of being dropped, so the previous supervisor conversation stays readable.
    archiveSupervisorRun(now);
    seenReplyKeys.clear();
    return { ok: true, state: publishSupervisorState(supervisor.createInitialState()) };
  }

  function supervisorNote(payload, now = Date.now()) {
    const next = supervisor.appendEvent(supervisorState, {
      actor: (payload && payload.actor) || "system",
      kind: (payload && payload.kind) || "note",
      text: (payload && payload.text) || "",
      round: Number.isFinite(payload && payload.round) && (payload && payload.round) > 0 ? payload.round : null,
    }, now);
    return { ok: true, state: publishSupervisorState(next) };
  }

  /** Think mode: the LLM brain decided the goal is achieved. */
  function supervisorComplete(payload, now = Date.now()) {
    if (supervisorState.status === "idle") return { ok: false, error: "not-running", state: supervisorState };
    const reason = (payload && payload.reason) || "监管大脑判定任务已完成";
    const finished = publishSupervisorState(supervisor.finishSession(supervisorState, "completed", reason, now));
    if (finished.targetSessionId) {
      broadcast("netcatty:monitor:stop", { sessionId: finished.targetSessionId });
    }
    return { ok: true, state: finished };
  }

  function supervisorDispatch(payload, now = Date.now()) {
    const result = supervisor.recordDispatch(supervisorState, payload, now);
    if (result.blocked) return { ok: false, error: result.blocked, state: supervisorState };
    return { ok: true, round: result.round, state: publishSupervisorState(result.state) };
  }

  function supervisorReply(payload, now = Date.now()) {
    return { ok: true, state: publishSupervisorState(supervisor.recordReply(supervisorState, payload, now)) };
  }

  /** Runtime budget tuning while a run is active (round / wall-clock limits). */
  function supervisorUpdateBudget(payload, now = Date.now()) {
    return { ok: true, state: publishSupervisorState(supervisor.updateBudget(supervisorState, payload, now)) };
  }

  /** Runtime task-Agent model tuning: applied to the next dispatch of this run. */
  function supervisorUpdateTaskModel(payload, now = Date.now()) {
    return { ok: true, state: publishSupervisorState(supervisor.updateTaskModel(supervisorState, payload, now)) };
  }

  /**
   * Derive agent replies from the pushed snapshot. This is the only place where
   * both in-app and external-CLI dispatches converge, so the transcript always
   * reflects the real conversation without requiring either side to report it.
   */
  function ingestSupervisorReplies(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.sessions)) return;
    if (supervisorState.status === "idle" || supervisorState.halted) return;
    // Only close a round that a dispatch opened. Without this guard, clearing
    // the transcript would immediately re-ingest the session's historical
    // last assistant message as a brand new reply.
    if (!supervisorState.rounds.some((round) => !round.completedAt)) return;
    const targetId = supervisorState.targetSessionId;
    if (!targetId) return;
    const session = snapshot.sessions.find((item) => item && item.id === targetId);
    if (!session || !Array.isArray(session.messages)) return;
    const streaming = new Set(Array.isArray(snapshot.streamingIds) ? snapshot.streamingIds : []);
    if (streaming.has(targetId)) return;
    for (let index = session.messages.length - 1; index >= 0; index -= 1) {
      const message = session.messages[index];
      if (!message || message.role !== "assistant") continue;
      const key = `${targetId}:${message.id || `i${index}`}`;
      if (seenReplyKeys.has(key)) break;
      seenReplyKeys.add(key);
      if (seenReplyKeys.size > MAX_SEEN_REPLY_KEYS) {
        const oldest = seenReplyKeys.values().next().value;
        if (oldest !== undefined) seenReplyKeys.delete(oldest);
      }
      supervisorState = publishSupervisorState(supervisor.recordReply(supervisorState, {
        text: message.content || "",
        result: supervisor.classifyAssistantMessage(message),
        key,
      }, Date.now()), { persist: false });
      break;
    }
    saveSupervisorState();
  }

  function generateToken() {
    return crypto.randomBytes(16).toString("hex");
  }

  function loadConfig() {
    if (config) return config;
    const defaults = {
      enabled: true,
      port: 8787,
      token: generateToken(),
    };
    try {
      const raw = fs.readFileSync(getConfigFilePath(), "utf8");
      const parsed = JSON.parse(raw);
      config = { ...defaults, ...parsed };
    } catch {
      config = defaults;
    }
    // Legacy push config (Bark / WeCom) was removed; strip stale keys from old files.
    for (const legacy of ["barkKey", "barkServer", "wecomWebhookUrl", "pushOnComplete", "pushOnError", "pushOnStop"]) {
      delete config[legacy];
    }
    if (typeof config.token !== "string" || !config.token) {
      config.token = defaults.token;
    }
    return config;
  }

  function saveConfig() {
    try {
      fs.writeFileSync(getConfigFilePath(), JSON.stringify(config, null, 2), "utf8");
    } catch (err) {
      console.warn("[Monitor] Failed to save config:", err?.message || err);
    }
  }

  function getHttpsPort() {
    return Number(config?.httpsPort) || Number(config?.port || 8787) + 1;
  }

  function getLanIpv4List() {
    const ips = [];
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const iface of ifaces[name] || []) {
        if (iface.family === "IPv4" && !iface.internal && !ips.includes(iface.address)) ips.push(iface.address);
      }
    }
    return ips;
  }

  function getLanAddresses() {
    const urls = [];
    for (const ip of getLanIpv4List()) {
      urls.push(`http://${ip}:${config.port}/?token=${config.token}`);
    }
    return urls;
  }

  function getHttpsUrls() {
    const p = httpsReady ? getHttpsPort() : getHttpsPort();
    return getLanIpv4List().map((ip) => `https://${ip}:${p}/?token=${config.token}`);
  }

  function startHttpsServer() {
    if (httpsServer) {
      try { httpsServer.close(); } catch {}
      httpsServer = null;
    }
    httpsReady = false;
    try {
      const { keyPem, certPem } = loadOrCreateMonitorCert(app.getPath("userData"), {
        ips: getLanIpv4List(),
        hostnames: [os.hostname()],
      });
      const srv = https.createServer({ key: keyPem, cert: certPem }, handleRequest);
      srv.on("error", (err) => {
        httpsReady = false;
        console.warn("[Monitor] HTTPS server error:", err?.message || err);
      });
      const p = getHttpsPort();
      srv.listen(p, "0.0.0.0", () => {
        httpsReady = true;
        console.log(`[Monitor] HTTPS dashboard listening on :${p}`);
      });
      httpsServer = srv;
    } catch (err) {
      console.warn("[Monitor] Failed to start HTTPS server:", err?.message || err);
      httpsServer = null;
      httpsReady = false;
    }
  }

  function startServer() {
    stopServer();
    if (!config.enabled) return;
    try {
      server = http.createServer(handleRequest);
      server.on("error", (err) => {
        console.warn("[Monitor] HTTP server error:", err?.message || err);
        server = null;
      });
      server.listen(config.port, "0.0.0.0", () => {
        console.log(`[Monitor] Dashboard listening on :${config.port}`);
      });
    } catch (err) {
      console.warn("[Monitor] Failed to start HTTP server:", err?.message || err);
      server = null;
    }
    // Parallel HTTPS listener on port+1 so mobile browsers grant mic permission.
    startHttpsServer();
  }

  function stopServer() {
    streamHub.closeAll();
    if (server) {
      try { server.close(); } catch {}
      server = null;
    }
    if (httpsServer) {
      try { httpsServer.close(); } catch {}
      httpsServer = null;
    }
    httpsReady = false;
  }

  function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > 512 * 1024) {
          reject(new Error("payload too large"));
          req.destroy();
        }
      });
      req.on("end", () => {
        if (!data) return resolve({});
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(new Error("invalid JSON body"));
        }
      });
      req.on("error", reject);
    });
  }

  function readRawBody(req, maxBytes = 15 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error("audio payload too large"));
          try { req.destroy(); } catch {}
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function authorized(urlObj) {
    return urlObj.searchParams.get("token") === config.token;
  }

  async function handleRequest(req, res) {
    let urlObj;
    try {
      urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      return sendJson(res, 400, { error: "bad request" });
    }

    if (!authorized(urlObj)) {
      return sendJson(res, 403, { error: "invalid token" });
    }

    const route = `${req.method} ${urlObj.pathname}`;
    try {
      if (req.method === "GET" && (urlObj.pathname === "/" || urlObj.pathname === "/index.html")) {
        // Inline the current snapshot so the very first paint already shows
        // sessions. Mobile Safari frequently suspends fetch / rAF / timers on
        // home-screen and bfcache-restored pages, so HTTP polling alone was
        // leaving a permanent empty shell even with a valid snapshot server-side.
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache",
          "Expires": "0",
        });
        return res.end(renderMonitorDashboardHtml(
          latestSnapshot
            ? { ...latestSnapshot, artifacts: localArtifacts.getMap() }
            : { savedAt: null, sessions: [], streamingIds: [], artifacts: localArtifacts.getMap() },
          { httpsPort: getHttpsPort() },
        ));
      }
      // SSE: real-time push of session snapshots + live agent stream tokens.
      if (req.method === "GET" && urlObj.pathname === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write(": connected\n\n");
        if (latestSnapshot) {
          try { res.write(`data: ${JSON.stringify({ type: "snapshot", ...latestSnapshot })}\n\n`); } catch {}
        }
        streamHub.addClient(res);
        const heartbeat = setInterval(() => {
          try { res.write(": ping\n\n"); } catch { cleanup(); }
        }, 25000);
        const cleanup = () => {
          clearInterval(heartbeat);
          streamHub.removeClient(res);
          try { res.end(); } catch {}
        };
        req.on("close", cleanup);
        req.on("error", cleanup);
        return;
      }
      if (req.method === "GET" && urlObj.pathname === "/api/status") {
        return sendJson(res, 200, {
          enabled: config.enabled,
          port: config.port,
          token: config.token,
          urls: getLanAddresses(),
          httpsPort: httpsReady ? getHttpsPort() : getHttpsPort(),
          httpsUrls: getHttpsUrls(),
          snapshotAt: latestSnapshot?.savedAt || null,
          pendingSends: pendingSends.length,
          supervisor: { status: supervisorState.status, halted: supervisorState.halted },
        });
      }
      if (req.method === "GET" && urlObj.pathname === "/api/supervisor") {
        return sendJson(res, 200, supervisorState);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/start") {
        return sendJson(res, 200, supervisorStart(await readBody(req)).state);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/stop") {
        return sendJson(res, 200, supervisorStop(await readBody(req)).state);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/clear") {
        return sendJson(res, 200, supervisorClear().state);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/event") {
        return sendJson(res, 200, supervisorNote(await readBody(req)).state);
      }
      if (req.method === "GET" && urlObj.pathname === "/api/supervisor/history") {
        return sendJson(res, 200, supervisorHistoryList());
      }
      if (req.method === "GET" && urlObj.pathname === "/api/supervisor/history/run") {
        return sendJson(res, 200, supervisorHistoryRun(urlObj.searchParams.get("id")));
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/dispatch") {
        const result = supervisorDispatch(await readBody(req));
        if (!result.ok) return sendJson(res, 409, { error: `supervisor ${result.error}`, state: result.state });
        return sendJson(res, 200, result.state);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/reply") {
        return sendJson(res, 200, supervisorReply(await readBody(req)).state);
      }
      if (req.method === "POST" && urlObj.pathname === "/api/supervisor/complete") {
        return sendJson(res, 200, supervisorComplete(await readBody(req)).state);
      }
      if (req.method === "GET" && urlObj.pathname === "/api/config") {
        return sendJson(res, 200, { ...config });
      }
      if (req.method === "POST" && urlObj.pathname === "/api/config") {
        const patch = await readBody(req);
        const allowedKeys = ["enabled", "port"];
        const needsRestart = patch.port !== undefined && Number(patch.port) !== config.port;
        for (const key of allowedKeys) {
          if (patch[key] !== undefined) config[key] = patch[key];
        }
        saveConfig();
        if (needsRestart || patch.enabled !== undefined) startServer();
        return sendJson(res, 200, { ok: true, config: { ...config } });
      }
      if (req.method === "GET" && urlObj.pathname === "/api/sessions") {
        const base = latestSnapshot || { savedAt: null, sessions: [], streamingIds: [] };
        return sendJson(res, 200, { ...base, artifacts: localArtifacts.getMap() });
      }
      // Serve cached local artifact files (SVG/PNG/HTML) to phone over LAN.
      if (req.method === "GET" && urlObj.pathname.startsWith("/api/artifact-cache/")) {
        const fileName = decodeURIComponent(urlObj.pathname.slice("/api/artifact-cache/".length));
        const file = localArtifacts.readCachedFile(fileName);
        if (!file) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("not found");
        }
        res.writeHead(200, {
          "Content-Type": file.contentType,
          "Cache-Control": "private, max-age=86400",
        });
        return res.end(file.body);
      }
      // Fallback live proxy for loopback links on phone (only 127.0.0.1 / localhost).
      if (req.method === "GET" && urlObj.pathname === "/api/loopback") {
        const target = urlObj.searchParams.get("u") || "";
        if (!isLoopbackHttpUrl(target)) return sendJson(res, 400, { error: "loopback only" });
        return proxyLoopbackRequest(target, res, 3);
      }
      // Phone voice input: upload raw recorded audio -> local STT transcription.
      if (req.method === "POST" && urlObj.pathname === "/api/stt") {
        try {
          const audio = await readRawBody(req);
          const ext = urlObj.searchParams.get("ext") || "webm";
          const mime = req.headers["content-type"] || undefined;
          const result = await transcribeAudio({ audioBuffer: audio, ext, mimeType: mime });
          return sendJson(res, 200, { ok: true, text: result.text, model: result.model });
        } catch (err) {
          return sendJson(res, 502, { error: String(err?.message || err) });
        }
      }
      if (req.method === "POST" && urlObj.pathname === "/api/send") {
        const body = await readBody(req);
        const text = String(body.text || "").trim();
        if (!text) return sendJson(res, 400, { error: "text required" });
        const out = dispatchSendCommand({
          sessionId: body.sessionId ? String(body.sessionId) : null,
          text,
          source: body.source ? String(body.source).slice(0, 40) : "external",
          clientId: body.clientId ? String(body.clientId).slice(0, 80) : null,
        });
        return sendJson(res, out.statusCode, out.body);
      }
      // Mid-turn steer ("插队", 2026-12-30 user request, WorkBuddy-like):
      // 1) Try native steer via renderer AgentRuntime.steerTurn (Codex App Server).
      // 2) If unsupported / inactive / timeout, fall back server-side to
      //    interrupt-and-send: stop current turn, wait until streamingIds no
      //    longer contains sessionId, then run the exact durable send pipeline
      //    (so desktop handleSend's isStreaming guard never silently drops it).
      if (req.method === "POST" && urlObj.pathname === "/api/steer") {
        const body = await readBody(req);
        const text = String(body.text || "").trim();
        const sessionId = body.sessionId ? String(body.sessionId) : "";
        const clientId = body.clientId ? String(body.clientId).slice(0, 80) : null;
        if (!text || !sessionId) return sendJson(res, 400, { error: "sessionId and text required" });

        const steerId = "s-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
        broadcast("netcatty:monitor:ensure-ai-panel", { sessionId });
        const steerResult = await new Promise((resolve) => {
          const timer = setTimeout(() => {
            pendingSteers.delete(steerId);
            resolve({ status: "timeout" });
          }, 8000);
          pendingSteers.set(steerId, {
            sessionId,
            resolve: (r) => { clearTimeout(timer); pendingSteers.delete(steerId); resolve(r || { status: "failed" }); },
          });
          setTimeout(() => {
            if (!pendingSteers.has(steerId)) return;
            broadcast("netcatty:monitor:steer", { id: steerId, sessionId, text, clientId });
          }, 120);
        });

        if (steerResult && steerResult.status === "accepted") {
          return sendJson(res, 200, { ok: true, mode: "steer", status: "accepted" });
        }

        // Fallback: interrupt current turn then durable send once stream clears.
        broadcast("netcatty:monitor:ensure-ai-panel", { sessionId });
        broadcast("netcatty:monitor:stop", { sessionId });
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
          const ids = (latestSnapshot && Array.isArray(latestSnapshot.streamingIds)) ? latestSnapshot.streamingIds : [];
          if (!ids.includes(sessionId)) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        const out = dispatchSendCommand({
          sessionId, text, source: "phone-steer-interrupt", clientId,
        });
        return sendJson(res, out.statusCode, {
          ...out.body,
          mode: "interrupt-send",
          steerStatus: (steerResult && steerResult.status) || "timeout",
        });
      }
      if (req.method === "POST" && urlObj.pathname === "/api/send/ack") {
        const body = await readBody(req);
        return sendJson(res, 200, { ok: ackPendingSend(String(body.id || "")) });
      }
      if (req.method === "GET" && urlObj.pathname === "/api/pending-sends") {
        return sendJson(res, 200, { ok: true, commands: pendingSends.slice() });
      }
      if (req.method === "POST" && urlObj.pathname === "/api/stop") {
        const body = await readBody(req);
        broadcast("netcatty:monitor:stop", { sessionId: body.sessionId ? String(body.sessionId) : null });
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err?.message || "internal error" });
    }
  }

  function broadcast(channel, payload) {
    try {
      const { BrowserWindow } = require("electron");
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(channel, payload);
        }
      }
    } catch (err) {
      console.warn("[Monitor] broadcast failed:", err?.message || err);
    }
  }

  function proxyLoopbackRequest(target, res, redirectsLeft) {
    if (!isLoopbackHttpUrl(target)) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("loopback only");
    }
    const req = http.get(target, { timeout: 10000 }, (upRes) => {
      const status = upRes.statusCode || 502;
      if (status >= 300 && status < 400 && upRes.headers.location) {
        upRes.resume();
        if (redirectsLeft <= 0) {
          res.writeHead(502); return res.end("too many redirects");
        }
        try {
          const next = new URL(upRes.headers.location, target).toString();
          return proxyLoopbackRequest(next, res, redirectsLeft - 1);
        } catch {
          res.writeHead(502); return res.end("bad redirect");
        }
      }
      const headers = { "Cache-Control": "no-store" };
      if (upRes.headers["content-type"]) headers["Content-Type"] = upRes.headers["content-type"];
      res.writeHead(status, headers);
      upRes.pipe(res);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("local service unreachable");
      } else {
        try { res.end(); } catch {}
      }
    });
  }

  function scheduleSnapshotArtifactCache() {
    if (!latestSnapshot || !Array.isArray(latestSnapshot.sessions)) return;
    const msgs = [];
    for (let i = latestSnapshot.sessions.length - 1; i >= 0 && msgs.length < 40; i--) {
      const sessionMsgs = latestSnapshot.sessions[i]?.messages || [];
      for (let j = sessionMsgs.length - 1; j >= 0 && msgs.length < 40; j--) {
        if (sessionMsgs[j]?.content) msgs.push(sessionMsgs[j].content);
      }
    }
    const urls = [];
    for (const content of msgs) {
      for (const u of extractLoopbackUrls(content)) {
        if (!urls.includes(u)) urls.push(u);
        if (urls.length >= 12) break;
      }
      if (urls.length >= 12) break;
    }
    for (const u of urls) {
      if (!pendingArtifactUrls.has(u)) {
        pendingArtifactUrls.add(u);
        localArtifacts.ensureCached(u)
          .then((res) => { if (res && !res.fromCache) publishArtifactMap(); })
          .catch(() => null)
          .finally(() => { pendingArtifactUrls.delete(u); });
      }
    }
  }

  function publishArtifactMap() {
    const map = localArtifacts.getMap();
    if (latestSnapshot) latestSnapshot = { ...latestSnapshot, artifacts: map };
    try {
      streamHub.publish({ type: "snapshot", ...(latestSnapshot || { sessions: [], streamingIds: [] }) });
    } catch {}
  }

  function dispatchSendCommand({ sessionId, text, source, clientId }) {
    const queuedSameClient = clientId
      ? pendingSends.find((item) => item.clientId === clientId)
      : null;
    if (clientId && seenClientIds.has(clientId)) {
      const prior = seenClientIds.get(clientId);
      if (Date.now() - prior.at < CLIENT_ID_TTL_MS) {
        return {
          statusCode: 200,
          body: {
            ok: true, queued: true, deduped: true,
            id: prior.id, supervisorRound: prior.round || null,
          },
        };
      }
      seenClientIds.delete(clientId);
    }
    if (queuedSameClient) {
      return {
        statusCode: 200,
        body: {
          ok: true, queued: true, deduped: true,
          id: queuedSameClient.id, supervisorRound: null,
        },
      };
    }

    if (supervisorState.halted) {
      supervisorStart({ passive: true, preserveHistory: true, targetSessionId: sessionId, goal: "外部 CLI 派发（急停后接管）" });
    }
    if (supervisorState.status === "idle") {
      supervisorStart({ passive: true, targetSessionId: sessionId, goal: "外部 CLI 派发" });
    }
    const dispatched = supervisorDispatch({ sessionId, text, source, key: `http:${Date.now()}` });
    if (!dispatched.ok) {
      return { statusCode: 409, body: { error: `supervisor ${dispatched.error}` } };
    }
    const cmd = {
      id: `m-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
      clientId, sessionId, text, source, createdAt: Date.now(),
    };
    if (clientId) {
      seenClientIds.set(clientId, { id: cmd.id, at: Date.now(), round: dispatched.round });
      if (seenClientIds.size > 500) seenClientIds.delete(seenClientIds.keys().next().value);
    }
    enqueuePendingSend(cmd);
    broadcast("netcatty:monitor:ensure-ai-panel", { sessionId });
    broadcast("netcatty:monitor:send", cmd);
    return {
      statusCode: 200,
      body: {
        ok: true, queued: true, deduped: false,
        id: cmd.id, supervisorRound: dispatched.round,
      },
    };
  }

  function pushSnapshot(payload) {
    if (!payload || !Array.isArray(payload.sessions)) return;
    latestSnapshot = { ...payload, artifacts: localArtifacts.getMap() };
    persistSnapshot(payload);
    try {
      streamHub.publish({ type: "snapshot", ...latestSnapshot });
    } catch {}
    try {
      ingestSupervisorReplies(payload);
    } catch (err) {
      console.warn("[Monitor] supervisor snapshot ingest failed:", err?.message || err);
    }
    scheduleSnapshotArtifactCache();
  }

  function claimSupervisorLeadership(ownerId) {
    if (!ownerId || typeof ownerId !== "string") return false;
    const now = Date.now();
    // A stale leader (> 8s without heartbeat) can be taken over by any window.
    if (runtimeLeader && runtimeLeader.ownerId !== ownerId && now - runtimeLeader.at < 8000) {
      return false;
    }
    runtimeLeader = { ownerId: ownerId.slice(0, 120), at: now };
    return true;
  }

  function releaseSupervisorLeadership(ownerId) {
    if (runtimeLeader && runtimeLeader.ownerId === ownerId) runtimeLeader = null;
  }

  function getStatus() {
    loadConfig();
    return {
      enabled: config.enabled,
      port: config.port,
      token: config.token,
      urls: getLanAddresses(),
      httpsPort: getHttpsPort(),
      httpsUrls: getHttpsUrls(),
      snapshotAt: latestSnapshot?.savedAt || null,
      pendingSends: pendingSends.length,
    };
  }

  function registerHandlers(ipcMain) {
    loadConfig();
    pendingSends = loadPendingSends();
    // Seed the in-memory snapshot from disk so the dashboard (and SSE) have
    // data on the very first request after a restart, before any renderer
    // happens to mount the AI panel and push a fresh one.
    try {
      const restored = loadPersistedSnapshot();
      if (restored && (!latestSnapshot || (restored.savedAt || 0) >= (latestSnapshot.savedAt || 0))) {
        latestSnapshot = restored;
      }
    } catch {}
    ipcMain.handle("netcatty:monitor:get-status", () => getStatus());
    ipcMain.handle("netcatty:monitor:set-config", (_event, patch) => {
      patch = patch || {};
      const allowedKeys = ["enabled", "port"];
      const needsRestart = patch.port !== undefined && Number(patch.port) !== config.port;
      for (const key of allowedKeys) {
        if (patch[key] !== undefined) config[key] = patch[key];
      }
      saveConfig();
      if (needsRestart || patch.enabled !== undefined) startServer();
      return getStatus();
    });
    ipcMain.on("netcatty:monitor:push-snapshot", (_event, payload) => pushSnapshot(payload));
    ipcMain.on("netcatty:monitor:steer-result", (_event, payload) => {
      const id = String(payload?.id || "");
      const entry = pendingSteers.get(id);
      if (!entry) return;
      try { entry.resolve(payload?.result); } catch {}
    });
    // Desktop chat inline image cards: fetch & cache local artifact, return inline content.
    ipcMain.handle("netcatty:monitor:ensure-local-artifact", (_event, url) =>
      localArtifacts.ensureForDesktop(String(url || "")),
    );
    ipcMain.handle("netcatty:monitor:drain-pending", () => pendingSends.slice());
    ipcMain.handle("netcatty:monitor:ack-pending", (_event, id) => ackPendingSend(String(id || "")));

    // Supervisor Agent — authoritative state + manual kill switch.
    ipcMain.handle("netcatty:supervisor:get-state", () => supervisorState);
    ipcMain.handle("netcatty:supervisor:start", (_event, payload) => supervisorStart(payload).state);
    ipcMain.handle("netcatty:supervisor:stop", (_event, payload) => supervisorStop(payload || {}).state);
    ipcMain.handle("netcatty:supervisor:update-budget", (_event, payload) => supervisorUpdateBudget(payload || {}).state);
    ipcMain.handle("netcatty:supervisor:update-task-model", (_event, payload) => supervisorUpdateTaskModel(payload || {}).state);
    ipcMain.handle("netcatty:supervisor:clear", () => supervisorClear().state);
    // Archived runs: keeps the supervisor console history separate from the
    // normal chat session history, and survives new-chat / clear.
    ipcMain.handle("netcatty:supervisor:history", () => supervisorHistoryList());
    ipcMain.handle("netcatty:supervisor:history-run", (_event, id) => supervisorHistoryRun(id));
    ipcMain.handle("netcatty:supervisor:note", (_event, payload) => supervisorNote(payload).state);
    ipcMain.handle("netcatty:supervisor:dispatch", (_event, payload) => {
      const result = supervisorDispatch(payload);
      return result.ok
        ? { ok: true, round: result.round, state: result.state }
        : { ok: false, error: result.blocked, state: result.state };
    });
    ipcMain.handle("netcatty:supervisor:reply", (_event, payload) => supervisorReply(payload).state);
    ipcMain.handle("netcatty:supervisor:verdict", (_event, payload) => {
      supervisorState = publishSupervisorState(
        supervisor.recordRoundVerdict(supervisorState, payload, Date.now()),
      );
      saveSupervisorState();
      return supervisorState;
    });
    ipcMain.handle("netcatty:supervisor:complete", (_event, payload) => supervisorComplete(payload || {}).state);
    ipcMain.handle("netcatty:supervisor:claim-leadership", (_event, ownerId) => claimSupervisorLeadership(ownerId));
    ipcMain.handle("netcatty:supervisor:release-leadership", (_event, ownerId) => {
      releaseSupervisorLeadership(ownerId);
      return true;
    });

    loadSupervisorState();
    startSupervisorGuardSweep();
    startServer();
  }

  let supervisorGuardTimer = null;
  function startSupervisorGuardSweep() {
    if (supervisorGuardTimer) return;
    // Guards normally evaluate at round completion, but a hung agent call (a
    // real incident: one run sat "running" for 22h wall clock against a 1h
    // budget) never reaches a round boundary, so the wall-clock/stall/error
    // guards would never fire. Sweep them periodically instead.
    supervisorGuardTimer = setInterval(() => {
      if (supervisorState.status !== "running") return;
      const next = supervisor.evaluateGuards(supervisorState, Date.now());
      if (next !== supervisorState) {
        publishSupervisorState(next);
        if (next.targetSessionId) {
          broadcast("netcatty:monitor:stop", { sessionId: next.targetSessionId });
        }
      }
    }, 60_000);
  }

  function shutdown() {
    if (supervisorGuardTimer) {
      clearInterval(supervisorGuardTimer);
      supervisorGuardTimer = null;
    }
    stopServer();
  }

  return {
    registerHandlers,
    getStatus,
    pushSnapshot,
    getSupervisorState: () => supervisorState,
    shutdown,
  };
}

module.exports = { createMonitorServerBridge };
