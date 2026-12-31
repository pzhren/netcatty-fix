/**
 * globalAgentModels — one per-agent model default for EVERY work mode.
 *
 * Before this module the app kept two disconnected stores:
 *   • `agentModelMap` (STORAGE_KEY_AI_AGENT_MODEL_MAP) — read by the normal /
 *     smart / supervisor / autonomous send paths (AIChatSidePanel, supervisorBrain,
 *     aiMonitorCoordinatorRuntime) and by the composer model picker.
 *   • `hostCollab.executorModels` — read ONLY by the collab console's runTurn.
 * Editing one never reached the other, so "set a model for an agent" silently
 * applied to just a subset of modes.
 *
 * Contract: `agentModelMap` is the source of truth. Every write goes through
 * this module (or through useAIState.setAgentModel, which mirrors here), so the
 * collab store is always kept as a live mirror. All UI surfaces read the merged
 * map and subscribe to the events below, which makes edits from any location
 * (welcome composer chip, AI side panel picker, agent dropdown, squad popover,
 * collab console, this new config panel) immediately visible everywhere.
 *
 * Writes go straight to localStorageAdapter (not React context) because
 * useAIState already listens for LOCAL_STORAGE_ADAPTER_CHANGED_EVENT and
 * re-reads the map — a pure function is enough to update every consumer.
 */
import { localStorageAdapter, LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../persistence/localStorageAdapter';
import { STORAGE_KEY_AI_AGENT_MODEL_MAP } from '../config/storageKeys';
import { splitModelEffort } from './agentEffortPrefs';
import {
  readHostCollabConfig,
  writeHostCollabConfig,
  HOST_COLLAB_CONFIG_CHANGED_EVENT,
} from './hostCollab';

/** Fired after any global per-agent model write (detail: { agentIds }). */
export const GLOBAL_AGENT_MODELS_EVENT = 'netcatty:global-agent-models-changed';

/** Same literal as AgentModelOverrides' event; kept here to avoid a UI → infra import cycle. */
export const AGENT_MODEL_OVERRIDES_EVENT = 'netcatty:agent-model-overrides-changed';

function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

/** Read the raw per-agent model map from the key owned by useAIState. */
export function readAgentModelMap(): Record<string, string> {
  try {
    const raw = localStorageAdapter.read<Record<string, unknown>>(STORAGE_KEY_AI_AGENT_MODEL_MAP);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw)
        .filter(([id, value]) => !!id && isValidModelId(value))
        .map(([id, value]) => [id, String(value)]),
    );
  } catch {
    return {};
  }
}

/**
 * Merge both stores into the effective per-agent model map.
 * `agentModelMap` wins; `executorModels` only fills agents the map never set
 * (backwards compatibility with configs written by older collab consoles).
 */
export function mergeGlobalAgentModels(
  agentModelMap: Record<string, string> | undefined,
  executorModels: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, model] of Object.entries(executorModels ?? {})) {
    if (id && isValidModelId(model)) out[id] = model;
  }
  for (const [id, model] of Object.entries(agentModelMap ?? {})) {
    if (id && isValidModelId(model)) out[id] = model;
  }
  return out;
}

/** Effective global model for every agent, merging the two persisted stores. */
export function readGlobalAgentModels(): Record<string, string> {
  return mergeGlobalAgentModels(readAgentModelMap(), readHostCollabConfig().executorModels);
}

function notify(agentIds: string[]): void {
  try {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent(GLOBAL_AGENT_MODELS_EVENT, { detail: { agentIds } }));
    // Existing AgentModelOverrides / WorkbenchSquadBar mounts listen on this one.
    window.dispatchEvent(new CustomEvent(AGENT_MODEL_OVERRIDES_EVENT, { detail: { agentIds } }));
  } catch {
    /* non-DOM environment (unit tests) — ignore */
  }
}

/** Apply a patch to the collab executorModels mirror, preserving all other config fields. */
function applyExecutorModelsPatch(patch: Record<string, string>): void {
  try {
    const config = readHostCollabConfig();
    const overrides: Record<string, string> = { ...(config.executorModels ?? {}) };
    let changed = false;
    for (const [id, value] of Object.entries(patch)) {
      if (!id) continue;
      if (isValidModelId(value)) {
        if (overrides[id] !== value) { overrides[id] = value; changed = true; }
      } else if (id in overrides) {
        delete overrides[id];
        changed = true;
      }
    }
    if (!changed) return;
    writeHostCollabConfig({
      ...config,
      executorModels: Object.keys(overrides).length > 0 ? overrides : undefined,
    });
  } catch {
    /* ignore */
  }
}

/**
 * Mirror a `setAgentModel` write into the collab store. Called from
 * useAIState.setAgentModel so composer / side-panel picker edits reach collab
 * mode too. Does NOT write agentModelMap (the caller already did).
 */
export function mirrorAgentModelToHostCollab(agentId: string, modelId: string): void {
  if (!agentId) return;
  applyExecutorModelsPatch({ [agentId]: modelId });
  notify([agentId]);
}

function writeAgentModelMapPatch(patch: Record<string, string>): void {
  try {
    const raw = localStorageAdapter.read<Record<string, unknown>>(STORAGE_KEY_AI_AGENT_MODEL_MAP);
    const next: Record<string, string> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [id, value] of Object.entries(raw)) {
        if (typeof value === 'string') next[id] = value;
      }
    }
    for (const [id, value] of Object.entries(patch)) {
      if (!id) continue;
      next[id] = value; // '' explicitly means "use the default model"
    }
    localStorageAdapter.write(STORAGE_KEY_AI_AGENT_MODEL_MAP, next);
  } catch {
    /* ignore */
  }
}

/** Write one agent's model to BOTH stores and notify every mounted UI.
 *  Effort is stored separately (agentEffortPrefs), so strip any legacy
 *  `<id>/<effort>` suffix before persisting. */
export function writeGlobalAgentModel(agentId: string, modelId: string): void {
  if (!agentId) return;
  const pureModelId = splitModelEffort(modelId).modelId;
  writeAgentModelMapPatch({ [agentId]: pureModelId });
  applyExecutorModelsPatch({ [agentId]: pureModelId });
  notify([agentId]);
}

/** Batch write (the config panel's Save button). Untouched agents stay intact. */
export function writeGlobalAgentModels(models: Record<string, string>): void {
  const entries = Object.entries(models)
    .filter(([id]) => !!id)
    .map(([id, modelId]) => [id, splitModelEffort(modelId).modelId] as [string, string]);
  if (entries.length === 0) return;
  const patch = Object.fromEntries(entries);
  writeAgentModelMapPatch(patch);
  applyExecutorModelsPatch(patch);
  notify(entries.map(([id]) => id));
}

/**
 * Subscribe to every writer of the global model config. Listeners are only
 * expected to READ (never write), so there is no feedback loop: the adapter
 * event is filtered to the agent-model key, and hostCollab writes use the
 * native Storage API plus their own event.
 */
export function subscribeGlobalAgentModels(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const onAdapter = (event: Event) => {
    const key = (event as CustomEvent<{ key?: string }>).detail?.key;
    if (!key || key === STORAGE_KEY_AI_AGENT_MODEL_MAP) listener();
  };
  const events: Array<[string, EventListener]> = [
    [GLOBAL_AGENT_MODELS_EVENT, listener as EventListener],
    [AGENT_MODEL_OVERRIDES_EVENT, listener as EventListener],
    [HOST_COLLAB_CONFIG_CHANGED_EVENT, listener as EventListener],
    [LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, onAdapter as EventListener],
    ['storage', listener as EventListener],
  ];
  for (const [name, handler] of events) window.addEventListener(name, handler);
  return () => {
    for (const [name, handler] of events) window.removeEventListener(name, handler);
  };
}
