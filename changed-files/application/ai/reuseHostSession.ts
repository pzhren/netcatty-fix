/**
 * Pick an existing terminal session for a host instead of opening a duplicate
 * tab / SSH connection via host_open (2026-12-28 + 2026-12-29 user request).
 *
 * Lab servers may ban IPs after repeated SSH logins, so the agent must work in
 * the user's current terminal window whenever one exists:
 *   - Reuse both `connected` and `connecting` sessions (connecting reuse avoids
 *     concurrent fresh SSH dials when tools are called back-to-back).
 *   - Match by `hostId`, or by `hostname:port` when hostId differs (e.g. a
 *     quick-connect session or another vault entry for the same server).
 *   - `startupCommand` does NOT disqualify a session (it only runs once at login).
 *   - Priority: caller's preferred (current active) session → AI-owned connected
 *     → idle user connected → connected with a running script → connecting.
 */

export interface ReusableHostSessionCandidate {
  id: string;
  hostId: string;
  hostname?: string;
  port?: number;
  status: string;
  protocol?: string;
  origin?: 'user' | 'ai';
  localShell?: string;
  pendingScriptId?: string;
  startupCommand?: string;
}

export interface ReusableHostTargetLike {
  id: string;
  hostname?: string;
  port?: number;
  protocol?: string;
}

export interface SelectReusableHostOptions {
  /** Prefer this session id when it belongs to the target (e.g. active tab). */
  preferredSessionId?: string;
}

export function selectReusableHostSession<T extends ReusableHostSessionCandidate>(
  sessions: readonly T[],
  host: ReusableHostTargetLike,
  options?: SelectReusableHostOptions,
): T | null {
  if (!host.id || host.protocol === 'serial') return null;

  const baseEligible = (s: ReusableHostSessionCandidate) =>
    s.protocol !== 'serial'
    && !s.localShell
    && (s.status === 'connected' || s.status === 'connecting');

  const sameHost = (s: ReusableHostSessionCandidate) => {
    if (s.hostId && s.hostId === host.id) return true;
    if (host.hostname && s.hostname && s.hostname === host.hostname) {
      return (s.port || 22) === (host.port || 22);
    }
    return false;
  };

  const pool = sessions.filter((s) => baseEligible(s) && sameHost(s));
  if (pool.length === 0) return null;

  if (options?.preferredSessionId) {
    const preferred = pool.find((s) => s.id === options.preferredSessionId);
    if (preferred) return preferred;
  }

  const aiConnected = pool.filter((s) => s.status === 'connected' && s.origin === 'ai');
  if (aiConnected.length > 0) return aiConnected[0];

  const userConnected = pool.filter((s) => s.status === 'connected' && !s.pendingScriptId);
  if (userConnected.length > 0) return userConnected[0];

  const scriptConnected = pool.filter((s) => s.status === 'connected');
  if (scriptConnected.length > 0) return scriptConnected[0];

  return pool[0]; // connecting
}
