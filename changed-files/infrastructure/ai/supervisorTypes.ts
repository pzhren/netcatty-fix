/**
 * Supervisor Agent — shared wire types for the in-app "监管 Agent".
 *
 * The authoritative state lives in the Electron main process
 * (`electron/bridges/supervisorSession.cjs`). These types mirror that JSON
 * shape so the renderer store, runtime and UI all agree on one contract.
 */

export type SupervisorStatus =
  | 'idle'
  | 'running'
  | 'stopped'
  | 'completed'
  | 'budget_exhausted'
  | 'stalled'
  | 'error_loop';

export type SupervisorActor = 'supervisor' | 'agent' | 'user' | 'system';

export type SupervisorEventKind =
  | 'start'
  | 'dispatch'
  | 'reply'
  | 'verdict'
  | 'think'
  | 'consult'
  | 'stop'
  | 'finish'
  | 'note';

/** How the supervisor decides the next instruction each round. */
export type SupervisorMode = 'list' | 'think';

export type SupervisorRoundResult =
  | 'complete'
  | 'empty'
  | 'error'
  | 'failed'
  | 'stopped'
  | 'timeout'
  | 'stale_snapshot'
  | 'session_missing';

export interface SupervisorEvent {
  id: string;
  at: number;
  actor: SupervisorActor;
  kind: SupervisorEventKind;
  text: string;
  round: number | null;
  result: SupervisorRoundResult | null;
  key: string | null;
}

export interface SupervisorTask {
  id: string;
  text: string;
  status: 'pending' | 'done' | 'failed';
}

export interface SupervisorRound {
  n: number;
  taskId: string | null;
  source: string;
  text: string;
  dispatchedAt: number | null;
  completedAt: number | null;
  result: SupervisorRoundResult | null;
  /** Pipeline verdict (multi-agent): pass / plan_defect / execution_defect. */
  verdict?: 'pass' | 'plan_defect' | 'execution_defect' | null;
  digest: string | null;
  replyKey: string | null;
}

export interface SupervisorBudget {
  maxRounds: number;
  maxWallClockSec: number;
  stallLimit: number;
  errorLimit: number;
}

/**
 * Explicit model for the *task* Agent of one supervisor run.
 *
 * Decoupled from the autonomous-mode model selection on purpose: users often
 * want the supervisor brain on the strongest (expensive) model while the task
 * Agent runs on a cheaper one. `providerId` is optional — external CLI agents
 * authenticate themselves, so only `modelId` applies to them.
 */
export interface SupervisorTaskModel {
  providerId?: string;
  modelId: string;
}

export interface SupervisorSessionState {
  version: number;
  status: SupervisorStatus;
  halted: boolean;
  passive: boolean;
  goal: string;
  targetSessionId: string | null;
  targetLabel: string;
  mode: SupervisorMode;
  /** Run-scoped task-Agent model override; null = use the agent's own selection. */
  taskModel: SupervisorTaskModel | null;
  tasks: SupervisorTask[];
  rounds: SupervisorRound[];
  events: SupervisorEvent[];
  budget: SupervisorBudget;
  startedAt: number | null;
  updatedAt: number | null;
  finishedAt: number | null;
  stopReason: string | null;
  eventSeq: number;
}

/**
 * One archived supervisor run. The supervisor console has a single live slot;
 * every new-chat / clear detaches the live transcript into the history list so
 * previous supervisor conversations stay readable.
 */
export interface SupervisorRunRecord extends SupervisorSessionState {
  id: string;
  archivedAt: number | null;
}

/** List-row projection of an archived run (no transcript payload). */
export interface SupervisorRunSummary {
  id: string;
  archivedAt: number | null;
  status: SupervisorStatus;
  goal: string;
  targetLabel: string;
  targetSessionId: string | null;
  mode: SupervisorMode;
  taskModel: SupervisorTaskModel | null;
  startedAt: number | null;
  finishedAt: number | null;
  stopReason: string | null;
  roundCount: number;
  eventCount: number;
}

export interface SupervisorRunHistoryResult {
  ok: boolean;
  runs: SupervisorRunSummary[];
}

export interface SupervisorRunDetailResult {
  ok: boolean;
  error?: string;
  run: SupervisorRunRecord | null;
}

export interface SupervisorStartPayload {
  goal: string;
  targetSessionId: string;
  targetLabel?: string;
  tasks: string[];
  passive?: boolean;
  /** 'list' replays the task list (default); 'think' asks an LLM to decide each step. */
  mode?: SupervisorMode;
  /** Optional run-scoped model for the task Agent (independent of autonomous mode). */
  taskModel?: SupervisorTaskModel | null;
  budget?: Partial<SupervisorBudget>;
  /** Follow-up rounds keep the previous transcript visible instead of resetting. */
  preserveHistory?: boolean;
}

export interface SupervisorDispatchPayload {
  sessionId: string | null;
  text: string;
  taskId?: string | null;
  source?: string;
  key?: string;
}

export interface SupervisorReplyPayload {
  text: string;
  result: SupervisorRoundResult;
  reason?: string;
  key?: string;
  /** Round-verdict classification (multi-agent pipeline); absent = infer. */
  verdict?: 'pass' | 'plan_defect' | 'execution_defect';
}

/** Attach a verdict to an already-closed round (think mode: the brain rules
 * on the previous round at the start of the next tick). */
export interface SupervisorVerdictPayload {
  round: number;
  verdict: 'pass' | 'plan_defect' | 'execution_defect';
}

export interface SupervisorDispatchResult {
  ok: boolean;
  error?: string;
  round?: number | null;
  state: SupervisorSessionState;
}

/** Result labels used by the transcript badges (kept in sync with the UI). */
export const SUPERVISOR_TERMINAL_STATUSES: readonly SupervisorStatus[] = Object.freeze([
  'stopped',
  'completed',
  'budget_exhausted',
  'stalled',
  'error_loop',
]);

/** One round of context handed to the supervisor "brain" (think mode). */
export interface SupervisorBrainStep {
  instruction: string;
  reply: string;
  /** 该轮的落点（completed / timeout / failed / …），空回复时尤其关键。 */
  result?: SupervisorRoundResult | null;
}

export interface SupervisorBrainInput {
  goal: string;
  /** Initial plan / first-step hints supplied by the user (may be empty). */
  initialPlan: string;
  /**
   * 执行计划 produced in the side-panel 研讨室 (user ↔ supervisor discussion).
   * Standing context: the brain must keep its dispatches consistent with the
   * approach the user already agreed to.
   */
  brief?: string | null;
  /** Prior rounds, oldest first. Empty before the first round. */
  transcript: SupervisorBrainStep[];
  /** Most recent assistant reply, or null before the first round. */
  lastReply: string | null;
  /** 1-based round number about to be dispatched. */
  round: number;
  maxRounds: number;
}

export interface SupervisorBrainResult {
  /** Short reasoning shown in the transcript (always recorded). */
  thought: string;
  /** The next instruction to dispatch to the main conversation Agent. */
  instruction: string;
  /** True when the supervisor decides the goal is achieved. */
  done: boolean;
  /**
   * Round-verdict classification (multi-agent pipeline): 'pass' closes the
   * round; 'plan_defect' bounces back to the lead for re-planning;
   * 'execution_defect' bounces back to the executor. Undefined for legacy
   * results — the runtime then infers it from the transport result.
   */
  roundVerdict?: 'pass' | 'plan_defect' | 'execution_defect';
  /** One-line summary supplied by the brain for the folded card UI. */
  summary?: string;
}

export function isSupervisorTerminal(status: SupervisorStatus): boolean {
  return SUPERVISOR_TERMINAL_STATUSES.includes(status);
}

export function supervisorPendingTasks(state: SupervisorSessionState): SupervisorTask[] {
  return state.tasks.filter((task) => task.status === 'pending');
}
