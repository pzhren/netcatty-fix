import { useCallback, useEffect, useState } from "react";

import { STORAGE_KEY_HIDDEN_UI_THEMES } from "../../infrastructure/config/storageKeys";
import {
  LOCAL_STORAGE_ADAPTER_CHANGED_EVENT,
  localStorageAdapter,
} from "../../infrastructure/persistence/localStorageAdapter";

export const HIDDEN_UI_THEMES_CHANGED_EVENT = "netcatty:hidden-ui-themes-changed";

/** Parse the persisted hidden-theme list, tolerating malformed/legacy values. */
export const parseHiddenUiThemeIds = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
    return Array.from(new Set(ids));
  } catch {
    return [];
  }
};

export const serializeHiddenUiThemeIds = (ids: readonly string[]): string =>
  JSON.stringify(Array.from(new Set(ids)));

const readHiddenIds = (): string[] =>
  parseHiddenUiThemeIds(localStorageAdapter.readString(STORAGE_KEY_HIDDEN_UI_THEMES));

const dispatchChanged = () => {
  try {
    const target = globalThis as typeof globalThis & {
      dispatchEvent?: (event: Event) => boolean;
      CustomEvent?: typeof CustomEvent;
    };
    if (typeof target.dispatchEvent === "function" && typeof target.CustomEvent === "function") {
      target.dispatchEvent(new target.CustomEvent(HIDDEN_UI_THEMES_CHANGED_EVENT));
    }
  } catch {
    // ignore
  }
};

/**
 * UI theme preset ids the user removed from the appearance swatch list.
 * Persisted to localStorage and synced across windows/components.
 */
export const useHiddenUiThemes = () => {
  const [hiddenIds, setHiddenIds] = useState<string[]>(readHiddenIds);

  const commit = useCallback((updater: (current: string[]) => string[]) => {
    // Read from storage at commit time so concurrent windows never lose ids.
    const next = Array.from(new Set(updater(readHiddenIds())));
    localStorageAdapter.writeString(STORAGE_KEY_HIDDEN_UI_THEMES, serializeHiddenUiThemeIds(next));
    setHiddenIds(next);
    dispatchChanged();
  }, []);

  const hide = useCallback((id: string) => {
    commit((current) => (current.includes(id) ? current : [...current, id]));
  }, [commit]);

  const restore = useCallback((id: string) => {
    commit((current) => current.filter((item) => item !== id));
  }, [commit]);

  const restoreAll = useCallback(() => {
    commit(() => []);
  }, [commit]);

  useEffect(() => {
    const sync = () => setHiddenIds(readHiddenIds());
    const onAdapterChange = (event: Event) => {
      const key = (event as CustomEvent<{ key?: string }>).detail?.key;
      if (key === STORAGE_KEY_HIDDEN_UI_THEMES) sync();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY_HIDDEN_UI_THEMES || event.key === null) sync();
    };
    const target = globalThis as typeof globalThis & {
      addEventListener?: (type: string, listener: EventListener) => void;
      removeEventListener?: (type: string, listener: EventListener) => void;
    };
    if (typeof target.addEventListener !== "function") return;
    target.addEventListener(HIDDEN_UI_THEMES_CHANGED_EVENT, sync as EventListener);
    target.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, onAdapterChange as EventListener);
    target.addEventListener("storage", onStorage as EventListener);
    return () => {
      target.removeEventListener?.(HIDDEN_UI_THEMES_CHANGED_EVENT, sync as EventListener);
      target.removeEventListener?.(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, onAdapterChange as EventListener);
      target.removeEventListener?.("storage", onStorage as EventListener);
    };
  }, []);

  return { hiddenIds, hide, restore, restoreAll };
};
