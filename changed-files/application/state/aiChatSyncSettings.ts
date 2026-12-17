/**
 * Cross-instance AI chat sync preference.
 *
 * The editor-mode sidebar AI panel and the AI Workbench tab each run their own
 * `useAIState()` instance (separate `AIStateProvider` trees), but both persist
 * sessions to the same `STORAGE_KEY_AI_SESSIONS` localStorage key. When sync is
 * enabled (default), a session write from one instance is re-loaded by the
 * other via `LOCAL_STORAGE_ADAPTER_CHANGED_EVENT`, so both stay in lockstep.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  localStorageAdapter,
  LOCAL_STORAGE_ADAPTER_CHANGED_EVENT,
} from '../../infrastructure/persistence/localStorageAdapter';

export const AI_CHAT_SYNC_STORAGE_KEY = '{{SECRET_k9wfqz8b}}';

export function readChatSyncEnabled(): boolean {
  try {
    const raw = localStorageAdapter.readString(AI_CHAT_SYNC_STORAGE_KEY);
    if (raw == null || raw === '') return true;
    return raw === '1' || raw === 'true';
  } catch {
    return true;
  }
}

export function writeChatSyncEnabled(enabled: boolean): void {
  try {
    localStorageAdapter.writeString(AI_CHAT_SYNC_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* storage unavailable — preference stays in-memory */
  }
}

/** Reactive binding for toggle UIs (workbench rail, settings). */
export function useChatSyncEnabled(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(readChatSyncEnabled);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string }>).detail;
      if (detail?.key === AI_CHAT_SYNC_STORAGE_KEY) setEnabled(readChatSyncEnabled());
    };
    window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handler);
    window.addEventListener('storage', handler);
    return () => {
      window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handler);
      window.removeEventListener('storage', handler);
    };
  }, []);
  const update = useCallback((next: boolean) => {
    setEnabled(next);
    writeChatSyncEnabled(next);
  }, []);
  return [enabled, update];
}
