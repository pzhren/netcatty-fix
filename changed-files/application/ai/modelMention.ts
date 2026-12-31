/**
 * Favorite model mentions for the Supervisor console (2026-12-24).
 *
 * Favorites reuse ComposerModelPicker's pinned list (no new storage). Typing
 * "@GPT 帮我检查下代码bug，交给 @DeepSeek 具体执行修改" in the supervisor
 * composer splits the instruction into ordered model stages, each dispatched
 * as its own supervision run with that model as the task model.
 *
 * DISPLAY NAME (2026-12-24 user report: "收藏与显示的模型名称不一致")
 * ---------------------------------------------------------------
 * A favorited model must be named exactly like the model picker names it.
 * The picker's name comes from the provider catalog (`/models` response
 * `name`), e.g. `group/openaiclaude` is displayed as "国外-免费" and
 * `group/free` as "free-最强-国内". Guessing a short token from the model id
 * produced "@Claude" / "@free" — names the user never saw in the picker, and
 * two different models could collapse onto the same token.
 *
 * So the display name is resolved in this order:
 *   1. the provider catalog name (authoritative — same source as the picker);
 *   2. the pool entry's label (external CLI presets);
 *   3. a short token guessed from the model id (last resort).
 */
import type { ComposerModelPrefEntry } from '../../infrastructure/ai/composerPicker';
import type { SupervisorModelPoolEntry } from '../state/supervisorLayoutPrefs';
import type { SupervisorTaskModel } from '../../infrastructure/ai/supervisorTypes';
import {
  MODEL_MENTION_BOUNDARY_BEFORE,
  TOKEN_MENTION_BOUNDARY_AFTER,
} from './taskRouter';

export interface FavoriteModelEntry {
  /** Inline token shown after @ (e.g. "GPT", "DeepSeek", "国外-免费"). */
  token: string;
  modelId: string;
  /** Provider id when the model is served by a built-in provider. */
  providerId?: string;
  /** External CLI agent id when the model comes from an agent's preset. */
  agentId?: string;
  /** Display name — identical to what the model picker shows. */
  label: string;
  vendor: string;
}

export interface SupervisorModelStage {
  /** Task text with the @model token removed. */
  goal: string;
  /** Model override for this stage; null = follow the configured model. */
  taskModel: SupervisorTaskModel | null;
}

const KNOWN_MODEL_LABELS: Array<[RegExp, string]> = [
  [/\bgpt\b|gpt[_-]?[0-9]/i, 'GPT'],
  [/deepseek/i, 'DeepSeek'],
  [/claude/i, 'Claude'],
  [/kimi|moonshot/i, 'Kimi'],
  [/qwen|通义/i, 'Qwen'],
  [/gemini/i, 'Gemini'],
  [/glm|chatglm/i, 'GLM'],
  [/doubao/i, 'Doubao'],
  [/llama/i, 'Llama'],
  [/mistral/i, 'Mistral'],
  [/o[134](?:[_-]|$)/i, 'GPT'],
];

/**
 * Last-resort short, word-free @token for a model id (parallels
 * getAgentMentionLabel). Only used when no catalog/pool name is known — the
 * picker name always wins, so the mention reads like the picker row.
 */
export function getModelMentionLabel(modelId: string): string {
  const id = (modelId ?? '').trim();
  if (!id) return 'Model';
  for (const [re, label] of KNOWN_MODEL_LABELS) {
    if (re.test(id)) return label;
  }
  const tail = id.split(/[/\s:]/).filter(Boolean).pop() || id;
  return (tail.split(/[_-]/).filter(Boolean)[0] || tail).slice(0, 24);
}

/**
 * Turn a display name into an @token that is safe to type inline.
 *
 * Catalog names are free-form ("国外-免费", "Qwen 3 Max", "GPT-5"). A mention
 * token cannot contain whitespace or "@" — it would break both the highlight
 * and the stage splitter — so those characters are removed. Everything else is
 * kept verbatim, so the token stays as close to the picker's name as possible.
 */
export function toModelMentionToken(displayName: string): string {
  const trimmed = (displayName ?? '').trim();
  if (!trimmed) return '';
  // Drop only what would terminate or split a mention token.
  const cleaned = trimmed.replace(/[\s@，。；！？、]/g, '').trim();
  return (cleaned || trimmed).slice(0, 32);
}

/**
 * Display name for a model, using the same priority as the model picker.
 *
 * 1. provider catalog name (`国外-免费`) — what the picker row shows;
 * 2. pool label (external CLI presets);
 * 3. the raw model id.
 */
export function resolveModelDisplayName(params: {
  modelId: string;
  providerId?: string;
  catalogNames?: ReadonlyMap<string, string>;
  fallbackLabel?: string;
}): string {
  const modelId = (params.modelId ?? '').trim();
  const catalogName = params.providerId
    ? params.catalogNames?.get(`${params.providerId}::${modelId}`)?.trim()
    : undefined;
  if (catalogName) return catalogName;
  const fallback = params.fallbackLabel?.trim();
  if (fallback) return fallback;
  return modelId;
}

/**
 * Remove the gateway "· routing group" suffix from a catalog display name.
 *
 * Provider `/models` names such as "国外-免费 · routing group" are useful in
 * the model picker, but the @mention menu should show only the model name
 * ("国外-免费") and insert an equally short `@国外-免费` token (2026-12-25
 * user report: "把 ·routinggroup 这些都可以删掉，只显示模型名称").
 */
export function stripRoutingGroupSuffix(name: string): string {
  return (name ?? '').trim()
    .replace(/\s*(?:[·•\-–—]\s*)?routing\s*group\s*$/i, '')
    .trim();
}

/**
 * Secondary line for a favorite-model menu row.
 *
 * 2026-12-24: the row shows the picker-identical display name; the raw model
 * id stays visible underneath so the user can still match the entry against
 * the provider list. The vendor (provider / agent name) is appended when the
 * display name does not already carry it.
 */
export function favoriteModelSublabel(entry: FavoriteModelEntry): string {
  const name = entry.label?.trim() || entry.modelId;
  const vendor = entry.vendor?.trim();
  if (!vendor || vendor === name) return name;
  return `${name} · ${vendor}`;
}

/**
 * Map composer pinned entries to favorite models with backend info.
 *
 * `catalogNames` carries the provider catalog display names keyed by
 * `providerId::modelId` — the very same names the model picker shows. Pool
 * entries win for backend/vendor; pinned entries not in the current pool still
 * resolve as bare model overrides.
 */
export function resolveFavoriteModels(params: {
  pinned: readonly ComposerModelPrefEntry[];
  modelPool?: readonly SupervisorModelPoolEntry[];
  /** Provider catalog names keyed by `${providerId}::${modelId}`. */
  catalogNames?: ReadonlyMap<string, string>;
  /** Provider display names keyed by providerId (for the vendor line). */
  providerNames?: ReadonlyMap<string, string>;
}): FavoriteModelEntry[] {
  const pool = params.modelPool ?? [];
  const catalogNames = params.catalogNames;
  const providerNames = params.providerNames;
  const seen = new Set<string>();
  const result: FavoriteModelEntry[] = [];
  for (const entry of params.pinned ?? []) {
    const modelId = (entry?.modelId ?? '').trim();
    if (!modelId) continue;
    const match = pool.find((item) => item.modelId === modelId
      && (!entry.providerId || (item.backend.kind === 'provider' && item.backend.providerId === entry.providerId)));
    const providerId = match?.backend.kind === 'provider'
      ? match.backend.providerId
      : entry.providerId;
    const agentId = match?.backend.kind === 'agent' ? match.backend.agentId : undefined;
    const key = `${providerId ?? ''}::${agentId ?? ''}::${modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Display name priority: provider catalog (what the picker shows) →
    // pool label (external CLI presets) → the raw model id.
    //
    // The pool label is only a trustworthy display name for an external CLI
    // preset (it IS the name that agent's picker shows). For a provider model
    // the pool label is the raw model id, and the picker instead shows the
    // provider catalog name — so the catalog wins, and the pool label is only
    // a fallback when no catalog name is known yet.
    const poolLabel = agentId ? match?.label?.trim() : undefined;
    const catalogName = providerId
      ? catalogNames?.get(`${providerId}::${modelId}`)?.trim()
      : undefined;
    const rawName = catalogName || poolLabel || '';
    const shortName = stripRoutingGroupSuffix(rawName);
    const displayName = shortName || rawName;
    const label = displayName || modelId;
    const token = toModelMentionToken(displayName) || getModelMentionLabel(modelId);
    const vendor = match?.vendor
      || (providerId ? providerNames?.get(providerId)?.trim() : undefined)
      || agentId
      || providerId
      || '';
    result.push({
      token,
      modelId,
      ...(providerId ? { providerId } : {}),
      ...(agentId ? { agentId } : {}),
      label,
      vendor,
    });
  }
  // Ensure unique short tokens so "@GPT" can never be ambiguous.
  const tokenCounts = new Map<string, number>();
  for (const item of result) tokenCounts.set(item.token, (tokenCounts.get(item.token) ?? 0) + 1);
  let suffix = 2;
  for (const item of result) {
    if ((tokenCounts.get(item.token) ?? 0) > 1) {
      item.token = `${item.token}${suffix++}`;
    }
  }
  return result;
}

/**
 * Favorites that the current task Agent can actually serve.
 *
 * A model only exists on the backend that serves it: an external-CLI model has
 * to run on that CLI, a provider model has to run on Catty. Stages never switch
 * the executor — they share one session, so the next stage can read the
 * previous stage's findings ("@GPT 检查 → 交给 @DeepSeek 修改"). Offering a model
 * the current agent cannot reach would only produce a silently wrong run.
 */
export function servableFavoriteModels(
  favorites: readonly FavoriteModelEntry[],
  currentAgentId: string,
): FavoriteModelEntry[] {
  const agentId = (currentAgentId || '').trim() || 'catty';
  return favorites.filter((fav) => (fav.agentId || 'catty') === agentId);
}

/**
 * Build a run-scoped task model override from a favorite model entry.
 *
 * External CLIs authenticate themselves, so only a bare model id applies to
 * them; a provider model needs its providerId or the request cannot be routed.
 * Both are decided by the entry's own backend — the run's agent already matches
 * it, because `servableFavoriteModels` filtered out the ones it cannot serve.
 */
export function favoriteModelToTaskModel(entry: FavoriteModelEntry): SupervisorTaskModel {
  if (entry.agentId) return { modelId: entry.modelId };
  return entry.providerId
    ? { providerId: entry.providerId, modelId: entry.modelId }
    : { modelId: entry.modelId };
}

/**
 * Split a supervisor instruction by @<favorite model> tokens into ordered
 * stages. Text before the first @model becomes a stage with `taskModel: null`
 * (follows the configured default model) except when the instruction starts
 * with an @model token (then no leading default stage is emitted).
 *
 * Boundaries come from taskRouter so a token is split here exactly when it is
 * highlighted in the composer — never one without the other.
 */
export function parseSupervisorModelSegments(
  text: string,
  favorites: readonly FavoriteModelEntry[],
): SupervisorModelStage[] {
  const value = text ?? '';
  if (!favorites.length) return [{ goal: value.trim(), taskModel: null }];
  const tokens = new Map<string, FavoriteModelEntry>();
  for (const fav of favorites) tokens.set(`@${fav.token}`, fav);

  // Locate every @<token> occurrence with word-ish boundaries.
  const hits: Array<{ start: number; end: number; entry: FavoriteModelEntry }> = [];
  for (const [needle, entry] of tokens) {
    let from = 0;
    let idx: number;
    while ((idx = value.indexOf(needle, from)) !== -1) {
      const before = idx > 0 ? value[idx - 1] : '';
      const after = value[idx + needle.length] ?? '';
      const okBefore = !before || MODEL_MENTION_BOUNDARY_BEFORE.test(before);
      const okAfter = !after || TOKEN_MENTION_BOUNDARY_AFTER.test(after);
      if (okBefore && okAfter) {
        hits.push({ start: idx, end: idx + needle.length, entry });
      }
      from = idx + needle.length;
    }
  }
  if (!hits.length) return [{ goal: value.trim(), taskModel: null }];
  hits.sort((a, b) => a.start - b.start);
  const accepted = hits.filter((hit, idx) => idx === 0 || hit.start >= hits[idx - 1].end);

  const stages: SupervisorModelStage[] = [];
  let current: SupervisorModelStage | null = null;
  let cursor = 0;
  for (const hit of accepted) {
    const between = value.slice(cursor, hit.start).trim();
    if (between) {
      if (current) {
        current.goal = current.goal ? `${current.goal} ${between}` : between;
      } else {
        // Text before the first @model runs on the configured default model.
        stages.push({ goal: between, taskModel: null });
      }
    }
    current = { goal: '', taskModel: favoriteModelToTaskModel(hit.entry) };
    stages.push(current);
    cursor = hit.end;
  }
  const tail = value.slice(cursor).trim();
  if (tail) {
    if (current) {
      current.goal = current.goal ? `${current.goal} ${tail}` : tail;
    } else {
      stages.push({ goal: tail, taskModel: null });
    }
  }
  // Only a stage followed by another one can end in a hand-off connector
  // ("…，交给@DeepSeek" / leading "交给@GPT"); the last stage keeps its text
  // verbatim so real trailing words are never eaten. A stage left empty by
  // stripping was pure connector and is dropped — it must not be dispatched as
  // a meaningless instruction. That includes a leading "交给" before the first
  // @model, which is a hand-off TO that model, not a task for the default one.
  return stages
    .map((stage, index) => ({
      ...stage,
      goal: index < stages.length - 1 ? stripStageConnectors(stage.goal) : stage.goal.trim(),
    }))
    .filter((stage) => stage.goal);
}

/**
 * Trim a trailing hand-off connector (and any dangling punctuation) so the next
 * stage reads cleanly.
 *
 * Multi-char connectors are safe to cut on their own. Single-char ones (再 / 并)
 * must be preceded by punctuation or a space, otherwise they are the tail of a
 * real word — "合并" and "不再" would be truncated to "合" / "不".
 */
function stripStageConnectors(text: string): string {
  return text
    .trim()
    .replace(/(?:[，,、]\s*|\s+)(?:然后|接着|交给|转交|交由|随后|之后|再|并)\s*$/u, '')
    .replace(/(?:然后|接着|交给|转交|交由|随后|之后)\s*$/u, '')
    .replace(/[，,、；;：:]\s*$/u, '')
    .trim();
}
