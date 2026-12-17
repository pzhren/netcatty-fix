"use strict";

/**
 * supervisorSession — authoritative state machine for the in-app Supervisor
 * Agent (the "监管 Agent" that drives a main conversation Agent round by round).
 *
 * Design rules (keep this file pure — no fs, no electron, no timers):
 *  - The main process owns the single source of truth. Every window renders the
 *    broadcast state; external CLI dispatch enters through /api/send.
 *  - Events form a two-party transcript: supervisor dispatch / agent reply /
 *    supervisor verdict / user stop. This is what the UI renders as "相互对话".
 *  - A hard `halted` flag is the manual kill switch. Once set, no dispatch from
 *    any source (UI runtime, HTTP dashboard, external CLI) is accepted until a
 *    new session is started or the session is cleared.
 *  - Deterministic guard rails (round budget, wall clock, stall, error loop)
 *    terminate a run without consulting any LLM.
 */

const STATE_VERSION = 1;
const MAX_EVENTS = 240;
const MAX_TEXT = 2400;
const MAX_TASKS = 40;
/** Finished runs kept for the supervisor history list (newest first). */
const MAX_HISTORY = 20;
const DEFAULT_BUDGET = Object.freeze({
  maxRounds: 8,
  maxWallClockSec: 3600,
  stallLimit: 3,
  errorLimit: 3,
});

const ACTORS = Object.freeze(["supervisor", "agent", "user", "system"]);
const KINDS = Object.freeze(["start", "dispatch", "reply", "verdict", "think", "consult", "stop", "finish", "note"]);
const MODES = Object.freeze(["list", "think"]);
const RESULTS = Object.freeze(["complete", "empty", "error", "failed", "stopped", "timeout", "stale_snapshot", "session_missing"]);
/**
 * Round-verdict contract (multi-agent pipeline). Transport-level RESULTS stay
 * unchanged; VERDICTS classify *why* a round is accepted or bounced back:
 * pass closes it, plan_defect bounces to the lead (re-plan), execution_defect
 * bounces to the executor (redo). Absent verdict = legacy runs — the runtime
 * infers one from the transport result.
 */
const VERDICTS = Object.freeze(["pass", "plan_defect", "execution_defect"]);
const VERDICT_LABELS = Object.freeze({
  pass: "验收通过",
  plan_defect: "计划缺陷 · 打回主导重规划",
  execution_defect: "执行缺陷 · 打回执行者重做",
});

function text(value, limit = MAX_TEXT) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > limit ? trimmed.slice(0, limit) + "…" : trimmed;
}

function intInRange(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * Normalize the run-scoped task-Agent model override. Returns null when no model
 * id is given, which means "use whatever the task Agent already selected".
 */
function normalizeTaskModel(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const modelId = text(raw.modelId, 160);
  if (!modelId) return null;
  const providerId = text(raw.providerId, 120);
  return providerId ? { providerId, modelId } : { modelId };
}

function createInitialState() {
  return {
    version: STATE_VERSION,
    status: "idle",
    halted: false,
    passive: false,
    goal: "",
    targetSessionId: null,
    targetLabel: "",
    mode: "list",
    taskModel: null,
    tasks: [],
    rounds: [],
    events: [],
    budget: { ...DEFAULT_BUDGET },
    startedAt: null,
    updatedAt: null,
    finishedAt: null,
    stopReason: null,
    eventSeq: 0,
  };
}

/** Validate persisted / untrusted state without throwing. */
function normalizeState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return createInitialState();
  const base = createInitialState();
  const status = ["idle", "running", "stopped", "completed", "budget_exhausted", "stalled", "error_loop"].includes(raw.status)
    ? raw.status : "idle";
  const tasks = Array.isArray(raw.tasks) ? raw.tasks.slice(0, MAX_TASKS).map((task, index) => ({
    id: text(task && task.id, 80) || `t${index + 1}`,
    text: text(task && task.text, MAX_TEXT),
    status: task && ["pending", "done", "failed"].includes(task.status) ? task.status : "pending",
  })).filter((task) => !!task.text) : [];
  const rounds = Array.isArray(raw.rounds) ? raw.rounds.slice(-MAX_TASKS).map((round) => ({
    n: intInRange(round && round.n, 1, 9999, 1),
    taskId: text(round && round.taskId, 80) || null,
    source: text(round && round.source, 40) || "in-app",
    text: text(round && round.text, MAX_TEXT),
    dispatchedAt: Number(round && round.dispatchedAt) || null,
    completedAt: Number(round && round.completedAt) || null,
    result: RESULTS.includes(round && round.result) ? round.result : null,
    verdict: VERDICTS.includes(round && round.verdict) ? round.verdict : null,
    digest: text(round && round.digest, 400) || null,
    replyKey: text(round && round.replyKey, 160) || null,
  })) : [];
  const events = Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS).map((event) => ({
    id: text(event && event.id, 120) || "e0",
    at: Number(event && event.at) || Date.now(),
    actor: ACTORS.includes(event && event.actor) ? event.actor : "system",
    kind: KINDS.includes(event && event.kind) ? event.kind : "note",
    text: text(event && event.text, MAX_TEXT),
    round: intInRange(event && event.round, 0, 9999, 0) || null,
    result: RESULTS.includes(event && event.result) ? event.result : null,
    key: text(event && event.key, 160) || null,
  })) : [];
  const budget = raw.budget && typeof raw.budget === "object" ? raw.budget : {};
  return {
    ...base,
    status,
    halted: !!raw.halted,
    passive: !!raw.passive,
    goal: text(raw.goal, 500),
    targetSessionId: text(raw.targetSessionId, 160) || null,
    targetLabel: text(raw.targetLabel, 160),
    mode: MODES.includes(raw.mode) ? raw.mode : "list",
    taskModel: normalizeTaskModel(raw.taskModel),
    tasks,
    rounds,
    events,
    budget: {
      maxRounds: intInRange(budget.maxRounds, 1, 50, DEFAULT_BUDGET.maxRounds),
      maxWallClockSec: intInRange(budget.maxWallClockSec, 30, 86400, DEFAULT_BUDGET.maxWallClockSec),
      stallLimit: intInRange(budget.stallLimit, 0, 20, DEFAULT_BUDGET.stallLimit),
      errorLimit: intInRange(budget.errorLimit, 0, 20, DEFAULT_BUDGET.errorLimit),
    },
    startedAt: Number(raw.startedAt) || null,
    updatedAt: Number(raw.updatedAt) || null,
    finishedAt: Number(raw.finishedAt) || null,
    stopReason: text(raw.stopReason, 300) || null,
    eventSeq: intInRange(raw.eventSeq, 0, 1e9, events.length),
  };
}

function appendEvent(state, event, now) {
  const seq = state.eventSeq + 1;
  const key = text(event.key, 160) || null;
  if (key && state.events.some((item) => item.key === key)) return state;
  const entry = {
    id: `e${now}-${seq}`,
    at: now,
    actor: ACTORS.includes(event.actor) ? event.actor : "system",
    kind: KINDS.includes(event.kind) ? event.kind : "note",
    text: text(event.text, MAX_TEXT),
    round: Number.isFinite(event.round) && event.round > 0 ? event.round : null,
    result: RESULTS.includes(event.result) ? event.result : null,
    key,
  };
  return {
    ...state,
    events: [...state.events, entry].slice(-MAX_EVENTS),
    eventSeq: seq,
    updatedAt: now,
  };
}

function isDispatchBlocked(state) {
  if (state.halted) return "halted";
  if (state.status !== "running") return "not-running";
  return null;
}

/** Start a fresh supervisor run. `tasks` are plain instructions, one per round. */
function startSession(state, payload, now) {
  const input = payload && typeof payload === "object" ? payload : {};
  const tasks = (Array.isArray(input.tasks) ? input.tasks : [])
    .map((value, index) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean)
    .slice(0, MAX_TASKS)
    .map((value, index) => ({ id: `t${index + 1}`, text: text(value, MAX_TEXT), status: "pending" }));
  const goal = text(input.goal, 500);
  const targetSessionId = text(input.targetSessionId, 160) || null;
  const passive = !!input.passive;
  const mode = MODES.includes(input.mode) ? input.mode : "list";
  const taskModel = normalizeTaskModel(input.taskModel);
  // Follow-up runs ("再次输入指令") keep the previous transcript visible so
  // the conversation history is not wiped between rounds.
  const preserveHistory = !!input.preserveHistory;
  const priorEvents = preserveHistory && Array.isArray(state.events) ? state.events : [];
  const next = {
    ...createInitialState(),
    status: "running",
    passive,
    mode,
    taskModel,
    goal,
    targetSessionId,
    targetLabel: text(input.targetLabel, 160),
    tasks,
    events: priorEvents,
    budget: {
      maxRounds: intInRange(input.budget && input.budget.maxRounds, 1, 50, DEFAULT_BUDGET.maxRounds),
      maxWallClockSec: intInRange(input.budget && input.budget.maxWallClockSec, 30, 86400, DEFAULT_BUDGET.maxWallClockSec),
      stallLimit: intInRange(input.budget && input.budget.stallLimit, 0, 20, DEFAULT_BUDGET.stallLimit),
      errorLimit: intInRange(input.budget && input.budget.errorLimit, 0, 20, DEFAULT_BUDGET.errorLimit),
    },
    startedAt: now,
    updatedAt: now,
  };
  const label = next.targetLabel || next.targetSessionId || "-";
  const modeTag = mode === "think" ? "思考模式（LLM 自主决定下一步）" : "清单模式（逐条派发）";
  const taskModelTag = taskModel ? ` · 任务模型 ${taskModel.modelId}` : "";
  // The user's raw instruction is echoed first as a user message, so the
  // transcript opens with what was actually asked (like a normal chat).
  const withUserGoal = !passive && goal
    ? appendEvent(next, { actor: "user", kind: "note", text: goal }, now)
    : next;
  return appendEvent(withUserGoal, {
    actor: "system",
    kind: "start",
    text: passive
      ? `监管 Agent 已接管外部派发通道 · 目标会话 ${label}${taskModelTag}`
      : preserveHistory
        ? `监管 Agent 继续运行 · ${modeTag} · 目标 ${label}${taskModelTag} · 本轮目标：${goal || "（未填写）"}`
        : `监管 Agent 已启动 · ${modeTag} · 目标 ${label}${taskModelTag} · ${tasks.length} 条任务 · 目标：${goal || "（未填写）"}`,
  }, now);
}

function stopSession(state, payload, now) {
  if (state.status === "idle") return state;
  const input = payload && typeof payload === "object" ? payload : {};
  const reason = text(input.reason, 300) || "用户手动停止";
  const actor = input.actor === "system" ? "system" : "user";
  let next = {
    ...state,
    status: "stopped",
    halted: true,
    finishedAt: now,
    updatedAt: now,
    stopReason: reason,
  };
  next = appendEvent(next, { actor, kind: "stop", text: `监管会话已停止 · ${reason}` }, now);
  return next;
}

function finishSession(state, status, reason, now) {
  let next = {
    ...state,
    status,
    halted: true,
    finishedAt: now,
    updatedAt: now,
    stopReason: text(reason, 300),
  };
  next = appendEvent(next, {
    actor: "supervisor", kind: "finish",
    text: `监管 Agent 结束运行 · ${text(reason, 300)}`,
  }, now);
  return next;
}

/** Open a round and log the supervisor's instruction. */
function recordDispatch(state, payload, now) {
  const blocked = isDispatchBlocked(state);
  if (blocked) return { state, blocked, round: null };
  const input = payload && typeof payload === "object" ? payload : {};
  const instruction = text(input.text, MAX_TEXT);
  if (!instruction) return { state, blocked: "empty", round: null };
  const n = state.rounds.length + 1;
  const source = text(input.source, 40) || "in-app";
  const taskId = text(input.taskId, 80) || null;
  let next = {
    ...state,
    targetSessionId: state.targetSessionId || text(input.sessionId, 160) || null,
    rounds: [...state.rounds, {
      n,
      taskId,
      source,
      text: instruction,
      dispatchedAt: now,
      completedAt: null,
      result: null,
      digest: null,
      replyKey: null,
    }],
  };
  if (taskId) {
    next.tasks = next.tasks.map((task) => (
      task.id === taskId && task.status === "pending" ? { ...task, status: "done" } : task
    ));
  }
  next = appendEvent(next, {
    actor: "supervisor", kind: "dispatch", text: instruction, round: n,
    key: `dispatch:${n}:${text(input.key, 120) || now}`,
  }, now);
  return { state: next, blocked: null, round: n };
}

function classifyAssistantMessage(message) {
  if (!message) return "session_missing";
  if (message.errorInfo) return "error";
  if (message.executionStatus === "cancelled") return "stopped";
  if (typeof message.content !== "string" || !message.content.trim()) return "empty";
  return "complete";
}

function buildDigest(content) {
  return String(content || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 300);
}

function verdictText(result, reason, verdict) {
  const labels = {
    complete: "回复完成，可继续下一轮",
    empty: "空回复，需要重试或停机",
    error: "回复出错",
    failed: "执行失败",
    stopped: "本轮被中止",
    timeout: "等待超时",
    stale_snapshot: "快照未刷新",
    session_missing: "目标会话不可用",
  };
  const base = `${labels[result] || result}${reason ? " · " + text(reason, 180) : ""}`;
  // Pipeline verdict (when present) is the actionable classification — the
  // state machine routes on it, so it must be visible in the transcript.
  return VERDICTS.includes(verdict)
    ? `${VERDICT_LABELS[verdict]} · ${base}`
    : base;
}

/** Deterministic guard rails. Returns the (possibly terminal) state. */
function evaluateGuards(state, now) {
  if (state.status !== "running") return state;
  const finished = state.rounds.filter((round) => !!round.completedAt);
  const budget = state.budget;
  if (finished.length >= budget.maxRounds) {
    return finishSession(state, "budget_exhausted", `轮次预算用尽 (${finished.length}/${budget.maxRounds})`, now);
  }
  if (state.startedAt && now - state.startedAt > budget.maxWallClockSec * 1000) {
    return finishSession(state, "budget_exhausted", `墙钟预算用尽 (${budget.maxWallClockSec}s)`, now);
  }
  if (budget.stallLimit > 0 && finished.length >= budget.stallLimit) {
    const recent = finished.slice(-budget.stallLimit).map((round) => round.digest || "");
    if (recent.every((digest) => !!digest && digest === recent[0])) {
      return finishSession(state, "stalled", `最近 ${budget.stallLimit} 轮回复完全相同`, now);
    }
  }
  if (budget.errorLimit > 0 && finished.length >= budget.errorLimit) {
    const recent = finished.slice(-budget.errorLimit).map((round) => round.result);
    if (recent.every((result) => result === "error" || result === "failed")) {
      return finishSession(state, "error_loop", `最近 ${budget.errorLimit} 轮连续失败`, now);
    }
  }
  // In think mode the next step is LLM-driven, so completion is signalled by
  // the brain's `done` flag (handled by the runtime) — never by the task list.
  if (state.mode !== "think" && !state.passive && state.tasks.length > 0 && state.tasks.every((task) => task.status !== "pending")) {
    return finishSession(state, "completed", "任务清单已全部派发", now);
  }
  return state;
}

/** Close the most recent open round with the agent's reply + supervisor verdict. */
function recordReply(state, payload, now) {
  const input = payload && typeof payload === "object" ? payload : {};
  const result = RESULTS.includes(input.result) ? input.result : "complete";
  const verdict = VERDICTS.includes(input.verdict) ? input.verdict : null;
  const replyText = text(input.text, MAX_TEXT);
  const key = text(input.key, 160) || null;
  // Two independent observers can report the same reply (renderer runtime +
  // main-process snapshot ingest). Global key dedup makes either order safe.
  if (key && state.rounds.some((round) => round.replyKey === key)) return state;
  if (key && state.events.some((event) => event.key === `reply:${key}`)) return state;
  const openIndex = state.rounds.findLastIndex((round) => !round.completedAt);
  let next = state;
  if (openIndex >= 0) {
    const rounds = state.rounds.slice();
    rounds[openIndex] = {
      ...rounds[openIndex],
      completedAt: now,
      result,
      verdict,
      digest: buildDigest(replyText),
      replyKey: key,
    };
    next = { ...next, rounds };
  }
  next = appendEvent(next, {
    actor: "agent", kind: "reply", text: replyText || "（空回复）",
    round: openIndex >= 0 ? openIndex + 1 : null, result, key: key ? `reply:${key}` : null,
  }, now);
  next = appendEvent(next, {
    actor: "supervisor", kind: "verdict",
    text: verdictText(result, input.reason, verdict),
    round: openIndex >= 0 ? openIndex + 1 : null, result,
  }, now);
  return evaluateGuards(next, now);
}

function nextPendingTask(state) {
  return state.tasks.find((task) => task.status === "pending") || null;
}

/** Record the supervisor's own reasoning step (think mode). Pure. */
function recordThought(state, payload, now) {
  const input = payload && typeof payload === "object" ? payload : {};
  const thought = text(input.text, MAX_TEXT);
  if (!thought) return state;
  return appendEvent(state, {
    actor: "supervisor",
    kind: "think",
    text: thought,
    round: Number.isFinite(input.round) && input.round > 0 ? input.round : null,
  }, now);
}

function isTerminalStatus(status) {
  return ["stopped", "completed", "budget_exhausted", "stalled", "error_loop"].includes(status);
}

/**
 * Attach a verdict to an already-closed round (think mode: the brain rules on
 * the previous round at the start of the next tick). Pure and idempotent per
 * round — a second verdict for the same round is ignored (first ruling wins,
 * like replyKey dedup).
 */
function recordRoundVerdict(state, payload, now) {
  if (state.status !== "running") return state;
  const input = payload && typeof payload === "object" ? payload : {};
  const verdict = VERDICTS.includes(input.verdict) ? input.verdict : null;
  if (!verdict) return state;
  const n = intInRange(input.round, 1, 9999, 0);
  const index = state.rounds.findIndex((round) => round.n === n && !!round.completedAt);
  if (index < 0) return state;
  if (state.rounds[index].verdict) return state;
  const rounds = state.rounds.slice();
  rounds[index] = { ...rounds[index], verdict };
  return appendEvent({
    ...state,
    rounds,
    updatedAt: now,
  }, {
    actor: "supervisor",
    kind: "verdict",
    text: `第 ${n} 轮裁定 · ${VERDICT_LABELS[verdict]}`,
    round: n,
    result: rounds[index].result,
    key: `verdict-fix:${n}`,
  }, now);
}

/** Runtime budget tuning: the user may raise / lower limits mid-run. Pure.
 * Only provided fields are applied; a no-op change leaves the state untouched. */
function updateBudget(state, payload, now) {
  if (state.status === "idle") return state;
  const input = payload && typeof payload === "object" ? payload : {};
  const budget = state.budget;
  const maxRounds = input.maxRounds !== undefined
    ? intInRange(input.maxRounds, 1, 50, budget.maxRounds) : budget.maxRounds;
  const maxWallClockSec = input.maxWallClockSec !== undefined
    ? intInRange(input.maxWallClockSec, 30, 86400, budget.maxWallClockSec) : budget.maxWallClockSec;
  const stallLimit = input.stallLimit !== undefined
    ? intInRange(input.stallLimit, 0, 20, budget.stallLimit) : budget.stallLimit;
  const errorLimit = input.errorLimit !== undefined
    ? intInRange(input.errorLimit, 0, 20, budget.errorLimit) : budget.errorLimit;
  if (maxRounds === budget.maxRounds
    && maxWallClockSec === budget.maxWallClockSec
    && stallLimit === budget.stallLimit
    && errorLimit === budget.errorLimit) {
    return state;
  }
  const labels = {
    maxRounds: `轮数 ${budget.maxRounds}→${maxRounds}`,
    maxWallClockSec: `时间 ${Math.round(budget.maxWallClockSec / 60)}→${Math.round(maxWallClockSec / 60)} 分钟`,
    stallLimit: `停滞阈值 ${budget.stallLimit}→${stallLimit}`,
    errorLimit: `错误阈值 ${budget.errorLimit}→${errorLimit}`,
  };
  const changes = [];
  if (maxRounds !== budget.maxRounds) changes.push(labels.maxRounds);
  if (maxWallClockSec !== budget.maxWallClockSec) changes.push(labels.maxWallClockSec);
  if (stallLimit !== budget.stallLimit) changes.push(labels.stallLimit);
  if (errorLimit !== budget.errorLimit) changes.push(labels.errorLimit);
  return appendEvent({
    ...state,
    budget: { maxRounds, maxWallClockSec, stallLimit, errorLimit },
    updatedAt: now,
  }, {
    actor: "user", kind: "note",
    text: `监管预算已调整 · ${changes.join(" · ")}`,
  }, now);
}

/**
 * Runtime task-model tuning: switch or clear the run-scoped task Agent model
 * while supervision is active. `aiMonitorCoordinatorRuntime` reads
 * `state.taskModel` on every dispatch, so the next round uses the new value;
 * an in-flight round keeps the model it was launched with. Pure — a no-op
 * change returns the same state so no duplicate transcript event is logged.
 */
function updateTaskModel(state, payload, now) {
  if (state.status !== "running") return state;
  const input = payload && typeof payload === "object" ? payload : {};
  const nextModel = normalizeTaskModel(input.taskModel);
  const current = normalizeTaskModel(state.taskModel);
  const same = (!current && !nextModel)
    || (!!current && !!nextModel
      && current.modelId === nextModel.modelId
      && (current.providerId || "") === (nextModel.providerId || ""));
  if (same) return state;
  const label = (model) => model ? model.modelId : "跟随默认";
  return appendEvent({
    ...state,
    taskModel: nextModel,
    updatedAt: now,
  }, {
    actor: "user", kind: "note",
    text: `监管任务模型已调整 · ${label(current)}→${label(nextModel)}`,
  }, now);
}

/**
 * A run is worth archiving as soon as it produced any transcript. Idle states
 * with no events/rounds (e.g. a console that was never started) are skipped so
 * the history does not fill with empty entries.
 */
function hasArchiveContent(state) {
  if (!state || typeof state !== "object") return false;
  if (Array.isArray(state.events) && state.events.length > 0) return true;
  return Array.isArray(state.rounds) && state.rounds.length > 0;
}

/**
 * Archive the given run at the head of the run history. One entry per start:
 * a later snapshot of the same run (more events) replaces the earlier one and
 * keeps the richer transcript, so clearing twice cannot duplicate a run.
 * Pure — returns a new array, never mutates the input.
 */
function pushRunHistory(history, state, now) {
  const list = Array.isArray(history) ? history.slice() : [];
  if (!hasArchiveContent(state)) return list;
  const startedAt = Number(state.startedAt) || 0;
  const id = `run-${startedAt || now}`;
  const record = { ...normalizeState(state), id, archivedAt: now };
  const index = list.findIndex((item) => item && item.id === id);
  if (index >= 0) {
    const existing = list[index];
    const richer = (existing.events || []).length > record.events.length ? existing : record;
    list.splice(index, 1);
    list.unshift({ ...richer, id, archivedAt: now });
  } else {
    list.unshift(record);
  }
  return list.slice(0, MAX_HISTORY);
}

/** Validate the persisted run history without throwing. */
function normalizeRunHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const state = normalizeState(item);
    const archivedAt = Number(item.archivedAt) || state.updatedAt || state.startedAt || null;
    const id = text(item.id, 120) || `run-${state.startedAt || archivedAt || 0}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...state, id, archivedAt });
  }
  return out.slice(0, MAX_HISTORY);
}

/** Lightweight rows for the history list (no transcript payload). */
function summarizeRunHistory(runs) {
  return (Array.isArray(runs) ? runs : []).map((run) => ({
    id: run.id,
    archivedAt: run.archivedAt ?? null,
    status: run.status,
    goal: run.goal,
    targetLabel: run.targetLabel,
    targetSessionId: run.targetSessionId,
    mode: run.mode,
    taskModel: run.taskModel || null,
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    stopReason: run.stopReason ?? null,
    roundCount: Array.isArray(run.rounds) ? run.rounds.length : 0,
    eventCount: Array.isArray(run.events) ? run.events.length : 0,
  }));
}

module.exports = {
  STATE_VERSION,
  MAX_EVENTS,
  MAX_HISTORY,
  DEFAULT_BUDGET,
  VERDICTS,
  VERDICT_LABELS,
  createInitialState,
  normalizeState,
  appendEvent,
  isDispatchBlocked,
  startSession,
  stopSession,
  finishSession,
  recordDispatch,
  recordReply,
  recordRoundVerdict,
  recordThought,
  updateBudget,
  updateTaskModel,
  evaluateGuards,
  classifyAssistantMessage,
  buildDigest,
  verdictText,
  nextPendingTask,
  isTerminalStatus,
  hasArchiveContent,
  pushRunHistory,
  normalizeRunHistory,
  summarizeRunHistory,
};
