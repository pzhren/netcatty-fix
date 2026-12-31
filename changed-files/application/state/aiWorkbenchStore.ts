import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

/**
 * AI Workbench (AI 工作台) root-tab state.
 *
 * The workbench binds one AI chat to one "working folder":
 *  - server  → a terminal session opened for a vault host;
 *  - local   → a local shell session whose start dir is a local folder.
 *
 * Pure external store: no React, persisted via the shared localStorage adapter
 * so the connection survives restarts (sessions are re-resolved by id on boot;
 * stale ids simply render the disconnected state).
 */

export type AiWorkbenchConnection =
  | {
      kind: 'server';
      hostId: string;
      sessionId: string;
      /**
       * Remote working folder on the server (the AI's file root). When absent
       * the remote home dir `~` is used. Set via the 🗂️ menu's "select working
       * folder" action after connecting (user request 2026-12-10).
       */
      workDir?: string;
      /**
       * AI chat scope owner. Defaults to `sessionId`. After reconnecting a
       * dropped terminal we keep the original id here so every persisted AI
       * session (scoped by that id) stays visible and resumable while the
       * live PTY is the brand-new `sessionId`.
       */
      chatScopeId?: string;
    }
  | {
      kind: 'local';
      path: string;
      sessionId: string;
      /** See the server variant — keeps history bound across reconnects. */
      chatScopeId?: string;
    }
  | null;

interface AiWorkbenchState {
  connection: AiWorkbenchConnection;
  /** Right-hand working-folder panel is collapsed to a slim strip. */
  panelCollapsed: boolean;
  /** Left-hand rail (new chat / history / skills) is collapsed. */
  railCollapsed: boolean;
}

const CONNECTION_STORAGE_KEY = 'netcatty.aiWorkbench.connection';
const PANEL_COLLAPSED_STORAGE_KEY = 'netcatty.aiWorkbench.panelCollapsed';
const RAIL_COLLAPSED_STORAGE_KEY = 'netcatty.aiWorkbench.railCollapsed';

let state: AiWorkbenchState = {
  connection: readPersistedConnection(),
  panelCollapsed: readPersistedPanelCollapsed(),
  railCollapsed: readPersistedRailCollapsed(),
};

const listeners = new Set<() => void>();

function readPersistedConnection(): AiWorkbenchConnection {
  try {
    const raw = localStorageAdapter.readString(CONNECTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      kind?: string;
      hostId?: string;
      path?: string;
      workDir?: string;
      sessionId?: string;
      chatScopeId?: string;
    };
    const chatScopeId = typeof parsed.chatScopeId === 'string' && parsed.chatScopeId
      ? parsed.chatScopeId
      : undefined;
    if (parsed?.kind === 'server' && typeof parsed.hostId === 'string' && typeof parsed.sessionId === 'string') {
      const workDir = typeof parsed.workDir === 'string' && parsed.workDir ? parsed.workDir : undefined;
      return { kind: 'server', hostId: parsed.hostId, sessionId: parsed.sessionId, workDir, chatScopeId };
    }
    if (parsed?.kind === 'local' && typeof parsed.path === 'string' && typeof parsed.sessionId === 'string') {
      return { kind: 'local', path: parsed.path, sessionId: parsed.sessionId, chatScopeId };
    }
    return null;
  } catch {
    return null;
  }
}

function readPersistedPanelCollapsed(): boolean {
  try {
    return localStorageAdapter.readString(PANEL_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function readPersistedRailCollapsed(): boolean {
  try {
    return localStorageAdapter.readString(RAIL_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persist(): void {
  try {
    const { connection } = state;
    localStorageAdapter.writeString(CONNECTION_STORAGE_KEY, JSON.stringify(connection));
    localStorageAdapter.writeString(PANEL_COLLAPSED_STORAGE_KEY, state.panelCollapsed ? 'true' : 'false');
    localStorageAdapter.writeString(RAIL_COLLAPSED_STORAGE_KEY, state.railCollapsed ? 'true' : 'false');
  } catch {
    // Non-critical preference / quota — ignore.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function getAiWorkbenchState(): AiWorkbenchState {
  return state;
}

export function subscribeAiWorkbench(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAiWorkbenchConnection(connection: AiWorkbenchConnection): void {
  if (state.connection === connection) return;
  state = { ...state, connection };
  persist();
  emit();
}

export function setAiWorkbenchPanelCollapsed(collapsed: boolean): void {
  if (state.panelCollapsed === collapsed) return;
  state = { ...state, panelCollapsed: collapsed };
  persist();
  emit();
}

export function setAiWorkbenchRailCollapsed(collapsed: boolean): void {
  if (state.railCollapsed === collapsed) return;
  state = { ...state, railCollapsed: collapsed };
  persist();
  emit();
}

// Per-session pin / favorite metadata for the workbench history list.
const SESSION_META_STORAGE_KEY = 'netcatty.aiWorkbench.sessionMeta';

/**
 * Reconnect dossier: how to rebuild a terminal session whose id is still
 * referenced by persisted AI chat sessions but whose PTY is gone (app
 * restart / closed tab / killed SSH). Keyed by the original terminal
 * session id, so clicking a "disconnected" history group can re-open the
 * same host or local folder and then resume the conversation.
 */
export interface AiWorkbenchConnectionDossier {
  kind: 'server' | 'local';
  hostId?: string;
  path?: string;
  /** Remote working folder chosen for a server connection (restored on reconnect). */
  workDir?: string;
  /** Human-readable label captured at connect time (for the group header). */
  label?: string;
  updatedAt: number;
}

const CONNECTION_DOSSIER_STORAGE_KEY = 'netcatty.aiWorkbench.connectionDossiers';

export function readAiWorkbenchConnectionDossiers(): Record<string, AiWorkbenchConnectionDossier> {
  try {
    const raw = localStorageAdapter.readString(CONNECTION_DOSSIER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, AiWorkbenchConnectionDossier>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function rememberAiWorkbenchConnectionDossier(
  sessionId: string,
  dossier: Omit<AiWorkbenchConnectionDossier, 'updatedAt'>,
): void {
  if (!sessionId) return;
  try {
    const all = readAiWorkbenchConnectionDossiers();
    all[sessionId] = { ...dossier, updatedAt: Date.now() };
    localStorageAdapter.writeString(CONNECTION_DOSSIER_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Non-critical preference / quota — ignore.
  }
}

export interface AiWorkbenchSessionMeta {
  pinned?: boolean;
  favorite?: boolean;
  /** Persisted working folder this AI conversation was built/bound with (stable across terminal cd). */
  workDir?: string;
  /** True when the user explicitly assigned the folder (auto-sync must not overwrite it). */
  manualWorkDir?: boolean;
}

export function readAiWorkbenchSessionMeta(): Record<string, AiWorkbenchSessionMeta> {
  try {
    const raw = localStorageAdapter.readString(SESSION_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeAiWorkbenchSessionMeta(meta: Record<string, AiWorkbenchSessionMeta>): void {
  try {
    localStorageAdapter.writeString(SESSION_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Non-critical.
  }
}
