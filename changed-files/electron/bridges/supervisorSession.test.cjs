"use strict";

/**
 * Source + behaviour tests for the in-app Supervisor Agent state machine.
 * Run with: node --test electron/bridges/supervisorSession.test.cjs
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const s = require("./supervisorSession.cjs");

const T0 = 1_700_000_000_000;

function started(overrides = {}) {
  return s.startSession(s.createInitialState(), {
    goal: "迁移任务",
    targetSessionId: "ai_1",
    targetLabel: "超算服务器",
    tasks: ["检查环境", "执行迁移", "验证结果"],
    budget: { maxRounds: 5, maxWallClockSec: 600, stallLimit: 2, errorLimit: 2 },
    ...overrides,
  }, T0);
}

test("initial state is idle and not halted", () => {
  const initial = s.createInitialState();
  assert.equal(initial.status, "idle");
  assert.equal(initial.halted, false);
  assert.deepEqual(initial.events, []);
  assert.equal(s.isDispatchBlocked(initial), "not-running");
});

test("startSession creates pending tasks and a visible start event", () => {
  const state = started();
  assert.equal(state.status, "running");
  assert.equal(state.tasks.length, 3);
  assert.ok(state.tasks.every((task) => task.status === "pending"));
  assert.equal(state.events[0].actor, "user");
  assert.equal(state.events[0].kind, "note");
  assert.equal(state.events[0].text, "迁移任务");
  assert.equal(state.events[1].kind, "start");
  assert.match(state.events[1].text, /3 条任务/);
  assert.equal(s.isDispatchBlocked(state), null);
  assert.equal(s.nextPendingTask(state).text, "检查环境");
});

test("manual stop sets the halt flag and blocks every later dispatch", () => {
  let state = started();
  state = s.recordDispatch(state, { text: "检查环境", taskId: "t1" }, T0 + 10).state;
  state = s.stopSession(state, { reason: "用户手动停止", actor: "user" }, T0 + 20);
  assert.equal(state.status, "stopped");
  assert.equal(state.halted, true);
  assert.equal(state.stopReason, "用户手动停止");
  assert.equal(state.events.at(-1).kind, "stop");
  assert.equal(state.events.at(-1).actor, "user");
  assert.equal(s.isDispatchBlocked(state), "halted");
  const blocked = s.recordDispatch(state, { text: "不该发出去" }, T0 + 30);
  assert.equal(blocked.blocked, "halted");
  assert.equal(blocked.state, state, "blocked dispatch must not mutate state");
});

test("recordDispatch opens a round, marks the task done and logs supervisor text", () => {
  const result = s.recordDispatch(started(), { text: "检查环境", taskId: "t1", sessionId: "ai_1" }, T0 + 1);
  assert.equal(result.blocked, null);
  assert.equal(result.round, 1);
  assert.equal(result.state.rounds.length, 1);
  assert.equal(result.state.rounds[0].completedAt, null);
  assert.equal(result.state.tasks[0].status, "done");
  assert.equal(result.state.events.at(-1).actor, "supervisor");
  assert.equal(result.state.events.at(-1).kind, "dispatch");
  assert.equal(result.state.events.at(-1).text, "检查环境");
});

test("recordReply closes the open round with an agent reply + supervisor verdict", () => {
  let state = s.recordDispatch(started(), { text: "检查环境", taskId: "t1" }, T0 + 1).state;
  state = s.recordReply(state, { text: "环境已就绪", result: "complete", key: "ai_1:m1" }, T0 + 3000);
  const round = state.rounds[0];
  assert.equal(round.completedAt, T0 + 3000);
  assert.equal(round.result, "complete");
  assert.equal(round.digest, "环境已就绪");
  assert.deepEqual(
    state.events.slice(-2).map((event) => [event.actor, event.kind]),
    [["agent", "reply"], ["supervisor", "verdict"]],
  );
  assert.equal(s.nextPendingTask(state).text, "执行迁移");
});

test("reply dedup is safe in either observer order", () => {
  let state = s.recordDispatch(started(), { text: "检查环境", taskId: "t1" }, T0 + 1).state;
  const once = s.recordReply(state, { text: "环境已就绪", result: "complete", key: "ai_1:m1" }, T0 + 2);
  const twice = s.recordReply(once, { text: "环境已就绪", result: "complete", key: "ai_1:m1" }, T0 + 3);
  assert.equal(twice, once, "duplicate reply must be a no-op");
  assert.equal(twice.events.filter((event) => event.kind === "reply").length, 1);
});

test("classifyAssistantMessage mirrors the turn-watcher verdicts", () => {
  assert.equal(s.classifyAssistantMessage({ content: "ok" }), "complete");
  assert.equal(s.classifyAssistantMessage({ content: "  " }), "empty");
  assert.equal(s.classifyAssistantMessage({ content: "", errorInfo: { message: "x" } }), "error");
  assert.equal(s.classifyAssistantMessage({ content: "", executionStatus: "cancelled" }), "stopped");
  assert.equal(s.classifyAssistantMessage(null), "session_missing");
  assert.equal(s.buildDigest("  Hello   WORLD \n again "), "hello world again");
});

test("guard rails: round budget", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", tasks: [], passive: true,
    budget: { maxRounds: 2, maxWallClockSec: 600, stallLimit: 0, errorLimit: 0 },
  }, T0);
  for (let i = 0; i < 2; i += 1) {
    state = s.recordDispatch(state, { text: `task ${i}` }, T0 + i * 100).state;
    state = s.recordReply(state, { text: `reply ${i}`, key: `k${i}` }, T0 + i * 100 + 50);
  }
  assert.equal(state.status, "budget_exhausted");
  assert.match(state.stopReason, /轮次预算用尽/);
  assert.equal(state.halted, true);
});

test("guard rails: stall detection on identical digests", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", tasks: [], passive: true,
    budget: { maxRounds: 20, maxWallClockSec: 600, stallLimit: 2, errorLimit: 0 },
  }, T0);
  for (let i = 0; i < 2; i += 1) {
    state = s.recordDispatch(state, { text: `task ${i}` }, T0 + i * 100).state;
    state = s.recordReply(state, { text: "同样的回复", key: `k${i}` }, T0 + i * 100 + 50);
  }
  assert.equal(state.status, "stalled");
  assert.match(state.stopReason, /完全相同/);
});

test("guard rails: consecutive error loop", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", tasks: [], passive: true,
    budget: { maxRounds: 20, maxWallClockSec: 600, stallLimit: 0, errorLimit: 2 },
  }, T0);
  for (let i = 0; i < 2; i += 1) {
    state = s.recordDispatch(state, { text: `task ${i}` }, T0 + i * 100).state;
    state = s.recordReply(state, { text: "ECONNRESET", result: "error", key: `k${i}` }, T0 + i * 100 + 50);
  }
  assert.equal(state.status, "error_loop");
});

test("guard rails: wall clock budget", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", tasks: [], passive: true,
    budget: { maxRounds: 20, maxWallClockSec: 60, stallLimit: 0, errorLimit: 0 },
  }, T0);
  state = s.recordDispatch(state, { text: "task" }, T0 + 1).state;
  state = s.recordReply(state, { text: "done", key: "k" }, T0 + 61_000);
  assert.equal(state.status, "budget_exhausted");
  assert.match(state.stopReason, /墙钟预算用尽/);
});

test("all tasks dispatched completes the run", () => {
  let state = started();
  for (const task of state.tasks.slice()) {
    state = s.recordDispatch(state, { text: task.text, taskId: task.id }, T0 + 1).state;
    state = s.recordReply(state, { text: `reply ${task.id}`, key: `k-${task.id}` }, T0 + 2);
  }
  assert.equal(state.status, "completed");
  assert.equal(state.halted, true);
});

test("passive (external CLI) sessions never auto-complete on empty task list", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "外部派发", targetSessionId: "ai_1", passive: true,
  }, T0);
  state = s.recordDispatch(state, { text: "from CLI", source: "external" }, T0 + 1).state;
  state = s.recordReply(state, { text: "ok", key: "k" }, T0 + 2);
  assert.equal(state.status, "running");
  assert.equal(state.rounds[0].source, "external");
});

test("think mode: start records the mode and a thinking-mode banner", () => {
  const state = s.startSession(s.createInitialState(), {
    goal: "自主迁移", targetSessionId: "ai_1", mode: "think",
  }, T0);
  assert.equal(state.mode, "think");
  assert.match(state.events[1].text, /思考模式/);
});

test("start echoes the user's raw instruction as a user message before the start banner", () => {
  const state = started();
  const echo = state.events[0];
  assert.equal(echo.actor, "user");
  assert.equal(echo.kind, "note");
  assert.equal(echo.text, "迁移任务");
  // Passive takeover has no user-composed goal → no echo.
  const passive = s.startSession(s.createInitialState(), {
    goal: "外部派发", targetSessionId: "ai_1", passive: true,
  }, T0);
  assert.equal(passive.events[0].kind, "start");
  // Empty goal → no echo either.
  const noGoal = s.startSession(s.createInitialState(), {
    targetSessionId: "ai_1", tasks: ["检查环境"],
  }, T0);
  assert.equal(noGoal.events[0].kind, "start");
});

test("think mode: completion is LLM-driven, not task-list driven", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "自主迁移", targetSessionId: "ai_1", mode: "think",
    tasks: ["第一步"], budget: { maxRounds: 10, maxWallClockSec: 600, stallLimit: 0, errorLimit: 0 },
  }, T0);
  state = s.recordDispatch(state, { text: "第一步", taskId: "t1" }, T0 + 1).state;
  state = s.recordReply(state, { text: "done", key: "k" }, T0 + 2);
  // Task list exhausted, but think mode must stay running until the brain
  // signals `done` (handled by the runtime). It must NOT auto-complete here.
  assert.equal(state.status, "running");
  assert.equal(state.halted, false);
});

test("preserveHistory keeps prior events when starting a follow-up round", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "第一轮", targetSessionId: "ai_1", mode: "think",
  }, T0);
  state = s.recordThought(state, { text: "思考一下", round: 1 }, T0 + 1);
  const priorCount = state.events.length;

  const continued = s.startSession(state, {
    goal: "第二轮指令", targetSessionId: "ai_1", mode: "think", preserveHistory: true,
  }, T0 + 2);
  assert.equal(continued.status, "running");
  assert.equal(continued.goal, "第二轮指令");
  assert.equal(continued.rounds.length, 0, "rounds reset for the new round");
  assert.equal(continued.events.length, priorCount + 2, "history kept + user instruction echo + start event");
  assert.ok(continued.events[0].text.includes("第一轮"), "oldest event preserved");
  assert.ok(continued.events.at(-1).text.includes("继续运行"), "start event marked as follow-up");

  const fresh = s.startSession(state, {
    goal: "另起炉灶", targetSessionId: "ai_1", mode: "think",
  }, T0 + 3);
  assert.equal(fresh.events.length, 2, "default start wipes history (user echo + start banner)");
});

test("recordThought appends a supervisor think event", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", mode: "think",
  }, T0);
  state = s.recordThought(state, { text: "先检查目录结构", round: 1 }, T0 + 1);
  const thought = state.events.at(-1);
  assert.equal(thought.actor, "supervisor");
  assert.equal(thought.kind, "think");
  assert.equal(thought.round, 1);
  assert.equal(thought.text, "先检查目录结构");
});

test("updateBudget tunes limits mid-run and logs the change", () => {
  let state = s.startSession(s.createInitialState(), {
    goal: "g", targetSessionId: "ai_1", tasks: ["a"],
    budget: { maxRounds: 8, maxWallClockSec: 3600, stallLimit: 3, errorLimit: 3 },
  }, T0);
  // Idle state is untouched.
  assert.equal(s.updateBudget(s.createInitialState(), { maxRounds: 12 }, T0).status, "idle");
  state = s.updateBudget(state, { maxRounds: 12, maxWallClockSec: 1800 }, T0 + 1);
  assert.equal(state.budget.maxRounds, 12);
  assert.equal(state.budget.maxWallClockSec, 1800);
  assert.equal(state.budget.stallLimit, 3, "unspecified fields keep their value");
  const event = state.events.at(-1);
  assert.equal(event.actor, "user");
  assert.equal(event.kind, "note");
  assert.match(event.text, /轮数 8→12/);
  assert.match(event.text, /时间 60→30 分钟/);
  // Values are clamped to the same ranges as start.
  state = s.updateBudget(state, { maxRounds: 999, stallLimit: -5 }, T0 + 2);
  assert.equal(state.budget.maxRounds, 50);
  assert.equal(state.budget.stallLimit, 0);
  // No-op change leaves the state untouched (no extra event).
  const before = state.events.length;
  state = s.updateBudget(state, { maxRounds: 50, stallLimit: 0 }, T0 + 3);
  assert.equal(state.events.length, before);
});

test("updateTaskModel switches the executor model mid-run and logs the change", () => {
  const idle = s.createInitialState();
  assert.equal(s.updateTaskModel(idle, { taskModel: { modelId: "x" } }, T0), idle);

  let state = s.startSession(idle, {
    goal: "g", targetSessionId: "ai_1", tasks: ["a"],
    taskModel: { modelId: "auto/deepseek-flash" },
  }, T0);
  state = s.updateTaskModel(state, {
    taskModel: { providerId: "678api", modelId: "678api/gpt-6-sol" },
  }, T0 + 1);
  assert.deepEqual(state.taskModel, { providerId: "678api", modelId: "678api/gpt-6-sol" });
  const event = state.events.at(-1);
  assert.equal(event.actor, "user");
  assert.equal(event.kind, "note");
  assert.match(event.text, /auto\/deepseek-flash→678api\/gpt-6-sol/);

  // Clearing the override falls back to the agent's own model on the next dispatch.
  state = s.updateTaskModel(state, { taskModel: null }, T0 + 2);
  assert.equal(state.taskModel, null);
  assert.match(state.events.at(-1).text, /→跟随默认/);

  // A no-op leaves the state object untouched (no duplicate transcript event).
  const before = state.events.length;
  assert.equal(s.updateTaskModel(state, { taskModel: null }, T0 + 3), state);
  assert.equal(state.events.length, before);

  // A finished run must not be mutated by a late UI change.
  const stopped = s.stopSession(state, { reason: "done" }, T0 + 4);
  assert.equal(s.updateTaskModel(stopped, { taskModel: { modelId: "x" } }, T0 + 5), stopped);
});

test("normalizeState sanitizes untrusted persisted state", () => {
  assert.deepEqual(s.normalizeState(null), s.createInitialState());
  const dirty = {
    status: "???", halted: "yes", goal: 42,
    tasks: [{ id: "t1", text: "x", status: "???" }, null],
    rounds: [{ n: -1, result: "bogus" }],
    events: [{ actor: "hacker", kind: "hack", text: "x" }],
    budget: { maxRounds: 99999, maxWallClockSec: -1 },
  };
  const clean = s.normalizeState(dirty);
  assert.equal(clean.status, "idle");
  assert.equal(clean.halted, true);
  assert.equal(clean.goal, "");
  assert.equal(clean.tasks.length, 1);
  assert.equal(clean.tasks[0].status, "pending");
  assert.equal(clean.rounds[0].n, 1);
  assert.equal(clean.rounds[0].result, null);
  assert.equal(clean.events[0].actor, "system");
  assert.equal(clean.events[0].kind, "note");
  assert.equal(clean.budget.maxRounds, 50);
  assert.equal(clean.budget.maxWallClockSec, 30);
});

test("event log is bounded and duplicate keys are ignored", () => {
  let state = started();
  for (let i = 0; i < 300; i += 1) {
    state = s.appendEvent(state, { actor: "system", kind: "note", text: `n${i}` }, T0 + i);
  }
  assert.equal(state.events.length, s.MAX_EVENTS);
  state = s.appendEvent(state, { actor: "system", kind: "note", text: "dup", key: "same" }, T0 + 400);
  state = s.appendEvent(state, { actor: "system", kind: "note", text: "dup", key: "same" }, T0 + 401);
  assert.equal(state.events.length, s.MAX_EVENTS, "log stays bounded");
  assert.equal(state.events.filter((event) => event.key === "same").length, 1);
});

test("bridge source wires the halted auto-takeover into /api/send and exposes IPC routes", () => {
  const bridgePath = path.join(__dirname, "monitorServerBridge.cjs");
  const source = fs.readFileSync(bridgePath, "utf8");
  // A halted supervisor no longer hard-rejects /api/send: the phone dashboard
  // auto-restarts a passive run (transcript preserved) and dispatches.
  assert.match(source, /if \(supervisorState\.halted\) \{/);
  assert.match(source, /preserveHistory: true, targetSessionId/);
  assert.match(source, /急停后接管/);
  assert.match(source, /netcatty:supervisor:state/);
  assert.match(source, /netcatty:supervisor:stop/);
  assert.match(source, /netcatty:supervisor:dispatch/);
  assert.match(source, /ingestSupervisorReplies\(payload\)/);
  assert.match(source, /netcatty:monitor:stop/);
});

test("real bridge loads, registers every IPC route and persists state", () => {
  const Module = require("node:module");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-sup-"));
  fs.writeFileSync(path.join(dir, "monitor-config.json"), JSON.stringify({ enabled: false }), "utf8");
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { createMonitorServerBridge } = require("./monitorServerBridge.cjs");
    const handlers = new Set();
    const ipcMain = {
      handle: (channel) => handlers.add(channel),
      on: (channel) => handlers.add(channel),
    };
    const bridge = createMonitorServerBridge({ app: { getPath: () => dir } });
    bridge.registerHandlers(ipcMain);
    for (const channel of [
      "netcatty:supervisor:get-state", "netcatty:supervisor:start",
      "netcatty:supervisor:stop", "netcatty:supervisor:clear",
      "netcatty:supervisor:note", "netcatty:supervisor:dispatch",
      "netcatty:supervisor:reply", "netcatty:supervisor:claim-leadership",
      "netcatty:supervisor:release-leadership", "netcatty:supervisor:complete",
    ]) {
      assert.ok(handlers.has(channel), `missing IPC handler ${channel}`);
    }
    assert.equal(bridge.getSupervisorState().status, "idle");
    bridge.shutdown();
  } finally {
    Module._load = originalLoad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real HTTP /api/send auto-takes-over after a manual stop", async () => {
  const Module = require("node:module");
  const os = require("node:os");
  const http = require("node:http");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-sup-http-"));
  const port = 18987;
  fs.writeFileSync(path.join(dir, "monitor-config.json"),
    JSON.stringify({ enabled: true, port, token: "testtoken" }), "utf8");
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
    return originalLoad.call(this, request, parent, isMain);
  };
  const request = (method, pathname, body) => new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: "127.0.0.1", port, method, path: `${pathname}?token=testtoken`,
      headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {},
    }, (res) => {
      let raw = "";
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
  try {
    const { createMonitorServerBridge } = require("./monitorServerBridge.cjs");
    const bridge = createMonitorServerBridge({ app: { getPath: () => dir } });
    bridge.registerHandlers({ handle: () => {}, on: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const before = await request("POST", "/api/send", { sessionId: "ai_1", text: "first" });
    assert.equal(before.status, 200, "idle/auto-started session allows dispatch");
    const stopped = await request("POST", "/api/supervisor/stop", { reason: "manual" });
    assert.equal(stopped.body.halted, true);
    const after = await request("POST", "/api/send", { sessionId: "ai_1", text: "second" });
    assert.equal(after.status, 200, "halted send auto-restarts a passive supervisor run");
    assert.equal(after.body.ok, true);
    const state = await request("GET", "/api/supervisor", null);
    assert.equal(state.body.status, "running");
    assert.equal(state.body.halted, false);
    const cleared = await request("POST", "/api/supervisor/clear", {});
    assert.equal(cleared.body.status, "idle");
    bridge.shutdown();
  } finally {
    Module._load = originalLoad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("run-scoped task model override is captured, normalized and persisted", () => {
  const withProvider = s.startSession(s.createInitialState(), {
    goal: "便宜模型执行",
    targetSessionId: "ai_1",
    mode: "think",
    taskModel: { providerId: "p1", modelId: " cheap-model " },
  }, T0);
  assert.deepEqual(withProvider.taskModel, { providerId: "p1", modelId: "cheap-model" });
  assert.match(withProvider.events[1].text, /任务模型 cheap-model/);

  // External CLI agents authenticate themselves → a bare model id is valid.
  const bare = s.startSession(s.createInitialState(), {
    goal: "codex",
    targetSessionId: "ai_1",
    taskModel: { modelId: "gpt-5.1-codex-mini" },
  }, T0);
  assert.deepEqual(bare.taskModel, { modelId: "gpt-5.1-codex-mini" });

  // No model id / garbage input falls back to the agent's own selection.
  assert.equal(s.startSession(s.createInitialState(), {
    targetSessionId: "ai_1", taskModel: { modelId: "   " },
  }, T0).taskModel, null);
  assert.equal(s.startSession(s.createInitialState(), {
    targetSessionId: "ai_1", taskModel: "nope",
  }, T0).taskModel, null);
  assert.equal(s.createInitialState().taskModel, null);

  // Round-trips through persistence (JSON → normalizeState).
  const restored = s.normalizeState(JSON.parse(JSON.stringify(withProvider)));
  assert.deepEqual(restored.taskModel, { providerId: "p1", modelId: "cheap-model" });
});

test("run history: archives a transcript once per run and keeps the richer copy", () => {
  // Empty consoles never enter the history (no false "runs").
  assert.equal(s.hasArchiveContent(s.createInitialState()), false);
  assert.deepEqual(s.pushRunHistory([], s.createInitialState(), T0), []);

  const run = s.startSession(s.createInitialState(), {
    goal: "部署服务",
    targetSessionId: "ai_1",
    targetLabel: "服务器 A",
    tasks: ["检查环境"],
  }, T0);
  const dispatched = s.recordDispatch(run, { text: "检查环境", sessionId: "ai_1" }, T0 + 500).state;
  const withReply = s.recordReply(dispatched, { text: "环境已就绪", result: "complete" }, T0 + 1000);
  assert.equal(s.hasArchiveContent(withReply), true);

  const history = s.pushRunHistory([], withReply, T0 + 2000);
  assert.equal(history.length, 1);
  assert.equal(history[0].id, `run-${T0}`);
  assert.equal(history[0].archivedAt, T0 + 2000);
  assert.equal(history[0].goal, "部署服务");
  assert.equal(history[0].targetLabel, "服务器 A");
  assert.equal(history[0].rounds.length, 1);
  assert.ok(history[0].events.length >= 3);

  // Same run archived again (e.g. cleared twice) replaces in place, newest first.
  const grown = s.recordThought(withReply, { text: "再补一条思考" }, T0 + 3000);
  const twice = s.pushRunHistory(history, grown, T0 + 4000);
  assert.equal(twice.length, 1);
  assert.equal(twice[0].archivedAt, T0 + 4000);
  assert.equal(twice[0].events.length, grown.events.length);

  // A shorter copy of the same run never truncates the stored transcript.
  const shorter = s.pushRunHistory(twice, withReply, T0 + 5000);
  assert.equal(shorter.length, 1);
  assert.equal(shorter[0].events.length, grown.events.length);
  assert.equal(shorter[0].archivedAt, T0 + 5000);

  // Newest run goes to the head; the cap drops the oldest.
  let list = twice;
  for (let index = 1; index <= s.MAX_HISTORY + 2; index += 1) {
    const next = s.startSession(s.createInitialState(), {
      goal: `任务 ${index}`, targetSessionId: "ai_1", tasks: ["一步"],
    }, T0 + index * 10_000);
    list = s.pushRunHistory(list, next, T0 + index * 10_000 + 500);
  }
  assert.equal(list.length, s.MAX_HISTORY);
  assert.equal(list[0].goal, `任务 ${s.MAX_HISTORY + 2}`);
  assert.equal(list.at(-1).goal, "任务 3");
});

test("run history: normalizeRunHistory tolerates corrupt / duplicated input", () => {
  assert.deepEqual(s.normalizeRunHistory(null), []);
  assert.deepEqual(s.normalizeRunHistory("nope"), []);
  assert.deepEqual(s.normalizeRunHistory([null, 3, "x"]), []);

  const run = s.startSession(s.createInitialState(), {
    goal: "目标", targetSessionId: "ai_1", tasks: ["一步"],
  }, T0);
  const record = s.pushRunHistory([], run, T0 + 1)[0];
  const restored = s.normalizeRunHistory(JSON.parse(JSON.stringify([record, record])));
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, record.id);
  assert.equal(restored[0].goal, "目标");
  assert.equal(restored[0].archivedAt, T0 + 1);

  // Missing id is rebuilt from startedAt so the row stays addressable.
  const withoutId = s.normalizeRunHistory([{ ...record, id: undefined, archivedAt: undefined }]);
  assert.equal(withoutId.length, 1);
  assert.equal(withoutId[0].id, `run-${T0}`);
  assert.equal(withoutId[0].archivedAt, T0);

  // The list projection carries counts but no transcript payload.
  const [summary] = s.summarizeRunHistory(restored);
  assert.equal(summary.id, record.id);
  assert.equal(summary.goal, "目标");
  assert.equal(summary.status, run.status);
  assert.equal(summary.roundCount, 0);
  assert.ok(summary.eventCount >= 2);
  assert.equal("events" in summary, false);
});
