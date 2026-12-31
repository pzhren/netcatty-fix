import { useEffect, useState } from 'react';
import type { ProviderConfig } from '../../infrastructure/ai/types';
import { buildNextStepSuggestions } from './nextStepSuggestions';
import { requestNextStepSuggestions, resolveNextStepCandidates } from './nextStepLlm';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import {
  STORAGE_KEY_AI_PROVIDERS,
  STORAGE_KEY_AI_AGENT_PROVIDER_MAP,
} from '../../infrastructure/config/storageKeys';
import { readAgentModelMap } from '../../infrastructure/ai/globalAgentModels';

/** In-memory cache across re-renders and session switches (keyed by message id + model). */
const llmSuggestionsCache = new Map<string, string[]>();
const MAX_CACHE_ENTRIES = 120;
const PER_CANDIDATE_TIMEOUT_MS = 25_000;
const TOTAL_BUDGET_MS = 52_000;

function readCache(key: string): string[] | undefined {
  const hit = llmSuggestionsCache.get(key);
  if (hit) {
    llmSuggestionsCache.delete(key);
    llmSuggestionsCache.set(key, hit); // LRU refresh
  }
  return hit;
}

function writeCache(key: string, value: string[]) {
  llmSuggestionsCache.set(key, value);
  while (llmSuggestionsCache.size > MAX_CACHE_ENTRIES) {
    const oldest = llmSuggestionsCache.keys().next().value;
    if (oldest === undefined) break;
    llmSuggestionsCache.delete(oldest);
  }
}

export interface NextStepSuggestionsResult {
  suggestions: string[];
  loading: boolean;
}

/**
 * LLM-backed next-step suggestions grounded in current project progress.
 * - tries ordered candidates (Catty-bound provider/model first, then active provider)
 * - syncs main-process provider allowlist before requesting (inside requestNextStepSuggestions)
 * - caches successful LLM output; falls back to tightened local extraction only if all fail
 */
export function useNextStepSuggestions(input: {
  enabled: boolean;
  anchorMessageId: string;
  userText: string;
  replyText: string;
  provider?: ProviderConfig | null;
  modelId?: string;
}): NextStepSuggestionsResult {
  const { enabled, anchorMessageId, userText, replyText, provider, modelId } = input;
  const allProviders = localStorageAdapter.read<ProviderConfig[]>(STORAGE_KEY_AI_PROVIDERS) ?? [];
  const agentProviderMap = localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_PROVIDER_MAP) ?? {};
  const agentModelMap = readAgentModelMap();

  const candidates = resolveNextStepCandidates({
    providers: allProviders,
    agentProviderMap,
    agentModelMap,
    activeProvider: provider ?? undefined,
    activeModelId: modelId ?? '',
    maxCandidates: 3,
  });
  const leadCandidate = candidates[0];
  const modelKey = leadCandidate
    ? `${leadCandidate.provider.id}:${leadCandidate.modelId}`
    : `${provider?.id ?? 'none'}:${modelId ?? ''}`;
  const cacheKey = anchorMessageId ? `${anchorMessageId}|${modelKey}` : '';
  const canRequest = Boolean(enabled && replyText.trim() && leadCandidate);

  const [state, setState] = useState<NextStepSuggestionsResult>(() => {
    const cached = cacheKey ? readCache(cacheKey) : undefined;
    if (cached) return { suggestions: cached, loading: false };
    return { suggestions: [], loading: Boolean(canRequest) };
  });

  useEffect(() => {
    const fallback = () => buildNextStepSuggestions({ replyText, userText });
    if (!enabled || !anchorMessageId || !replyText.trim()) {
      setState({ suggestions: [], loading: false });
      return;
    }

    const liveKey = `${anchorMessageId}|${modelKey}`;
    const cached = readCache(liveKey);
    if (cached) {
      setState({ suggestions: cached, loading: false });
      return;
    }

    const freshProviders = localStorageAdapter.read<ProviderConfig[]>(STORAGE_KEY_AI_PROVIDERS) ?? allProviders;
    const liveCandidates = resolveNextStepCandidates({
      providers: freshProviders,
      agentProviderMap,
      agentModelMap: readAgentModelMap(),
      activeProvider: provider ?? undefined,
      activeModelId: modelId ?? '',
      maxCandidates: 3,
    });

    if (liveCandidates.length === 0) {
      setState({ suggestions: fallback(), loading: false });
      return;
    }

    let cancelled = false;
    const masterController = new AbortController();
    const masterTimer = window.setTimeout(() => masterController.abort(), TOTAL_BUDGET_MS);
    setState({ suggestions: [], loading: true });

    (async () => {
      const errors: string[] = [];
      for (const candidate of liveCandidates) {
        if (cancelled || masterController.signal.aborted) break;
        const ctrl = new AbortController();
        const onMasterAbort = () => ctrl.abort();
        masterController.signal.addEventListener('abort', onMasterAbort, { once: true });
        const timer = window.setTimeout(() => ctrl.abort(), PER_CANDIDATE_TIMEOUT_MS);
        try {
          const items = await requestNextStepSuggestions({
            provider: candidate.provider,
            modelId: candidate.modelId,
            userText,
            replyText,
            signal: ctrl.signal,
            allProviders: freshProviders,
          });
          if (items.length > 0) {
            if (!cancelled) {
              writeCache(liveKey, items);
              setState({ suggestions: items, loading: false });
            }
            return;
          }
          errors.push(`${candidate.provider.name || candidate.provider.id}: empty output`);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          errors.push(`${candidate.provider.name || candidate.provider.id}: ${reason.slice(0, 160)}`);
        } finally {
          window.clearTimeout(timer);
          masterController.signal.removeEventListener('abort', onMasterAbort);
        }
      }
      if (cancelled) return;
      // Surface real failure reasons (do not silently swallow them like before).
      console.warn('[NextStepSuggestions] LLM candidates failed, using local fallback:', errors.join(' | '));
      setState({ suggestions: fallback(), loading: false });
    })().finally(() => {
      window.clearTimeout(masterTimer);
    });

    return () => {
      cancelled = true;
      window.clearTimeout(masterTimer);
      masterController.abort();
    };
    // modelKey captures the resolved lead candidate so changing Catty's model refreshes suggestions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, anchorMessageId, userText, replyText, provider, modelId, modelKey]);

  // Reset stale suggestions immediately when anchor changes before effect runs.
  const [lastKey, setLastKey] = useState(cacheKey);
  if (lastKey !== cacheKey) {
    setLastKey(cacheKey);
    const cached = cacheKey ? readCache(cacheKey) : undefined;
    if (cached) return { suggestions: cached, loading: false };
    if (enabled && replyText.trim() && leadCandidate) return { suggestions: [], loading: true };
    return { suggestions: buildNextStepSuggestions({ replyText, userText }), loading: false };
  }

  return state;
}
