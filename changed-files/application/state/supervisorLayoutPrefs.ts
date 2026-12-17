import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

/**
 * Supervisor panel layout preferences — draggable split width.
 *
 * Pure module: no React, no DOM access. Lives in the application layer so
 * components can persist UI prefs without importing infrastructure directly
 * (same partition as aiMonitorLayout.ts).
 */

export const SUPERVISOR_SETUP_WIDTH_STORAGE_KEY = 'netcatty_supervisor_setup_width_v1';
export const SUPERVISOR_SETUP_WIDTH_DEFAULT = 340;
export const SUPERVISOR_SETUP_WIDTH_MIN = 260;
/** The transcript column keeps at least this much room when dragging. */
export const SUPERVISOR_SETUP_WIDTH_GAP = 380;

export function clampSupervisorSetupWidth(value: number, maxWidth: number): number {
  return Math.min(
    Math.max(Math.round(value), SUPERVISOR_SETUP_WIDTH_MIN),
    Math.max(SUPERVISOR_SETUP_WIDTH_MIN + 40, maxWidth),
  );
}

export function readSupervisorSetupWidth(): number {
  try {
    const raw = localStorageAdapter.readString(SUPERVISOR_SETUP_WIDTH_STORAGE_KEY);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? clampSupervisorSetupWidth(parsed, 1200) : SUPERVISOR_SETUP_WIDTH_DEFAULT;
  } catch {
    return SUPERVISOR_SETUP_WIDTH_DEFAULT;
  }
}

export function writeSupervisorSetupWidth(width: number): void {
  try {
    localStorageAdapter.writeString(SUPERVISOR_SETUP_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Quota / private mode — layout preference is non-critical.
  }
}

/**
 * Side-panel assistant mode. `smart` (🧠 智能模式) routes each task to one of
 * the three concrete modes (auto=监管 / supervisor=自主 / collab=协作) after
 * showing a confirm card; the other three run directly in that mode.
 */
export type AiAssistantMode = 'smart' | 'auto' | 'supervisor' | 'collab';

export const AI_ASSISTANT_MODE_STORAGE_KEY = 'netcatty_ai_assistant_mode_v1';

export const AI_ASSISTANT_MODES: readonly AiAssistantMode[] = ['smart', 'auto', 'supervisor', 'collab'];

export function isAiAssistantMode(value: unknown): value is AiAssistantMode {
  return value === 'smart' || value === 'auto' || value === 'supervisor' || value === 'collab';
}

export function readAiAssistantMode(): AiAssistantMode {
  try {
    const raw = localStorageAdapter.readString(AI_ASSISTANT_MODE_STORAGE_KEY);
    if (isAiAssistantMode(raw)) return raw;
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function writeAiAssistantMode(mode: AiAssistantMode): void {
  try {
    localStorageAdapter.writeString(AI_ASSISTANT_MODE_STORAGE_KEY, mode);
  } catch {
    // Non-critical.
  }
}

/**
 * 研讨室的自定义提示词：用户手写的「回复注意事项」（对话风格、称呼、禁忌、
 * 输出偏好……）。每轮研讨都会注入到监督 Agent 的系统提示，避免反复口述。
 * 留空 = 使用默认风格。
 */
export const SUPERVISOR_CUSTOM_PROMPT_STORAGE_KEY = 'netcatty_supervisor_custom_prompt_v1';
export const SUPERVISOR_CUSTOM_PROMPT_MAX = 4000;

export function normalizeSupervisorCustomPrompt(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > SUPERVISOR_CUSTOM_PROMPT_MAX
    ? trimmed.slice(0, SUPERVISOR_CUSTOM_PROMPT_MAX)
    : trimmed;
}

export function readSupervisorCustomPrompt(): string {
  try {
    return normalizeSupervisorCustomPrompt(
      localStorageAdapter.readString(SUPERVISOR_CUSTOM_PROMPT_STORAGE_KEY),
    );
  } catch {
    return '';
  }
}

export function writeSupervisorCustomPrompt(text: string): void {
  try {
    localStorageAdapter.writeString(
      SUPERVISOR_CUSTOM_PROMPT_STORAGE_KEY,
      normalizeSupervisorCustomPrompt(text),
    );
  } catch {
    // Quota / private mode — the in-memory value still applies this session.
  }
}

/**
 * 运行总结的自定义提示词：用户手写的「总结要求」（总结视角、章节侧重、
 * 风格……）。每次生成/重新总结都会注入到结算助手的系统提示。
 * 留空 = 使用默认的「实验项目进度 + 后续规划」总结框架。
 */
export const SUPERVISOR_SUMMARY_PROMPT_STORAGE_KEY = 'netcatty_supervisor_summary_prompt_v1';
export const SUPERVISOR_SUMMARY_PROMPT_MAX = 4000;

export function normalizeSupervisorSummaryPrompt(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > SUPERVISOR_SUMMARY_PROMPT_MAX
    ? trimmed.slice(0, SUPERVISOR_SUMMARY_PROMPT_MAX)
    : trimmed;
}

export function readSupervisorSummaryPrompt(): string {
  try {
    return normalizeSupervisorSummaryPrompt(
      localStorageAdapter.readString(SUPERVISOR_SUMMARY_PROMPT_STORAGE_KEY),
    );
  } catch {
    return '';
  }
}

export function writeSupervisorSummaryPrompt(text: string): void {
  try {
    localStorageAdapter.writeString(
      SUPERVISOR_SUMMARY_PROMPT_STORAGE_KEY,
      normalizeSupervisorSummaryPrompt(text),
    );
  } catch {
    // Quota / private mode — the in-memory value still applies this session.
  }
}

/**
 * 研讨室输入区高度：分隔条可拖拽调整，按像素持久化。0 = 未设置（默认两行）。
 */
export const ADVICE_COMPOSER_MIN_HEIGHT = 44;
export const ADVICE_COMPOSER_MAX_HEIGHT = 520;
export const ADVICE_COMPOSER_HEIGHT_KEY = 'netcatty_advice_composer_height_v1';

export function normalizeAdviceComposerHeight(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round(
    Math.min(ADVICE_COMPOSER_MAX_HEIGHT, Math.max(ADVICE_COMPOSER_MIN_HEIGHT, parsed)),
  );
}

export function readAdviceComposerHeight(): number {
  try {
    return normalizeAdviceComposerHeight(
      localStorageAdapter.readString(ADVICE_COMPOSER_HEIGHT_KEY),
    );
  } catch {
    return 0;
  }
}

export function writeAdviceComposerHeight(height: number): void {
  try {
    localStorageAdapter.writeString(
      ADVICE_COMPOSER_HEIGHT_KEY,
      String(normalizeAdviceComposerHeight(height)),
    );
  } catch {
    // Quota / private mode — the dragged height still applies this session.
  }
}

/** Explicit provider/model for the supervisor brain; null = follow the app default. */
export interface SupervisorBrainModelChoice {
  providerId: string;
  modelId: string;
  /**
   * When the chosen model comes from an external CLI agent's model pool, the
   * agent id routing the brain's one-shot thinking turn through that agent's
   * SDK backend (the same executable/login the task agent uses). Empty for
   * Provider-API backends.
   */
  agentId?: string;
}

export const SUPERVISOR_BRAIN_MODEL_STORAGE_KEY = 'netcatty_supervisor_brain_model_v1';

export function readSupervisorBrainModelChoice(): SupervisorBrainModelChoice | null {
  try {
    const raw = localStorageAdapter.readString(SUPERVISOR_BRAIN_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SupervisorBrainModelChoice> | null;
    const providerId = typeof parsed?.providerId === 'string' ? parsed.providerId.trim() : '';
    const modelId = typeof parsed?.modelId === 'string' ? parsed.modelId.trim() : '';
    const agentId = typeof parsed?.agentId === 'string' ? parsed.agentId.trim() : '';
    return providerId || modelId || agentId ? { providerId, modelId, agentId: agentId || undefined } : null;
  } catch {
    return null;
  }
}

export function writeSupervisorBrainModelChoice(choice: SupervisorBrainModelChoice | null): void {
  try {
    if (!choice) {
      localStorageAdapter.writeString(SUPERVISOR_BRAIN_MODEL_STORAGE_KEY, '');
      return;
    }
    localStorageAdapter.writeString(SUPERVISOR_BRAIN_MODEL_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Non-critical.
  }
}

/**
 * Task-Agent model used while a supervisor run is active.
 *
 * Deliberately independent from the autonomous-mode model selection: the whole
 * point is to run the supervisor brain on a strong model and the executing
 * Agent on a cheaper one without touching the user's normal chat default.
 * `providerId` may be empty for external CLI agents (they authenticate
 * themselves, so only the model id applies).
 */
export interface SupervisorTaskModelChoice {
  providerId: string;
  modelId: string;
}

export const SUPERVISOR_TASK_MODEL_STORAGE_KEY = 'netcatty_supervisor_task_model_v1';

export function readSupervisorTaskModelChoice(): SupervisorTaskModelChoice | null {
  try {
    const raw = localStorageAdapter.readString(SUPERVISOR_TASK_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SupervisorTaskModelChoice> | null;
    const providerId = typeof parsed?.providerId === 'string' ? parsed.providerId.trim() : '';
    const modelId = typeof parsed?.modelId === 'string' ? parsed.modelId.trim() : '';
    return modelId || providerId ? { providerId, modelId } : null;
  } catch {
    return null;
  }
}

export function writeSupervisorTaskModelChoice(choice: SupervisorTaskModelChoice | null): void {
  try {
    if (!choice) {
      localStorageAdapter.writeString(SUPERVISOR_TASK_MODEL_STORAGE_KEY, '');
      return;
    }
    localStorageAdapter.writeString(SUPERVISOR_TASK_MODEL_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Non-critical.
  }
}

/**
 * Persisted supervisor budget inputs — the four "预算与限制" fields
 * (rounds / wall-clock minutes / stall / error limits). Remembering them
 * means the user configures them once and every later start / continue
 * reuses the last values instead of the hardcoded defaults.
 */
export interface SupervisorBudgetPrefs {
  maxRounds: number;
  maxMinutes: number;
  stallLimit: number;
  errorLimit: number;
}

export const SUPERVISOR_BUDGET_PREFS_STORAGE_KEY = 'netcatty_supervisor_budget_prefs_v1';

export const SUPERVISOR_BUDGET_PREFS_DEFAULT: Readonly<SupervisorBudgetPrefs> = {
  maxRounds: 8,
  maxMinutes: 60,
  stallLimit: 3,
  errorLimit: 3,
};

function clampBudgetInt(value: unknown, min: number, max: number, fallback: number): number {
  // null / undefined / empty string mean "not provided" → stored default,
  // not 0 clamped up to the minimum.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Math.round(typeof value === 'number' ? value : Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Normalize a budget draft into the same shape the inputs enforce (min/max attributes). */
export function normalizeSupervisorBudgetPrefs(
  value: Partial<SupervisorBudgetPrefs> | null | undefined,
): SupervisorBudgetPrefs {
  const d = SUPERVISOR_BUDGET_PREFS_DEFAULT;
  return {
    maxRounds: clampBudgetInt(value?.maxRounds, 1, 50, d.maxRounds),
    maxMinutes: clampBudgetInt(value?.maxMinutes, 1, 720, d.maxMinutes),
    stallLimit: clampBudgetInt(value?.stallLimit, 0, 20, d.stallLimit),
    errorLimit: clampBudgetInt(value?.errorLimit, 0, 20, d.errorLimit),
  };
}

export function readSupervisorBudgetPrefs(): SupervisorBudgetPrefs {
  try {
    const raw = localStorageAdapter.readString(SUPERVISOR_BUDGET_PREFS_STORAGE_KEY);
    if (!raw) return { ...SUPERVISOR_BUDGET_PREFS_DEFAULT };
    return normalizeSupervisorBudgetPrefs(JSON.parse(raw) as Partial<SupervisorBudgetPrefs>);
  } catch {
    return { ...SUPERVISOR_BUDGET_PREFS_DEFAULT };
  }
}

export function writeSupervisorBudgetPrefs(prefs: SupervisorBudgetPrefs): void {
  try {
    localStorageAdapter.writeString(
      SUPERVISOR_BUDGET_PREFS_STORAGE_KEY,
      JSON.stringify(normalizeSupervisorBudgetPrefs(prefs)),
    );
  } catch {
    // Quota / private mode — preference is non-critical.
  }
}

/**
 * One entry of the shared supervisor/task model pool. Every entry carries the
 * backend that can actually execute it, so picking a model from the pool is
 * enough for the supervisor brain (and the task dispatch) to run — no separate
 * provider picker. `vendor` is the display label shown next to the model
 * ("model · vendor", like the system model picker).
 */
export type SupervisorModelPoolEntry = {
  modelId: string;
  /** Human-readable model display name (preset name or model id). */
  label: string;
  /** Vendor / backend display label (agent name or provider name). */
  vendor: string;
  /**
   * `auto/*` and `group/*` ids are routing groups: the local gateway picks the
   * real upstream (which may be PCL, 678api, …) per request. Their catalog
   * display name is NOT a fixed supplier, so the UI must flag them explicitly.
   */
  routing?: boolean;
  backend: (
    | { kind: 'provider'; providerId: string }
    | { kind: 'agent'; agentId: string }
  );
};
