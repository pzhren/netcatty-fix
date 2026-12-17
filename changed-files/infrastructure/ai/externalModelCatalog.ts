/**
 * Renderer-side bridge for the model catalogs that local gateways (magpie)
 * inject into Codex / Claude configs. The main process reads them read-only;
 * this module publishes them into infrastructure/ai/types.ts so every
 * getAgentModelPresets() consumer sees the same list.
 */
import { useSyncExternalStore } from 'react';
import {
  getDynamicAgentModelVersion,
  setDynamicAgentModels,
  subscribeDynamicAgentModels,
  type DynamicAgentModel,
} from './types';

interface ExternalModelCatalogResponse {
  ok?: boolean;
  catalogs?: {
    codex?: DynamicAgentModel[];
    claude?: DynamicAgentModel[];
  };
}

const REFRESH_MIN_INTERVAL_MS = 10_000;
let lastRefreshAt = 0;
let inFlight = false;
let bootstrapped = false;

function getBridge(): { aiExternalModelCatalog?: () => Promise<ExternalModelCatalogResponse> } | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & {
    netcatty?: { aiExternalModelCatalog?: () => Promise<ExternalModelCatalogResponse> };
  }).netcatty;
}

/**
 * Re-read the catalogs. Cheap (two local files) and throttled; failures are
 * silently ignored so the built-in presets always remain usable.
 */
export function refreshExternalModelCatalog(force = false): void {
  const bridge = getBridge();
  if (!bridge?.aiExternalModelCatalog) return;
  const now = Date.now();
  if (!force && (inFlight || now - lastRefreshAt < REFRESH_MIN_INTERVAL_MS)) return;
  lastRefreshAt = now;
  inFlight = true;
  Promise.resolve()
    .then(() => bridge.aiExternalModelCatalog!())
    .then((response) => {
      if (!response?.ok || !response.catalogs) return;
      setDynamicAgentModels({
        codex: Array.isArray(response.catalogs.codex) ? response.catalogs.codex : [],
        claude: Array.isArray(response.catalogs.claude) ? response.catalogs.claude : [],
      });
    })
    .catch(() => { /* keep built-in presets */ })
    .finally(() => { inFlight = false; });
}

/** Call once from the app entry. */
export function bootstrapExternalModelCatalog(): void {
  if (bootstrapped) return;
  bootstrapped = true;
  refreshExternalModelCatalog(true);
}

/** Re-render a picker when the catalog arrives or refreshes. */
export function useDynamicAgentModelsVersion(): number {
  return useSyncExternalStore(
    subscribeDynamicAgentModels,
    getDynamicAgentModelVersion,
    () => 0,
  );
}
