/**
 * supervisorRuntime — the rule-driven in-app Supervisor Agent.
 *
 * It is deliberately NOT an LLM orchestrator: it walks a user-supplied task
 * list, dispatches one instruction per round through the shared AI monitor
 * coordinator, waits for the real assistant reply, records it in the main
 * process transcript, and lets the deterministic guard rails decide when to
 * stop. A manual stop sets a main-process halt flag that this loop obeys on
 * every tick.
 *
 * Pure helpers are exported so the loop can be unit tested without Electron.
 */

import type { AISession, ChatMessage } from '../../infrastructure/ai/types';
import { latestAISessionsSnapshot } from './aiStateSnapshots';
import { getAIMonitorCoordinator } from './aiMonitorSendCoordinator';
import {
  getSupervisorSessionSnapshot,
  supervisorActions,
} from './supervisorSessionStore';
import type {
  SupervisorRoundResult,
  SupervisorSessionState,
  SupervisorTask,
  SupervisorBrainInput,
  SupervisorBrainResult,
} from '../../infrastructure/ai/supervisorTypes';
import { isSupervisorTerminal } from '../../infrastructure/ai/supervisorTypes';
import { inferRoundVerdict, type SupervisorRoundVerdict } from '../../infrastructure/ai/supervisorBrainDriver';
import { getSupervisorAdviceBriefText } from './supervisorAdvice';

export const SUPERVISOR_TICK_MS = 700;
export const SUPERVISOR_ROUND_TIMEOUT_MS = 10 * 60 * 1000;
export const SUPERVISOR_HEARTBEAT_MS = 2500;

/** Whether the runtime is allowed to drive a round right now. */
export function shouldRuntimeAct(state: SupervisorSessionState, inFlight: boolean): boolean {
  if (inFlight) return false;
  if (state.status !== 'running' || state.halted || state.passive) return false;
  if (isSupervisorTerminal(state.status)) return false;
  return true;
}

export function hasOpenRound(state: SupervisorSessionState): boolean {
  return state.rounds.some((round) => !round.completedAt);
}

export function pickNextTask(state: SupervisorSessionState): SupervisorTask | null {
  return state.tasks.find((task) => task.status === 'pending') ?? null;
}

/** Find the assistant message produced by the round we just dispatched. */
export function findRoundReply(
  sessions: readonly AISession[] | null,
  sessionId: string,
  baselineMessageId: string | null,
): { message: ChatMessage; key: string } | null {
  const session = sessions?.find((item) => item.id === sessionId);
  if (!session || !Array.isArray(session.messages)) return null;
  const baselineIndex = baselineMessageId
    ? session.messages.findIndex((message) => message.id === baselineMessageId)
    : -1;
  const after = baselineIndex >= 0 ? session.messages.slice(baselineIndex + 1) : session.messages;
  for (let index = after.length - 1; index >= 0; index -= 1) {
    const message = after[index];
    if (!message || message.role !== 'assistant') continue;
    // Must match the main-process snapshot ingest key for cross-observer dedup.
    const globalIndex = baselineIndex >= 0 ? baselineIndex + 1 + index : index;
    return { message, key: `${sessionId}:${message.id || `i${globalIndex}`}` };
  }
  return null;
}

export function classifyReplyMessage(message: ChatMessage | null): SupervisorRoundResult {
  if (!message) return 'session_missing';
  if (message.errorInfo) return 'error';
  if (message.executionStatus === 'cancelled') return 'stopped';
  if (typeof message.content !== 'string' || !message.content.trim()) return 'empty';
  return 'complete';
}

export function baselineMessageIdOf(
  sessions: readonly AISession[] | null,
  sessionId: string,
): string | null {
  const session = sessions?.find((item) => item.id === sessionId);
  if (!session || session.messages.length === 0) return null;
  return session.messages[session.messages.length - 1]?.id ?? null;
}

export function replyKeyFor(sessionId: string, message: ChatMessage, index: number): string {
  return `${sessionId}:${message.id || `i${index}`}`;
}

/** Build the supervisor brain's transcript from the rounds + their reply events. */
export function buildThinkTranscript(state: SupervisorSessionState): import('../../infrastructure/ai/supervisorTypes').SupervisorBrainStep[] {
  const replyByRound = new Map<number, string>();
  for (const event of state.events) {
    if (event.kind === 'reply' && event.round != null) {
      replyByRound.set(event.round, event.text);
    }
  }
  return state.rounds.map((round) => ({
    instruction: round.text,
    reply: replyByRound.get(round.n) ?? '',
    result: round.result ?? null,
  }));
}

/** The most recent assistant reply (or null before the first round). */
export function lastReplyText(state: SupervisorSessionState): string | null {
  const transcript = buildThinkTranscript(state);
  return transcript.length ? (transcript[transcript.length - 1].reply || null) : null;
}

interface RuntimeLoopDeps {
  now: () => number;
  getState: () => SupervisorSessionState;
  getSessions: () => readonly AISession[] | null;
  claimLeadership: (ownerId: string) => Promise<boolean>;
  dispatch: (payload: { sessionId: string | null; text: string; taskId?: string; source?: string; key?: string }) => Promise<{ ok: boolean }>;
  reply: (payload: { text: string; result: SupervisorRoundResult; key: string; verdict?: SupervisorRoundVerdict }) => Promise<unknown>;
  /** Think mode: attach the brain's verdict to an already-closed round. */
  recordVerdict?: (payload: { round: number; verdict: SupervisorRoundVerdict }) => Promise<unknown>;
  send: (sessionId: string, text: string) => Promise<{ ok: boolean; reason?: string }>;
  stopSession: (sessionId: string) => void;
  /** Think mode: ask the LLM brain for the next instruction. */
  think: (input: SupervisorBrainInput) => Promise<SupervisorBrainResult>;
  /** Think mode: the brain judged the goal met — finish the run. */
  complete: (reason: string) => Promise<unknown>;
  /** Append a supervisor/system note (used to surface brain failures / thoughts). */
  note: (payload: { text: string; actor?: string; kind?: string; round?: number }) => Promise<unknown>;
  /** Mid-run user instructions (插队/打断). Injectable for tests; defaults to
   * the module-level FIFO drained by the queue/interrupt entry points. */
  takeUserInstruction?: () => string | null;
  ownerId: string;
  roundTimeoutMs?: number;
}

/** In think mode, ask the LLM brain for the next instruction (or a "done"
 * signal). Surfaces any brain failure as a note and returns no instruction so
 * the tick is retried later rather than crashing the loop. */
async function decideThinkInstruction(
  deps: RuntimeLoopDeps,
  state: SupervisorSessionState,
): Promise<{ instruction: string; done: boolean; roundVerdict?: SupervisorRoundVerdict }> {
  const transcript = buildThinkTranscript(state);
  const lastReply = transcript.length ? transcript[transcript.length - 1].reply : null;
  const initialPlan = state.tasks.map((task) => task.text).join('\n');
  let brain: SupervisorBrainResult;
  try {
    brain = await deps.think({
      goal: state.goal,
      initialPlan,
      // 研讨室结论：用户已确认的思路，作为每一轮的固定上下文。
      brief: getSupervisorAdviceBriefText(),
      transcript,
      lastReply,
      round: state.rounds.length + 1,
      maxRounds: state.budget.maxRounds,
    });
  } catch (err) {
    await deps.note({
      text: `监管大脑调用失败：${err instanceof Error ? err.message : String(err)}`,
      actor: 'system',
      kind: 'note',
    });
    return { instruction: '', done: false };
  }
  // The brain rules on the round that just closed. When it omits a verdict,
  // infer deterministically from the closed round's transport result.
  const lastClosedRound = state.rounds.length
    ? state.rounds[state.rounds.length - 1]
    : null;
  const roundVerdict = brain.roundVerdict
    ?? inferRoundVerdict(lastClosedRound?.result);
  if (lastClosedRound && !lastClosedRound.verdict) {
    await deps.recordVerdict?.({ round: lastClosedRound.n, verdict: roundVerdict });
  }
  if (brain.done) return { instruction: '', done: true, roundVerdict };
  const instruction = (brain.instruction || '').trim();
  if (!instruction) {
    await deps.note({ text: '监管大脑未给出下一步指令', actor: 'system', kind: 'note' });
    return { instruction: '', done: false, roundVerdict };
  }
  // Record the supervisor's reasoning as a "think" event before dispatching.
  // The one-line summary (folded-card UI) leads the note when present.
  await deps.note({
    text: brain.summary
      ? `${brain.summary} —— ${brain.thought || '（无显式分析）'}`
      : (brain.thought || '（无显式分析）'),
    actor: 'supervisor',
    kind: 'think',
    round: state.rounds.length + 1,
  });
  return { instruction, done: false, roundVerdict };
}

/**
 * One scheduler tick. Returns true when it started a round (so the caller can
 * mark the loop busy). Everything else is a no-op that will be retried.
 *
 * List mode (`mode === 'list'`) replays the user task list one instruction per
 * round. Think mode (`mode === 'think'`) asks the LLM brain to read the goal +
 * transcript + last reply and return the next instruction (or `done`).
 */
export async function runSupervisorTick(
  deps: RuntimeLoopDeps,
  inFlight = false,
): Promise<boolean> {
  const state = deps.getState();
  if (!shouldRuntimeAct(state, inFlight)) return false;
  if (hasOpenRound(state)) return false;
  if (!(await deps.claimLeadership(deps.ownerId))) return false;

  const sessionId = state.targetSessionId;
  if (!sessionId) return false;

  let instruction: string;
  let taskId: string | undefined;
  let source = 'in-app';

  // Mid-run user instructions (插队/打断) always win over the task list and
  // the think-mode brain: they were queued explicitly by the user.
  const queuedUserInstruction = deps.takeUserInstruction
    ? deps.takeUserInstruction()
    : shiftPendingUserInstruction();
  if (queuedUserInstruction) {
    instruction = queuedUserInstruction;
    source = 'user';
  } else if (state.mode === 'think') {
    const decision = await decideThinkInstruction(deps, state);
    if (decision.done) {
      await deps.complete('监管大脑判定任务已完成');
      return true;
    }
    if (!decision.instruction) return false;
    instruction = decision.instruction;
    source = 'in-app-think';
  } else {
    const task = pickNextTask(state);
    if (!task) return false;
    instruction = task.text;
    taskId = task.id;
  }

  const baseline = baselineMessageIdOf(deps.getSessions(), sessionId);
  const dispatched = await deps.dispatch({
    sessionId,
    text: instruction,
    taskId,
    source,
    key: `${source}:${state.rounds.length + 1}:${deps.now()}`,
  });
  if (!dispatched.ok) return false;

  // The coordinator's send() resolves only after the whole streaming turn
  // finishes, so reading the snapshot afterwards gives the real final reply.
  // A timeout prevents a hung provider from freezing the supervisor forever.
  const timeoutMs = deps.roundTimeoutMs ?? SUPERVISOR_ROUND_TIMEOUT_MS;
  let timedOut = false;
  const sendPromise = deps.send(sessionId, instruction).then(
    (result) => ({ ok: result.ok, reason: result.reason }),
    (err) => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }),
  );
  const outcome = await Promise.race([
    sendPromise,
    new Promise<{ ok: boolean; reason?: string }>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve({ ok: false, reason: 'timeout' });
      }, timeoutMs);
    }),
  ]);
  if (timedOut) deps.stopSession(sessionId);

  const found = findRoundReply(deps.getSessions(), sessionId, baseline);
  const result: SupervisorRoundResult = outcome.ok
    ? classifyReplyMessage(found?.message ?? null)
    : (timedOut ? 'timeout' : 'failed');
  // List mode classifies the round deterministically from the transport
  // result (pass / execution_defect); think mode's brain refines it next tick
  // (plan_defect detection needs the brain).
  await deps.reply({
    text: found?.message?.content || (outcome.ok ? '' : outcome.reason || '派发失败'),
    result,
    key: found?.key ?? `${sessionId}:timeout:${deps.now()}`,
    verdict: state.mode === 'think' ? undefined : inferRoundVerdict(result),
  });
  return true;
}

/** Module-level singleton: at most one loop per renderer process, reference
 * counted so a remount during a layout branch switch cannot stop it. */
let running = false;
let refCount = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
const OWNER_ID = `renderer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const realDeps: RuntimeLoopDeps = {
  now: () => Date.now(),
  getState: getSupervisorSessionSnapshot,
  getSessions: () => latestAISessionsSnapshot,
  claimLeadership: (ownerId) => supervisorActions.claimLeadership(ownerId),
  dispatch: async (payload) => supervisorActions.dispatch(payload),
  reply: async (payload) => supervisorActions.reply(payload),
  recordVerdict: async (payload) => supervisorActions.verdict(payload),
  think: async (input) => supervisorActions.think(input),
  complete: async (reason) => supervisorActions.complete(reason),
  note: async (payload) => supervisorActions.note(payload),
  send: async (sessionId, text) => {
    const coordinator = getAIMonitorCoordinator();
    if (!coordinator) return { ok: false, reason: 'no-coordinator' };
    return coordinator.send(sessionId, text);
  },
  stopSession: (sessionId) => getAIMonitorCoordinator()?.stop(sessionId),
  ownerId: OWNER_ID,
};

/** Start the singleton loop. Safe to call from multiple mounted components. */
export function startSupervisorRuntime(): () => void {
  refCount += 1;
  if (running) {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      refCount = Math.max(0, refCount - 1);
      if (refCount === 0) stopRuntimeLoops();
    };
  }
  running = true;
  void supervisorActions.claimLeadership(OWNER_ID);
  heartbeat = setInterval(() => {
    void supervisorActions.claimLeadership(OWNER_ID);
  }, SUPERVISOR_HEARTBEAT_MS);
  timer = setInterval(() => {
    if (inFlight) return;
    inFlight = true;
    void runSupervisorTick(realDeps, false)
      .catch((err) => console.warn('[Supervisor] tick failed:', err))
      .finally(() => { inFlight = false; });
  }, SUPERVISOR_TICK_MS);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) stopRuntimeLoops();
  };
}

function stopRuntimeLoops(): void {
  running = false;
  if (timer) clearInterval(timer);
  if (heartbeat) clearInterval(heartbeat);
  timer = null;
  heartbeat = null;
  const bridge = (window as unknown as {
    netcatty?: { supervisorReleaseLeadership?: (id: string) => Promise<boolean> };
  }).netcatty;
  void bridge?.supervisorReleaseLeadership?.(OWNER_ID);
}

/** Immediately abort the target session's streaming turn (used by the Stop button). */
export function stopSupervisorTargetStreaming(sessionId: string | null): void {
  if (!sessionId) return;
  getAIMonitorCoordinator()?.stop(sessionId);
}

/* ------------------------------------------------------------------ *
 * User mid-run instructions (插队 / 打断)
 *
 * Both funnel into a renderer-side FIFO that the tick loop drains
 * BEFORE any pending task / brain decision, so a user instruction
 * always runs as the next round. "打断" additionally aborts the live
 * turn: the in-flight tick records the aborted round ('stopped') and
 * the queued instruction is dispatched on the following tick.
 * ------------------------------------------------------------------ */

const pendingUserInstructions: string[] = [];

function isSupervisorActive(state: SupervisorSessionState): boolean {
  return state.status === 'running' && !state.halted && !state.passive;
}

function noteUserInstruction(text: string, interrupt: boolean): void {
  void supervisorActions.note({
    text: interrupt ? `用户打断：中止当前轮并下发新指令：${text}` : `用户插队指令：${text}`,
    actor: 'user',
    kind: 'note',
  }).catch(() => { /* transcript note is best-effort */ });
}

/** Queue a user instruction to run as the NEXT round, ahead of pending
 * tasks / brain decisions. The live turn (if any) finishes normally. */
export function queueSupervisorUserInstruction(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  const state = getSupervisorSessionSnapshot();
  if (!isSupervisorActive(state)) return false;
  pendingUserInstructions.unshift(text);
  noteUserInstruction(text, false);
  return true;
}

/** Interrupt mode: abort the live turn immediately AND queue the instruction
 * as the next round. The aborted round is recorded as 'stopped' by the
 * in-flight tick; the user instruction dispatches on the following tick. */
export function requestSupervisorInterrupt(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  const state = getSupervisorSessionSnapshot();
  if (!isSupervisorActive(state)) return false;
  pendingUserInstructions.unshift(text);
  noteUserInstruction(text, true);
  stopSupervisorTargetStreaming(state.targetSessionId);
  return true;
}

/** Test hook: drain the queue without dispatching. */
export function clearSupervisorUserQueueForTests(): void {
  pendingUserInstructions.length = 0;
}

function shiftPendingUserInstruction(): string | null {
  return pendingUserInstructions.shift() ?? null;
}
