/**
 * Persistence + React binding for AgentProfile list and SupervisorProfile.
 * Storage keys live here (supervisor-* family convention); pure validation
 * lives in infrastructure/ai/agentProfiles.ts.
 */

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import { localStorageAdapter, LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../../infrastructure/persistence/localStorageAdapter';
import {
  type AgentProfile,
  type SupervisorProfile,
  normalizeAgentProfiles,
  normalizeSupervisorProfile,
} from '../../infrastructure/ai/agentProfiles';

export const AGENT_PROFILES_STORAGE_KEY = 'netcatty_agent_profiles_v1';
export const SUPERVISOR_PROFILE_STORAGE_KEY = 'netcatty_supervisor_profile_v1';

function readProfiles(): AgentProfile[] {  try {
    const raw = localStorageAdapter.readString(AGENT_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    return normalizeAgentProfiles(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeProfiles(profiles: AgentProfile[]): boolean {
  try {
    // Persist the normalized form so storage stays clean even if callers pass raw data.
    return localStorageAdapter.write(AGENT_PROFILES_STORAGE_KEY, normalizeAgentProfiles(profiles));
  } catch {
    return false;
  }
}

export function readSupervisorProfile(): SupervisorProfile {
  try {
    const raw = localStorageAdapter.readString(SUPERVISOR_PROFILE_STORAGE_KEY);
    if (!raw) return { kind: 'catty' };
    return normalizeSupervisorProfile(JSON.parse(raw));
  } catch {
    return { kind: 'catty' };
  }
}

/** Plain (non-reactive) read for callers outside React, e.g. the runtime loop. */
export function readAgentProfiles(): AgentProfile[] {
  return readProfiles();
}

export function writeSupervisorProfile(profile: SupervisorProfile): boolean {
  try {
    return localStorageAdapter.write(SUPERVISOR_PROFILE_STORAGE_KEY, profile);
  } catch {
    return false;
  }
}

function useStoredValue<T>(key: string, read: () => T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string }>).detail;
      if (detail?.key === key) setValue(read());
    };
    window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handler);
    window.addEventListener('storage', handler);
    return () => {
      window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handler);
      window.removeEventListener('storage', handler);
    };
    // `read` is a stable module-level function per call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return [value, setValue];
}

/**
 * `save` writes AND updates the local state synchronously. The storage adapter
 * defers its same-window change event by a tick; without the immediate update
 * a controlled input would briefly fall back to the previous value after every
 * commit (and could be overwritten by a stale async re-read).
 */
export function useAgentProfiles(): { profiles: AgentProfile[]; save: (next: AgentProfile[]) => boolean } {
  const [profiles, setProfiles] = useStoredValue(AGENT_PROFILES_STORAGE_KEY, readProfiles);
  const save = useCallback(
    (next: AgentProfile[]) => {
      const ok = writeProfiles(next);
      if (ok) setProfiles(readProfiles());
      return ok;
    },
    [setProfiles],
  );
  return { profiles, save };
}

/** Reactive view of the supervisor (hub brain) selection. */
export function useSupervisorProfile(): { profile: SupervisorProfile; save: (next: SupervisorProfile) => boolean } {
  const [profile, setProfile] = useStoredValue(SUPERVISOR_PROFILE_STORAGE_KEY, readSupervisorProfile);
  const save = useCallback(
    (next: SupervisorProfile) => {
      const ok = writeSupervisorProfile(next);
      if (ok) setProfile(readSupervisorProfile());
      return ok;
    },
    [setProfile],
  );
  return { profile, save };
}
