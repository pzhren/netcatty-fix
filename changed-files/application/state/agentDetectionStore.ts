/**
 * Live CLI detection state for the whole renderer (2026-12-07).
 *
 * Why: the full-catalog fallback (`mergeAgentCatalog`) creates *virtual*
 * `catalogOnly: true` placeholders for every known CLI that has no persisted
 * config. That flag means "not yet written to localStorage", NOT "not
 * installed". A CLI that is installed but was never opened in Settings (e.g.
 * DeepSeek Harness / Kimi on this machine) stays `catalogOnly` forever, so
 * gating squad membership on `!catalogOnly` wrongly hid real, detected agents.
 *
 * Source of truth is the main-process probe `aiResolveCli` (the same one the
 * Settings AI tab uses per CLI). `aiDiscoverAgents` is NOT used: it returns a
 * stale/partial set (e.g. omits claude + kimi on this machine), which would
 * keep hiding genuinely installed agents. We probe every catalog key and keep
 * only those whose binary + version actually resolve. Results are cached
 * module-wide so all consumers share ONE probe. Detection is advisory: an
 * agent must be BOTH detected AND enabled to join a squad.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { AGENT_CATALOG } from '../../infrastructure/ai/agentCatalog';

interface AgentPathInfo {
  available: boolean;
  path: string | null;
  version?: string | null;
  /** Cursor reports "runtime installed" separately from "can run a turn". */
  installed?: boolean;
  cliBinPath?: string | null;
}

interface NetcattyResolveBridge {
  aiResolveCli?: (params: { command: string; customPath?: string; refreshShellEnv?: boolean }) => Promise<AgentPathInfo | null>;
}

function getBridge(): NetcattyResolveBridge | undefined {
  return (window as unknown as { netcatty?: NetcattyResolveBridge }).netcatty;
}

export interface AgentDetectionState {
  /** Agent ids (`discovered_<key>`) the main process actually found + enabled. */
  detectedIds: ReadonlySet<string>;
  /** False until the first probe settles; consumers can fall back meanwhile. */
  probed: boolean;
}

let state: AgentDetectionState = { detectedIds: new Set<string>(), probed: false };
const listeners = new Set<() => void>();
let probePromise: Promise<void> | null = null;
const CACHE_TTL_MS = 60_000;
let lastProbeAt = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(next: AgentDetectionState): void {
  state = next;
  emit();
}

export function subscribeAgentDetection(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getAgentDetectionSnapshot(): AgentDetectionState {
  return state;
}

/** True once a probe has completed (success or failure). */
export function hasProbedAgents(): boolean {
  return state.probed;
}

/** Detected id set, or null before the first probe (so callers can fallback). */
export function getDetectedAgentIds(): ReadonlySet<string> | null {
  return state.probed ? state.detectedIds : null;
}

/**
 * Kick off (or reuse) the shared CLI probe. Safe to call from any component:
 * concurrent callers share the same promise and results are cached for 60s.
 */
export function probeAgentDetection(force = false): Promise<void> {
  if (!force && state.probed && Date.now() - lastProbeAt < CACHE_TTL_MS) {
    return Promise.resolve();
  }
  if (probePromise) return probePromise;
  const bridge = getBridge();
  if (!bridge?.aiResolveCli) {
    // No bridge (tests / non-Electron): mark probed with an empty set so
    // consumers stop showing stale fallbacks rather than hanging.
    if (!state.probed) setState({ detectedIds: new Set<string>(), probed: true });
    return Promise.resolve();
  }
  // Probe serially: the main-process bridge resolves CLIs one at a time, and
  // concurrent requests make slow binaries (e.g. kimi) intermittently fail.
  probePromise = (async () => {
    const ids = new Set<string>();
    for (const entry of AGENT_CATALOG) {
      try {
        const info = await bridge.aiResolveCli!({ command: entry.key, customPath: '', refreshShellEnv: false });
        // Cursor is "detected" when the runtime is installed, even if the CLI
        // is not logged in yet (Settings shows 已检测到 + 未登录). Squad
        // membership follows the user's explicit enablement, while the actual
        // send path still refuses an unauthenticated Cursor turn.
        const detected = Boolean(info?.available)
          || (entry.key === 'cursor' && Boolean(info?.installed || info?.cliBinPath));
        if (detected) ids.add(`discovered_${entry.key}`);
      } catch {
        // One CLI failing must not hide the others.
      }
    }
    return ids;
  })()
    .then((ids) => {
      lastProbeAt = Date.now();
      setState({ detectedIds: ids, probed: true });
    })
    .catch(() => {
      // Probe failed: publish an empty-but-probed state so the UI settles.
      lastProbeAt = Date.now();
      if (!state.probed) setState({ detectedIds: new Set<string>(), probed: true });
    })
    .finally(() => { probePromise = null; });
  return probePromise;
}

/** React hook: subscribe to detection state and kick off a probe on mount. */
export function useAgentDetection(): AgentDetectionState {
  const snapshot = useSyncExternalStore(
    subscribeAgentDetection,
    getAgentDetectionSnapshot,
    getAgentDetectionSnapshot,
  );
  // Probe on mount; the shared promise + 60s TTL de-dupe repeated callers.
  useEffect(() => { void probeAgentDetection(); }, []);
  return snapshot;
}
