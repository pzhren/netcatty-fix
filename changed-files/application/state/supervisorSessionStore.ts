/**
 * supervisorSessionStore — renderer-side mirror of the main-process Supervisor
 * Agent state. Uses `useSyncExternalStore` so every window re-renders from one
 * broadcast source of truth; all mutations go through IPC and come back via the
 * same broadcast (plus the invoke result for immediate feedback).
 */

import { useSyncExternalStore } from 'react';
import { getNetcattyBridge } from '../../infrastructure/ai/aiChatStreamingSupport';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import type {
  SupervisorSessionState,
  SupervisorStartPayload,
  SupervisorDispatchPayload,
  SupervisorReplyPayload,
  SupervisorVerdictPayload,
  SupervisorDispatchResult,
  SupervisorBrainInput,
  SupervisorBrainResult,
  SupervisorBudget,
  SupervisorTaskModel,
  SupervisorRunRecord,
  SupervisorRunSummary,
} from '../../infrastructure/ai/supervisorTypes';

/** Renderer-side "brain" for think mode. Registered by the AI chat harness
 * (which owns the active provider config) and called by the supervisor runtime. */
export type SupervisorBrainFn = (input: SupervisorBrainInput) => Promise<SupervisorBrainResult>;

let supervisorBrain: SupervisorBrainFn | null = null;

export function registerSupervisorBrain(fn: SupervisorBrainFn | null): void {
  supervisorBrain = fn;
}

export function getSupervisorBrain(): SupervisorBrainFn | null {
  return supervisorBrain;
}

export const EMPTY_SUPERVISOR_STATE: SupervisorSessionState = Object.freeze({
  version: 1,
  status: 'idle',
  halted: false,
  passive: false,
  goal: '',
  targetSessionId: null,
  targetLabel: '',
  mode: 'list',
  taskModel: null,
  tasks: [],
  rounds: [],
  events: [],
  budget: { maxRounds: 8, maxWallClockSec: 3600, stallLimit: 3, errorLimit: 3 },
  startedAt: null,
  updatedAt: null,
  finishedAt: null,
  stopReason: null,
  eventSeq: 0,
}) as SupervisorSessionState;

type Listener = () => void;

class SupervisorSessionStore {
  private snapshot: SupervisorSessionState = EMPTY_SUPERVISOR_STATE;
  private listeners = new Set<Listener>();
  private initialized = false;
  private unsubscribe: (() => void) | null = null;

  getSnapshot = (): SupervisorSessionState => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    void this.initialize();
    return () => this.listeners.delete(listener);
  };

  private emit(next: SupervisorSessionState) {
    if (!next || typeof next !== 'object') return;
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }

  /** Idempotent: load the authoritative state once and subscribe to changes. */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const bridge = getNetcattyBridge();
    if (!bridge?.supervisorGetState) return;
    try {
      this.emit(await bridge.supervisorGetState());
    } catch (err) {
      console.warn('[Supervisor] get-state failed:', err);
    }
    this.unsubscribe = bridge.supervisorOnState?.((state) => this.emit(state)) ?? null;
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.initialized = false;
  }

  setState(state: SupervisorSessionState): void {
    this.emit(state);
  }
}

export const supervisorSessionStore = new SupervisorSessionStore();

export function useSupervisorSession(): SupervisorSessionState {
  return useSyncExternalStore(
    supervisorSessionStore.subscribe,
    supervisorSessionStore.getSnapshot,
    supervisorSessionStore.getSnapshot,
  );
}

/* ------------------------------------------------------------------ *
 * 运行总结 — end-of-run debrief (进度 + 结果) rendered by the console.
 *
 * When a run reaches a terminal status (completed / stopped / budget
 * exhausted / stalled / error loop), the console auto-asks the supervisor
 * brain for a progress-and-results summary. The summarizer is registered by
 * the AI harness next to the brain / 研讨 runner and routes through the same
 * model pool; it is a pure text turn, no CLI-session resume needed.
 * ------------------------------------------------------------------ */

export interface SupervisorRunSummaryInput {
  status: SupervisorSessionState['status'];
  goal: string;
  stopReason: string | null;
  rounds: ReadonlyArray<{
    n: number;
    result: string | null;
    digest: string | null;
    text: string;
  }>;
  elapsedSec: number;
  /** User-written summary guidelines appended to the system prompt (may be blank). */
  customPrompt?: string;
}

export type SupervisorRunSummarizerFn = (
  input: SupervisorRunSummaryInput,
  onDelta?: (delta: string) => void,
  abortSignal?: AbortSignal,
) => Promise<string>;

let supervisorRunSummarizer: SupervisorRunSummarizerFn | null = null;

export function registerSupervisorRunSummarizer(fn: SupervisorRunSummarizerFn | null): void {
  supervisorRunSummarizer = fn;
}

export function getSupervisorRunSummarizer(): SupervisorRunSummarizerFn | null {
  return supervisorRunSummarizer;
}

/* The generated summary lives in a module-level store (not component state):
 * the console panel unmounts on mode switches / tab changes, and a local
 * useState would lose the debrief — remounting would then regenerate it from
 * scratch on every open. Each finished run's summary is kept in a history
 * list (persisted), so starting a new run never destroys the previous
 * debrief — the card shows the "active" record and 历史 lets the user
 * revisit older ones. */

export interface SupervisorRunSummaryRecord {
  /** finishedAt (ms) of the run this summary belongs to. */
  key: number;
  text: string;
  error: string | null;
  generating: boolean;
}

type SummaryListener = () => void;

/** undefined = not yet hydrated from localStorage (lazy, first read wins). */
let runSummaryRecord: SupervisorRunSummaryRecord | null | undefined;
let runSummaryHistory: SupervisorRunSummaryRecord[] | undefined;
const runSummaryListeners = new Set<SummaryListener>();

const SUPERVISOR_RUN_SUMMARY_HISTORY_KEY = 'netcatty_supervisor_run_summaries_v2';
const SUPERVISOR_RUN_SUMMARY_STORAGE_KEY_LEGACY = 'netcatty_supervisor_run_summary_v1';
const SUPERVISOR_RUN_SUMMARY_HISTORY_MAX = 20;

interface PersistedSummaryEntry {
  key: number;
  text: string;
  error: string | null;
}

function isPersistedEntry(value: unknown): value is PersistedSummaryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as PersistedSummaryEntry;
  return typeof entry.key === 'number'
    && Number.isFinite(entry.key)
    && typeof entry.text === 'string'
    && (entry.error === null || typeof entry.error === 'string');
}

function readPersistedRunSummaries(): {
  active: SupervisorRunSummaryRecord | null;
  history: SupervisorRunSummaryRecord[];
} {
  try {
    let raw = localStorageAdapter.readString(SUPERVISOR_RUN_SUMMARY_HISTORY_KEY);
    if (!raw) {
      // Migrate the pre-history single-record format (v1) so the user's last
      // debrief survives the upgrade.
      const legacy = localStorageAdapter.readString(SUPERVISOR_RUN_SUMMARY_STORAGE_KEY_LEGACY);
      if (legacy) {
        try {
          const old = JSON.parse(legacy) as PersistedSummaryEntry;
          if (isPersistedEntry(old) && old.text.trim()) {
            raw = JSON.stringify({ activeKey: old.key, history: [old] });
          }
        } catch { /* malformed legacy entry — ignore */ }
      }
    }
    if (!raw) return { active: null, history: [] };
    const parsed = JSON.parse(raw) as { activeKey?: unknown; history?: unknown };
    const history = Array.isArray(parsed.history)
      ? parsed.history.filter(isPersistedEntry)
        .map((entry) => ({ ...entry, generating: false })) // never resume a half-finished generation after restart
        .sort((a, b) => b.key - a.key)
        .slice(0, SUPERVISOR_RUN_SUMMARY_HISTORY_MAX)
      : [];
    const activeKey = typeof parsed.activeKey === 'number' ? parsed.activeKey : history[0]?.key;
    const active = history.find((entry) => entry.key === activeKey) ?? null;
    return { active, history };
  } catch {
    return { active: null, history: [] };
  }
}

function persistRunSummaries(): void {
  try {
    localStorageAdapter.writeString(SUPERVISOR_RUN_SUMMARY_HISTORY_KEY, JSON.stringify({
      activeKey: runSummaryRecord?.key ?? null,
      history: runSummaryHistory.map(({ key, text, error }) => ({ key, text, error })),
    }));
  } catch {
    // Quota / private mode — the in-memory value still applies this session.
  }
}

function ensureRunSummariesHydrated(): void {
  if (runSummaryRecord === undefined || runSummaryHistory === undefined) {
    const hydrated = readPersistedRunSummaries();
    runSummaryRecord = hydrated.active;
    runSummaryHistory = hydrated.history;
  }
}

function upsertHistoryEntry(entry: SupervisorRunSummaryRecord): void {
  const history = runSummaryHistory ?? [];
  const rest = history.filter((item) => item.key !== entry.key);
  const finished: SupervisorRunSummaryRecord = { ...entry, generating: false };
  runSummaryHistory = [finished, ...rest].sort((a, b) => b.key - a.key).slice(0, SUPERVISOR_RUN_SUMMARY_HISTORY_MAX);
}

const runSummaryStore = {
  getSnapshot(): SupervisorRunSummaryRecord | null {
    ensureRunSummariesHydrated();
    return runSummaryRecord;
  },
  subscribe(listener: SummaryListener): () => void {
    runSummaryListeners.add(listener);
    return () => runSummaryListeners.delete(listener);
  },
};

function emitRunSummaryChange(): void {
  runSummaryListeners.forEach((listener) => listener());
}

/** The card's active record: the latest summary, or a historical one the user
 * picked from the 历史 list. */
export function setSupervisorRunSummaryRecord(record: SupervisorRunSummaryRecord | null): void {
  ensureRunSummariesHydrated();
  runSummaryRecord = record;
  if (record && !record.generating) upsertHistoryEntry(record);
  persistRunSummaries();
  emitRunSummaryChange();
}

export function getSupervisorRunSummaryRecord(): SupervisorRunSummaryRecord | null {
  ensureRunSummariesHydrated();
  return runSummaryRecord;
}

/** Drop only the active card (new run started); the saved history survives. */
export function clearSupervisorRunSummaryRecord(): void {
  ensureRunSummariesHydrated();
  runSummaryRecord = null;
  persistRunSummaries();
  emitRunSummaryChange();
}

/** Drop everything including the saved history (console wipe). */
export function clearSupervisorRunSummaries(): void {
  runSummaryRecord = null;
  runSummaryHistory = [];
  try { localStorageAdapter.remove(SUPERVISOR_RUN_SUMMARY_HISTORY_KEY); } catch { /* ignore */ }
  emitRunSummaryChange();
}

/** Show a saved (historical) summary in the card again. */
export function selectSupervisorRunSummaryRecord(key: number): void {
  ensureRunSummariesHydrated();
  const entry = (runSummaryHistory ?? []).find((item) => item.key === key);
  if (!entry) return;
  runSummaryRecord = entry;
  persistRunSummaries();
  emitRunSummaryChange();
}

export function getSupervisorRunSummaryHistory(): SupervisorRunSummaryRecord[] {
  ensureRunSummariesHydrated();
  return runSummaryHistory ?? [];
}

export function useSupervisorRunSummary(): SupervisorRunSummaryRecord | null {
  return useSyncExternalStore(
    runSummaryStore.subscribe,
    runSummaryStore.getSnapshot,
    runSummaryStore.getSnapshot,
  );
}

export function useSupervisorRunSummaryHistory(): SupervisorRunSummaryRecord[] {
  return useSyncExternalStore(
    runSummaryStore.subscribe,
    getSupervisorRunSummaryHistory,
    getSupervisorRunSummaryHistory,
  );
}

/** Pure prompt builder — kept here so the harness stays thin and the wording
 * is testable without React. */
export function buildSupervisorRunSummaryPrompt(input: SupervisorRunSummaryInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemSections = [
    '你是自主模式监督 Agent 的结算助手。一次运行已结束，请写一份面向「实验项目」的进度总结——不是复述本次运行的会话流水。',
    '要求：中文输出；Markdown 格式；包含三个小节：',
    '## 实验项目进度（结合任务目标与轮次记录，判断项目当前推进到哪个阶段：已完成什么、正在进行什么、尚未开始什么）',
    '## 关键结果与证据（有证据支撑的结论 / 改动 / 数据；只引用记录中真实存在的文件与行号，不得编造）',
    '## 后续规划（下一步行动计划：按优先级列出 3-5 条可执行的最小行动，每条注明预期产出与依赖；有风险的地方单独标注）',
    '规则：',
    '- 本次运行若没有任何已完成的轮次（例如被手动停止），先明确一句「本次运行未产生新的可结算进展」，然后基于任务目标与已有记录推断项目整体进度，并给出从当前状态继续的规划——不要只罗列"轮次为 0"之类的运行元数据；',
    '- 允许使用可用工具核查项目代码、实验记录与日志来支撑进度判断，但引用必须真实；',
    '- 只依据记录与核查结果作答，不确定的结论标注「待确认」。',
  ];
  const custom = typeof input.customPrompt === 'string' ? input.customPrompt.trim() : '';
  if (custom) {
    systemSections.push(
      '',
      `【用户指定的总结要求（必须遵守）】\n${custom}`,
      '（若以上要求与"不得编造事实"冲突，以事实为准。）',
    );
  }
  const systemPrompt = systemSections.join('\n');

  const roundLines = input.rounds.length > 0
    ? input.rounds.map((round) => {
      const result = round.result ? `结果=${round.result}` : '结果=未知';
      const digest = round.digest ? `摘要：${round.digest}` : '摘要：无';
      const reply = round.text.trim()
        ? `要点：${round.text.trim().replace(/\s+/g, ' ').slice(0, 600)}`
        : '要点：无';
      return `- 第 ${round.n} 轮（${result}）${digest}；${reply}`;
    }).join('\n')
    : '- （本记录没有任何已完成的轮次）';

  const userPrompt = [
    `任务目标：${input.goal || '（未记录目标）'}`,
    `结束状态：${input.status}${input.stopReason ? `（${input.stopReason}）` : ''}`,
    `总耗时：${Math.floor(input.elapsedSec / 60)} 分 ${input.elapsedSec % 60} 秒`,
    `轮次记录（共 ${input.rounds.length} 轮）：`,
    roundLines,
  ].join('\n');

  return { systemPrompt, userPrompt };
}

export function getSupervisorSessionSnapshot(): SupervisorSessionState {
  return supervisorSessionStore.getSnapshot();
}

function requireBridge() {
  const bridge = getNetcattyBridge();
  if (!bridge?.supervisorGetState) {
    throw new Error('supervisor bridge unavailable');
  }
  return bridge;
}

/**
 * Archived supervisor runs — kept separate from the normal chat session
 * history. The main process archives the live transcript whenever a run is
 * replaced or cleared, so this list survives "新建会话".
 */
class SupervisorRunHistoryStore {
  private snapshot: SupervisorRunSummary[] = [];
  private listeners = new Set<Listener>();
  private loading = false;

  getSnapshot = (): SupervisorRunSummary[] => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(next: SupervisorRunSummary[]) {
    this.snapshot = Array.isArray(next) ? next : [];
    this.listeners.forEach((listener) => listener());
  }

  async refresh(): Promise<SupervisorRunSummary[]> {
    const bridge = getNetcattyBridge();
    if (!bridge?.supervisorHistory) {
      this.emit([]);
      return this.snapshot;
    }
    if (this.loading) return this.snapshot;
    this.loading = true;
    try {
      const result = await bridge.supervisorHistory();
      this.emit(result?.runs ?? []);
    } catch (err) {
      console.warn('[Supervisor] history failed:', err);
    } finally {
      this.loading = false;
    }
    return this.snapshot;
  }

  async getRun(id: string): Promise<SupervisorRunRecord | null> {
    const bridge = getNetcattyBridge();
    if (!bridge?.supervisorHistoryRun) return null;
    const result = await bridge.supervisorHistoryRun(id);
    return result?.run ?? null;
  }
}

export const supervisorRunHistoryStore = new SupervisorRunHistoryStore();

export function useSupervisorRunHistory(): SupervisorRunSummary[] {
  return useSyncExternalStore(
    supervisorRunHistoryStore.subscribe,
    supervisorRunHistoryStore.getSnapshot,
    supervisorRunHistoryStore.getSnapshot,
  );
}

export const supervisorActions = {
  async start(payload: SupervisorStartPayload): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorStart!(payload);
    supervisorSessionStore.setState(state);
    // A fresh start archives whatever run occupied the live slot.
    void supervisorRunHistoryStore.refresh();
    return state;
  },

  async stop(reason = '用户手动停止'): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorStop!({ reason });
    supervisorSessionStore.setState(state);
    return state;
  },

  /** Runtime budget tuning: raise / lower limits while the run is active. */
  async updateBudget(patch: Partial<SupervisorBudget>): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorUpdateBudget!(patch);
    supervisorSessionStore.setState(state);
    return state;
  },

  /**
   * Runtime task-Agent model tuning: switch or clear the run-scoped model.
   * The coordinator reads `state.taskModel` on every dispatch, so the change
   * takes effect from the next round (an in-flight round is untouched).
   */
  async updateTaskModel(taskModel: SupervisorTaskModel | null): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorUpdateTaskModel!({ taskModel });
    supervisorSessionStore.setState(state);
    return state;
  },

  async clear(): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorClear!();
    supervisorSessionStore.setState(state);
    // The cleared transcript now lives in the run history.
    void supervisorRunHistoryStore.refresh();
    return state;
  },

  async note(payload: { text: string; actor?: string; kind?: string; round?: number }): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorNote!(payload);
    supervisorSessionStore.setState(state);
    return state;
  },

  /** Think mode: the supervisor brain decided the goal is met. */
  async complete(reason = '监管大脑判定任务已完成'): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorComplete!({ reason });
    supervisorSessionStore.setState(state);
    return state;
  },

  /** Think mode: ask the registered LLM brain for the next instruction. */
  async think(input: SupervisorBrainInput): Promise<SupervisorBrainResult> {
    const brain = getSupervisorBrain();
    if (!brain) {
      return {
        thought: '未配置监管大脑（应用当前 AI Provider 不可用）',
        instruction: input.initialPlan || '继续执行下一步',
        done: false,
      };
    }
    return brain(input);
  },

  async dispatch(payload: SupervisorDispatchPayload): Promise<SupervisorDispatchResult> {
    const result = await requireBridge().supervisorDispatch!(payload);
    supervisorSessionStore.setState(result.state);
    return result;
  },

  async reply(payload: SupervisorReplyPayload): Promise<SupervisorSessionState> {
    const state = await requireBridge().supervisorReply!(payload);
    supervisorSessionStore.setState(state);
    return state;
  },

  /** Attach the brain's verdict to an already-closed round (think mode). */
  async verdict(payload: SupervisorVerdictPayload): Promise<SupervisorSessionState> {
    const bridge = requireBridge();
    if (!bridge.supervisorVerdict) return getSupervisorSessionSnapshot();
    const state = await bridge.supervisorVerdict(payload);
    supervisorSessionStore.setState(state);
    return state;
  },

  async claimLeadership(ownerId: string): Promise<boolean> {
    const bridge = getNetcattyBridge();
    if (!bridge?.supervisorClaimLeadership) return false;
    return bridge.supervisorClaimLeadership(ownerId);
  },
};
