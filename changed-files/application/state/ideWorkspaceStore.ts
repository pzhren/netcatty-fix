/**
 * IDE-mode AI panel workspace (working folder) state — 2026-12-24.
 *
 * The terminal-side AI panel ("编辑器模式") had no way to tell the agent which
 * folder is "the project": the workbench page owns its own working folder, but
 * the IDE panel never received one, so its @file mention list was always empty.
 *
 * This store is the IDE panel's own working-folder binding:
 *  - local  → an absolute path on this machine (chosen with the native picker);
 *  - remote → a terminal session id + a path on that server.
 *
 * It is deliberately SEPARATE from `aiWorkbenchStore`: the workbench is a
 * different top-level tab with its own folder, and the two must not overwrite
 * each other. Persisted via the shared localStorage adapter so the binding
 * survives restarts (a stale session id simply renders as "disconnected").
 */
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

export type IdeWorkspace =
  | {
      kind: 'local';
      /** Absolute path on this machine. */
      path: string;
      /** Human-readable label (folder name) — optional, derived when missing. */
      label?: string;
    }
  | {
      kind: 'remote';
      /** Terminal session id used to list/read files on the server. */
      sessionId: string;
      /** Path on the server (the session's cwd unless the user picked one). */
      path: string;
      label?: string;
    }
  | null;

const STORAGE_KEY = 'netcatty.aiPanel.workspace';

let workspace: IdeWorkspace = readPersisted();

const listeners = new Set<() => void>();

function readPersisted(): IdeWorkspace {
  try {
    const raw = localStorageAdapter.readString(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      kind?: string;
      path?: string;
      sessionId?: string;
      label?: string;
    };
    const path = typeof parsed?.path === 'string' ? parsed.path.trim() : '';
    const label = typeof parsed?.label === 'string' ? parsed.label : undefined;
    if (parsed?.kind === 'local' && path) return { kind: 'local', path, ...(label ? { label } : {}) };
    if (parsed?.kind === 'remote' && path && typeof parsed.sessionId === 'string' && parsed.sessionId) {
      return { kind: 'remote', sessionId: parsed.sessionId, path, ...(label ? { label } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

function persist(): void {
  try {
    localStorageAdapter.writeString(STORAGE_KEY, JSON.stringify(workspace));
  } catch {
    // Non-critical preference / quota — ignore.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function getIdeWorkspace(): IdeWorkspace {
  return workspace;
}

export function subscribeIdeWorkspace(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Bind the IDE panel to a working folder. Pass null to clear it. */
export function setIdeWorkspace(next: IdeWorkspace): void {
  const current = workspace;
  const same = (!current && !next)
    || (!!current && !!next
      && current.kind === next.kind
      && current.path === next.path
      && (current.kind !== 'remote' || (next.kind === 'remote' && current.sessionId === next.sessionId)));
  if (same) return;
  workspace = next;
  persist();
  emit();
}

/** Human-readable label for the workspace chip. */
export function ideWorkspaceLabel(value: IdeWorkspace): string {
  if (!value) return '';
  if (value.label) return value.label;
  const trimmed = value.path.replace(/[/\\]+$/, '');
  const tail = trimmed.split(/[/\\]/).filter(Boolean).pop();
  return tail || trimmed || value.path;
}

/** The bridge target shape shared with `workspaceFileContext`. */
export function ideWorkspaceTarget(value: IdeWorkspace): {
  rootPath: string;
  isRemote: boolean;
  sessionId?: string;
} | null {
  if (!value) return null;
  if (value.kind === 'remote') {
    return { rootPath: value.path, isRemote: true, sessionId: value.sessionId };
  }
  return { rootPath: value.path, isRemote: false };
}
