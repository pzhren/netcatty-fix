/**
 * agentEffortPrefs — independent reasoning-effort storage for external CLI agents.
 *
 * 2026-12-26: effort used to be encoded into the model id as `<id>/<effort>`
 * (Codex driver format), which conflated two orthogonal settings — choosing a
 * model implicitly changed effort, the raw id leaked into pickers, and
 * "apply host model to all" copied effort across agents with incompatible
 * effort enums. This module stores effort per agent in the existing
 * `STORAGE_KEY_AI_AGENT_THINKING_MAP` key (already synced across windows) so
 * model and effort are configured by two separate dropdowns.
 *
 * Reads degrade gracefully from legacy `<id>/<effort>` model ids so existing
 * installs keep their current effort until the user changes it.
 */
import { localStorageAdapter, LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../persistence/localStorageAdapter';
import { STORAGE_KEY_AI_AGENT_THINKING_MAP } from '../config/storageKeys';

export const AGENT_EFFORT_CHANGED_EVENT = 'netcatty:agent-effort-changed';

/** Reasoning-effort values Codex-style model ids can carry as a `/effort` suffix. */
export const MODEL_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

const EMPTY: Readonly<Record<string, string>> = Object.freeze({});

/**
 * Split `<modelId>/<effort>` into its model id and reasoning effort.
 *
 * Only a trailing segment that is a known effort level is treated as the
 * suffix, because model ids themselves contain slashes (`group/openaiclaude`).
 */
export function splitModelEffort(id: string): { modelId: string; effort: string } {
  const raw = (id ?? '').trim();
  if (!raw) return { modelId: '', effort: '' };
  const segments = raw.split('/');
  if (segments.length <= 1) return { modelId: raw, effort: '' };
  const tail = segments[segments.length - 1].trim().toLowerCase();
  if ((MODEL_EFFORT_VALUES as readonly string[]).includes(tail)) {
    return { modelId: segments.slice(0, -1).join('/').trim(), effort: tail };
  }
  return { modelId: raw, effort: '' };
}

export function isKnownEffort(value: string): boolean {
  return (MODEL_EFFORT_VALUES as readonly string[]).includes((value ?? '').trim().toLowerCase());
}

export function readAgentEffortMap(): Readonly<Record<string, string>> {
  try {
    const raw = localStorageAdapter.read<Record<string, unknown>>(STORAGE_KEY_AI_AGENT_THINKING_MAP);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY;
    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(raw)) {
      if (id && typeof value === 'string' && value.trim()) out[id] = value.trim();
    }
    return out;
  } catch {
    return EMPTY;
  }
}

export function readAgentEffort(agentId: string): string {
  return readAgentEffortMap()[agentId] || '';
}

export function writeAgentEffort(agentId: string, effort: string): void {
  if (!agentId) return;
  const next = { ...readAgentEffortMap() };
  const normalized = effort.trim();
  if (normalized) next[agentId] = normalized;
  else delete next[agentId];
  localStorageAdapter.write(STORAGE_KEY_AI_AGENT_THINKING_MAP, next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AGENT_EFFORT_CHANGED_EVENT, { detail: { agentId } }));
  }
}

const listeners = new Set<() => void>();

function emitChange(): void {
  listeners.forEach((listener) => {
    try { listener(); } catch { /* one bad subscriber must not break the rest */ }
  });
}

export function subscribeAgentEfforts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

if (typeof window !== 'undefined') {
  window.addEventListener(AGENT_EFFORT_CHANGED_EVENT, emitChange);
  window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, (event: Event) => {
    const key = (event as CustomEvent<{ key?: string }>).detail?.key;
    if (key === STORAGE_KEY_AI_AGENT_THINKING_MAP) emitChange();
  });
}

export interface AgentEffortPreset {
  id: string;
  thinkingLevels?: readonly string[];
  defaultThinkingLevel?: string;
}

/**
 * Resolve the effort levels offered for a given agent + selected base model.
 *
 * A gateway catalog (magpie) has no `thinkingLevels`, so we fall back to a
 * standard set; if the selected model is a built-in preset with explicit
 * thinkingLevels, only those levels are offered.
 */
export function effortLevelsForModel(
  presets: ReadonlyArray<AgentEffortPreset>,
  modelId: string,
): string[] {
  const base = splitModelEffort(modelId).modelId;
  const preset = presets.find((item) => item.id === base);
  if (preset?.thinkingLevels?.length) return [...preset.thinkingLevels];
  return ['low', 'medium', 'high', 'xhigh'];
}

/**
 * Compose the `<modelId>/<effort>` selection the Codex/CLI drivers expect
 * from a pure model id plus an independently stored effort.
 *
 * Legacy fallback: if no independent effort is stored for this agent, reuse
 * any `/effort` suffix left in the stored model id. Never forces a default
 * effort on a model that has no explicit effort preference, so "CLI default"
 * remains meaningful.
 */
export function composeAgentModelSelection(params: {
  modelId?: string | null;
  effort?: string | null;
  presets?: ReadonlyArray<AgentEffortPreset>;
}): string {
  const raw = (params.modelId ?? '').trim();
  if (!raw) return '';
  const split = splitModelEffort(raw);
  let effort = (params.effort ?? '').trim() || split.effort;
  if (!effort && params.presets) {
    const preset = params.presets.find((item) => item.id === split.modelId);
    if (preset?.defaultThinkingLevel && isKnownEffort(preset.defaultThinkingLevel)) {
      effort = preset.defaultThinkingLevel;
    }
  }
  return effort && isKnownEffort(effort) ? `${split.modelId}/${effort}` : split.modelId;
}
