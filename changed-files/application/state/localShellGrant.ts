/**
 * localShellGrant — one global "agent may use the local machine shell" grant.
 *
 * The grant is a single hidden local terminal session id shared by every AI
 * entry point (AI Workbench + terminal side-panel Catty Agent). Before this
 * module the grant lived as WorkbenchInner-local React state, so the side
 * panel agent could never see the local shell even though the prompts already
 * described the local-download → sftp.upload workflow.
 *
 * Contract
 *  - The store holds ONLY the session id. Session creation/teardown are
 *    centralized here: SessionPublisher registers the real `createLocalTerminal`
 *    and `closeSession` once. Any UI just calls `toggleLocalShellGrant()` —
 *    no createLocalTerminal / closeSession prop plumbing needed in either AI
 *    entry point.
 *  - Reads go through `useLocalShellGrant()` (useSyncExternalStore) so both
 *    React trees re-render on a grant/revoke from either entry point.
 */
import { useSyncExternalStore } from 'react';

type Listener = () => void;

let grantedSessionId: string | null = null;
const listeners = new Set<Listener>();
let closeSessionFn: ((sessionId: string) => void) | null = null;
let createSessionFn: (() => string) | null = null;

function emit(): void {
  listeners.forEach((listener) => listener());
}

/** Current granted local terminal session id (or null). */
export function getLocalShellGrantSessionId(): string | null {
  return grantedSessionId;
}

/** Register the real session closer. Called once by SessionPublisher. */
export function registerLocalShellSessionCloser(fn: (sessionId: string) => void): () => void {
  closeSessionFn = fn;
  return () => {
    if (closeSessionFn === fn) closeSessionFn = null;
  };
}

/**
 * Register the hidden-session creator. Called once by SessionPublisher.
 * Returns a new local terminal session id, or null/empty when unavailable.
 */
export function registerLocalShellSessionCreator(fn: () => string): () => void {
  createSessionFn = fn;
  return () => {
    if (createSessionFn === fn) createSessionFn = null;
  };
}

/** Grant a (previously created) local terminal session to every agent scope. */
export function grantLocalShell(sessionId: string): void {
  if (!sessionId || grantedSessionId === sessionId) return;
  grantedSessionId = sessionId;
  emit();
}

/**
 * Revoke the grant and close the underlying hidden session. Safe to call even
 * if no session is currently granted or the closer is not registered yet.
 */
export function revokeLocalShell(): void {
  const id = grantedSessionId;
  if (!id) return;
  grantedSessionId = null;
  emit();
  closeSessionFn?.(id);
}

/**
 * Toggle the grant from any AI entry point. Grant: ask the registered creator
 * for a hidden local terminal, then publish its id. Revoke: clear the id and
 * close the underlying session. Returns true when a grant was created.
 */
export function toggleLocalShellGrant(): boolean {
  if (grantedSessionId) {
    revokeLocalShell();
    return false;
  }
  if (!createSessionFn) return false;
  const created = createSessionFn();
  if (typeof created !== 'string' || !created) return false;
  grantLocalShell(created);
  return true;
}

/** Subscribe to grant changes (useSyncExternalStore compatible). */
export function subscribeLocalShellGrant(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React hook: the currently granted local shell session id. */
export function useLocalShellGrant(): string | null {
  return useSyncExternalStore(
    subscribeLocalShellGrant,
    getLocalShellGrantSessionId,
    getLocalShellGrantSessionId,
  );
}
