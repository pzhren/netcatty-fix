/**
 * Provider catalog display names, keyed for the @model mention list
 * (2026-12-24).
 *
 * The model picker shows a provider's models by the names its `/models`
 * endpoint returned (`国外-免费`, `free-最强-国内`, …). The @收藏模型 list must
 * show the SAME names, otherwise a user sees "@Claude" in the mention menu and
 * "国外-免费" in the picker for one and the same model.
 *
 * The picker only fetches a catalog while it is open, so this hook fetches the
 * catalogs itself (same cached path, so the picker's own fetch is a cache
 * hit) and exposes a flat `providerId::modelId → display name` map. It
 * re-publishes whenever the catalog changes
 * (`getProviderModelCatalogVersion`), so a discovery that lands after mount
 * still updates the mention names.
 *
 * NOTE: `collectNames` returns a stable EMPTY map when there are no providers
 * so a caller passing `providers ?? []` never gets a fresh array/snapshot on
 * every render (React's useSyncExternalStore requires a cached snapshot).
 */
import { useEffect, useRef, useState } from 'react';
import {
  fetchProviderModelCatalog,
  getProviderModelCatalogVersion,
  readCachedProviderModelCatalog,
  seedProviderModelCatalog,
  subscribeProviderModelCatalog,
} from '../../infrastructure/ai/cattyProviderModels';
import type { ProviderConfig } from '../../infrastructure/ai/types';
import { getFetchBridge } from '../settings/tabs/ai/types';

export type ProviderModelNameMap = ReadonlyMap<string, string>;

const EMPTY_NAMES: ProviderModelNameMap = new Map();

export function providerModelNameKey(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}

/**
 * Display names for every model of every given provider.
 *
 * @param providers Configured providers whose catalogs should be resolved.
 */
export function useProviderModelNames(
  providers: readonly ProviderConfig[] | undefined,
): ProviderModelNameMap {
  const [version, setVersion] = useState(() => getProviderModelCatalogVersion());
  const [names, setNames] = useState<ProviderModelNameMap>(() => collectNames(providers));

  const providersRef = useRef(providers);
  providersRef.current = providers;
  const signature = useRef('');
  const nextSignature = (providers ?? [])
    .map((p) => `${p.id}|${p.providerId}|${p.baseURL ?? ''}|${p.defaultModel ?? ''}`)
    .join(';');

  useEffect(() => subscribeProviderModelCatalog(() => setVersion(getProviderModelCatalogVersion())), []);

  useEffect(() => {
    const changed = signature.current !== nextSignature;
    signature.current = nextSignature;
    // Recompute on BOTH a provider-list change and a catalog refresh
    // (`version`), otherwise a discovery that lands after mount never reaches
    // the mention list even though the cache now has the real display names.
    if (changed || version > 0) {
      setNames(collectNames(providersRef.current));
    }
  }, [nextSignature, version]);

  useEffect(() => {
    const list = providersRef.current ?? [];
    if (!list.length) return;
    const bridge = getFetchBridge();
    for (const provider of list) {
      if (readCachedProviderModelCatalog(provider)) continue;
      void fetchProviderModelCatalog(provider, bridge).catch(() => {
        /* a failed discovery must not break the mention list */
      });
    }
  }, [nextSignature, version]);

  return names;
}

function collectNames(providers: readonly ProviderConfig[] | undefined): ProviderModelNameMap {
  if (!providers || !providers.length) return EMPTY_NAMES;
  const map = new Map<string, string>();
  for (const provider of providers) {
    const catalog = readCachedProviderModelCatalog(provider) ?? seedProviderModelCatalog(provider).models;
    for (const model of catalog) {
      const name = model.name?.trim();
      if (!name) continue;
      map.set(providerModelNameKey(provider.id, model.id), name);
    }
  }
  return map;
}
