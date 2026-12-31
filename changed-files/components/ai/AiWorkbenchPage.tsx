/**
 * AiWorkbenchPage — "AI 工作台" root tab (simplified, WorkBuddy-welcome style).
 *
 * Main column: a centered welcome screen (big composer, mode chips, context
 * bar, quick prompts) that overlays the always-mounted AI chat panel; sending
 * from the welcome composer drives the real chat engine. Once a conversation
 * exists the welcome fades out and the standard chat takes over.
 *
 * Right: a collapsible working-folder panel — connect a vault host or a local
 * folder. Both create **hidden** terminal sessions (no tab switch, no tab bar
 * entry) so the workbench stays the active surface; the collapsed strip shows
 * only the connected folder.
 */

import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen, Laptop, PanelLeftClose, PanelLeftOpen, Pin, PinOff, Plug, Search, Send, Server, Star, Unlink, X } from 'lucide-react';
import AIChatSidePanel from '../AIChatSidePanel';
import { toast } from '../ui/toast';
import { ComposerModelPicker } from './ComposerModelPicker';
import { canJoinSquad } from './agentSendEligibility';
import { useAgentDetection } from '../../application/state/agentDetectionStore';
import { revokeLocalShell, toggleLocalShellGrant, useLocalShellGrant } from '../../application/state/localShellGrant';
import { selectDraftForAgentSwitch } from '../../application/state/aiDraftState';
import { readComposerModelPrefs, rememberComposerRecentModel, subscribeComposerModelPrefs, toggleComposerPinnedModel } from '../../infrastructure/ai/composerModelPrefs';
import { STORAGE_KEY_AI_SQUAD_MENU_SIZE } from '../../infrastructure/config/storageKeys';
import {
  SQUAD_MENU_DEFAULT_WIDTH,
  parseSquadMenuBox,
  resizeSquadMenuBox,
  type SquadMenuBox,
} from './squadMenuResize';
import type { ComposerModelPrefEntry, ComposerModelPrefs } from '../../infrastructure/ai/composerPicker';
import { sanitizeContextWindow } from '../../infrastructure/ai/contextCompaction';
import { AIConfigContext, AIStateProvider } from '../terminalLayer/TerminalLayerSupport';
import { useChatSyncEnabled } from '../../application/state/aiChatSyncSettings';
import { useStoredNumber } from '../../application/state/useStoredNumber';
import {
  AI_WORKBENCH_RAIL_WIDTH_STORAGE_KEY,
  AI_WORKBENCH_RAIL_DEFAULT_WIDTH,
  AI_WORKBENCH_RAIL_MIN_WIDTH,
  AI_WORKBENCH_RAIL_MAX_WIDTH,
  clampWorkbenchRailWidth,
} from '../../application/state/aiWorkbenchRailLayout';
import {
  AI_WORKBENCH_PANEL_WIDTH_STORAGE_KEY,
  AI_WORKBENCH_PANEL_DEFAULT_WIDTH,
  AI_WORKBENCH_PANEL_MIN_WIDTH,
  AI_WORKBENCH_PANEL_MAX_WIDTH,
  clampWorkbenchPanelWidth,
} from '../../application/state/aiWorkbenchPanelLayout';
import { useAISessionsStore } from '../../application/state/aiSessionsStore';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import { AI_ASSISTANT_MODE_STORAGE_KEY, isAiAssistantMode, type AiAssistantMode } from '../../application/state/supervisorLayoutPrefs';
import {
  getAiWorkbenchState,
  setAiWorkbenchConnection,
  setAiWorkbenchPanelCollapsed,
  setAiWorkbenchRailCollapsed,
  readAiWorkbenchSessionMeta,
  writeAiWorkbenchSessionMeta,
  readAiWorkbenchConnectionDossiers,
  rememberAiWorkbenchConnectionDossier,
  subscribeAiWorkbench,
  type AiWorkbenchConnection,
  type AiWorkbenchConnectionDossier,
  type AiWorkbenchSessionMeta,
} from '../../application/state/aiWorkbenchStore';
import {
  buildFolderMenuGroups,
  buildHistoryTree,
  hostDisplayLabel,
  isFolderMenuGroupCollapsed,
  workspaceNameOf,
  HISTORY_TREE_COLLAPSE_KEY,
  type HistoryCollapseState,
  type HistoryServerNode,
} from './workbenchHistoryTree';
import { WorkbenchRobotIcon } from './WorkbenchRobotIcon';
import { WORKBENCH_MARKET_SKILLS, WORKBENCH_MARKET_CATEGORIES, classifyMarketSkill, type WorkbenchMarketSkill, type WorkbenchMarketCategoryId, readGithubInstalledRepos, rememberGithubInstalledRepo } from './workbenchSkillMarketplace';
import type { UserSkillOption } from './userSkillsState';
import { useActiveTabId } from '../../application/state/activeTabStore';
import { buildAITerminalSessionInfo, type AITerminalSessionInfo } from '../../domain/buildAITerminalSessionInfo';
import { detectLocalOs } from '../../lib/localShell';
import { getExternalAgentSdkBackend } from '../../infrastructure/ai/managedAgents';
import type { AIPanelView, AIPermissionMode, AISession, AgentModelPreset, ProviderConfig } from '../../infrastructure/ai/types';
import { getAgentModelPresets } from '../../infrastructure/ai/types';
import { useDynamicAgentModelsVersion, refreshExternalModelCatalog } from '../../infrastructure/ai/externalModelCatalog';
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import { readHostCollabConfig, writeHostCollabConfig } from '../../infrastructure/ai/hostCollab';
import { readGlobalAgentModels, writeGlobalAgentModel } from '../../infrastructure/ai/globalAgentModels';
import type { HostCollabConfig } from '../../infrastructure/ai/hostCollab';
import { classifyTaskMode, parseAgentMention, getAgentMentionLabel, splitMentionSegments, normalizeAgentMentionText, findAgentMentionTokenAtCaret, findFileMentionTokenAtCaret, findFileMentionTokenAtCaretInclusive, moveCaretAcrossMention, findMentionAtCaret, findMentionAtOffset, resolveFileMentionPaths, type FileMentionLike, type MentionModelLike } from '../../application/ai/taskRouter';
import { resolveFavoriteModels, getModelMentionLabel, type FavoriteModelEntry } from '../../application/ai/modelMention';
import { useProviderModelNames } from './useProviderModelNames';
import {
  SQUAD_PROPOSAL_SYSTEM,
  buildSquadProposalPrompt,
  localSquadProposal,
  parseSquadProposal,
  type SquadProposal,
} from '../../application/ai/squadProposal';
import { runSupervisorBrainViaSdkAgent } from '../../application/state/supervisorBrain';
import {
  requestSemanticMode,
  resolveHostAgentForMode,
  resolveSemanticModeHosts,
  type SemanticMode,
} from '../../application/ai/semanticModeRouter';
import { MentionGroupedMenu, type MentionGroupSpec, type MentionGroupedMenuHandle } from './MentionGroupedMenu';
import { MentionHighlightOverlay, MENTION_COMPOSER_METRICS } from './MentionHighlightOverlay';
import { ModeConfirmCard } from './ModeConfirmCard';
import { WebViewerPanel } from './WebViewerPanel';
import { DEFAULT_WEBVIEWER_URL } from './panelTools';
import { OPEN_WEB_IN_SIDEBAR_EVENT } from '../../application/ai/chatLinkRouting';
import { AgentModelOverrides } from './AgentModelOverrides';
import AgentIconBadge, { AgentIdIconBadge } from './AgentIconBadge';
import { AgentModelBottomBar } from './AgentModelBottomBar';
import { AgentModelPicker } from './AgentModelPicker';
import { AgentEffortPicker } from './AgentEffortPicker';
import { useAgentEffort } from './useAgentEffort';
import { officePreviewIconOf, officePreviewKindOf, OfficePreviewInline } from './OfficePreviewPanel';
import {
  activateOfficePreview,
  closeAllOfficePreviews,
  closeOfficePreviewTab,
  getOfficePreviewSnapshot,
  subscribeOfficePreview,
} from '../../application/state/officePreviewStore';
import { WorkspaceFilePicker } from './WorkspaceFilePicker';
import {
  buildWorkspaceContextText,
  buildWorkspaceContextTextWithContents,
  splitWorkspaceContextText,
  joinWorkspacePath,
  relativeWorkspacePath,
  type WorkspaceDirEntry,
} from './workspaceFileUtils';

/** Pending pre-dispatch confirmation (smart routing or manual mode). */
interface ModeConfirmState {
  text: string;
  mode: AiAssistantMode;
  source: 'smart' | 'manual';
  /** Agent explicitly designated with @mention (smart mode). */
  agentId?: string;
  /** Lead agent's executor / execution-mode proposal (smart mode only). */
  proposal?: SquadProposal | null;
  proposalLoading?: boolean;
}
import type { ExecutorContext } from '../../infrastructure/ai/cattyAgent/executor';
import type { Host, PortForwardingRule, TerminalSession } from '../../types';

type Translate = (key: string, params?: Record<string, string>) => string;

interface DirEntry {
  name: string;
  type: string;
}

interface WorkbenchSkillsStatus {
  ok: boolean;
  directoryPath?: string;
  skills?: Array<{
    id: string;
    slug: string;
    name: string;
    description: string;
    status: 'ready' | 'warning';
  }>;
  externalSkills?: WorkbenchExternalSkill[];
}

interface WorkbenchExternalSkill {
  agentId: string;
  agentName: string;
  agentIcon: string;
  id: string;
  slug: string;
  name: string;
  description: string;
}

interface WorkbenchAiBridge {
  pickLocalDirectory?: () => Promise<{ canceled: boolean; filePaths: string[] } | undefined>;
  aiUserSkillsGetStatus?: () => Promise<WorkbenchSkillsStatus>;
  aiUserSkillsInstall?: (name: string, description: string, content: string) => Promise<{
    ok: boolean;
    installed?: boolean;
    error?: string;
  }>;
  aiUserSkillsDelete?: (slug: string) => Promise<{
    ok: boolean;
    deleted?: string;
    error?: string;
  }>;
  aiUserSkillsDeleteExternal?: (id: string) => Promise<{
    ok: boolean;
    deleted?: string;
    error?: string;
  }>;
  aiUserSkillsOpenFolder?: () => Promise<WorkbenchSkillsStatus & { ok: boolean; error?: string }>;
  aiUserSkillsGithubSearch?: (query: string) => Promise<{
    ok: boolean;
    results?: Array<{
      repo: string;
      slug: string;
      title: string;
      description: string;
      stars: number;
      language: string;
      updatedAt: string;
      htmlUrl: string;
    }>;
    error?: string;
    statusCode?: number;
  }>;
  aiUserSkillsGithubFetch?: (repo: string) => Promise<{
    ok: boolean;
    repo?: string;
    slug?: string;
    name?: string;
    description?: string;
    content?: string;
    stars?: number;
    htmlUrl?: string;
    branch?: string;
    error?: string;
    statusCode?: number;
  }>;
  listAutocompleteRemoteDir?: (
    sessionId: string,
    path: string,
    foldersOnly: boolean,
    filterPrefix?: string,
    limit?: number,
  ) => Promise<{ success: boolean; entries: DirEntry[] }>;
  /** 主进程侧会话真实 SSH 状态（hidden 会话建好但 PTY 尚未 auth 时为 false）。 */
  getSessionConnectionState?: (sessionId: string) => Promise<{ connected: boolean; exists: boolean }>;
  /**
   * 远端当前工作目录。连接就绪后用来把「工作目录」从占位 "~" 换成真实路径
   * （用户 2026-12-10 要求：该处应显示服务器的工作目录）。
   */
  getSessionPwd?: (sessionId: string) => Promise<{ success: boolean; cwd?: string; error?: string }>;
  /** 远端执行命令（用于 pwd 兜底，见上面的 workDir 探测）。 */
  aiExec?: (sessionId: string, command: string, chatSessionId?: string) => Promise<{
    ok: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number | null;
    error?: string;
  }>;
  /**
   * 直接在主进程发起 SSH（不依赖 TerminalPane）。工作台的 hidden 会话没有
   * TerminalPane，必须由这里显式开 PTY，否则列目录永远 Session not found。
   */
  startSSHSession?: (options: Record<string, unknown>) => Promise<string>;
  listAutocompleteLocalDir?: (
    path: string,
    foldersOnly: boolean,
    filterPrefix?: string,
    limit?: number,
  ) => Promise<{ success: boolean; entries: DirEntry[] }>;
  /** 读取上下文文件正文（2026-12-22：@file 上下文直接内嵌内容，见 submit）。 */
  openSftpForSession?: (sessionId: string, options?: Record<string, unknown>) => Promise<string>;
  readSftp?: (sftpId: string, path: string, encoding?: string) => Promise<string>;
  closeSftp?: (sftpId: string) => Promise<void>;
  readLocalFile?: (path: string, options?: { maxBytes?: number }) => Promise<ArrayBuffer>;
}

function getFolderBridge(): WorkbenchAiBridge | undefined {
  return (window as unknown as { netcatty?: WorkbenchAiBridge }).netcatty;
}

// 📎 @上下文 / ＋附件：正文内嵌上限（2026-12-22）。只给路径对「本地外部 CLI
// 读远端文件」「cwd 不是工作文件夹」两类场景无效，所以直接把可读文本塞进消息；
// 用字符/字节双上限兜住大文件，超出部分标注 truncated，避免撑爆上下文窗口。
const WORKSPACE_CONTEXT_MAX_FILE_CHARS = 12_000;
const WORKSPACE_CONTEXT_MAX_TOTAL_CHARS = 32_000;
const WORKSPACE_CONTEXT_MAX_READ_BYTES = 64 * 1024;

interface WorkspaceFileContent {
  text: string;
  truncated: boolean;
}

async function readWorkspaceFileContents(
  bridge: WorkbenchAiBridge | undefined,
  target: { isRemote: boolean; sessionId?: string },
  fullPaths: string[],
): Promise<Map<string, WorkspaceFileContent>> {
  const result = new Map<string, WorkspaceFileContent>();
  if (!bridge || fullPaths.length === 0) return result;
  let sftpId: string | null = null;
  let used = 0;
  try {
    if (target.isRemote && target.sessionId && bridge.openSftpForSession) {
      try {
        sftpId = await bridge.openSftpForSession(target.sessionId);
      } catch {
        sftpId = null;
      }
    }
    for (const full of fullPaths) {
      const remaining = WORKSPACE_CONTEXT_MAX_TOTAL_CHARS - used;
      if (remaining <= 0) break;
      try {
        let raw = '';
        let hitByteCap = false;
        if (target.isRemote) {
          if (!sftpId || !bridge.readSftp) continue;
          const value = await bridge.readSftp(sftpId, full);
          raw = typeof value === 'string' ? value : '';
        } else if (bridge.readLocalFile) {
          const buffer = await bridge.readLocalFile(full, { maxBytes: WORKSPACE_CONTEXT_MAX_READ_BYTES });
          if (buffer) {
            hitByteCap = buffer.byteLength >= WORKSPACE_CONTEXT_MAX_READ_BYTES;
            raw = new TextDecoder().decode(buffer);
          }
        }
        if (!raw) continue;
        // Binary files (NUL byte) stay path-only; they are not useful as text context.
        if (raw.includes('\u0000')) continue;
        const limit = Math.min(WORKSPACE_CONTEXT_MAX_FILE_CHARS, remaining);
        const text = raw.length > limit ? raw.slice(0, limit) : raw;
        result.set(full, { text, truncated: raw.length > limit || hitByteCap });
        used += text.length;
      } catch {
        /* unreadable file: keep the path-only mention */
      }
    }
  } finally {
    if (sftpId && bridge.closeSftp) {
      try { await bridge.closeSftp(sftpId); } catch { /* best-effort */ }
    }
  }
  return result;
}

export interface AiWorkbenchPageProps {
  t: Translate;
  hosts: Host[];
  sessions: TerminalSession[];
  portForwardingRules: PortForwardingRule[];
  /**
   * App-level connect — the host wires this to hidden (non-activating) sessions.
   * Returns the new session id.
   */
  onConnectHost: (host: Host) => string | void;
  /**
   * App-level SSH dial for a hidden session (2026-12-10). `onConnectHost` only
   * creates a *renderer-side* session object; the actual `startSSHSession` is
   * fired by that session's TerminalPane. Workbench sessions are hidden and
   * never render a TerminalPane, so without this the main process has no `conn`
   * for the session and every `listAutocompleteRemoteDir` returns
   * "Session not found" (the 「读取远程目录失败」/「SSH 连接中…」 dead end).
   */
  onEnsureHiddenSshSession?: (sessionId: string, host: Host) => void;
  /** App-level local terminal factory. Returns the new session id. */
  onCreateLocalTerminal: (
    shell?: { command: string; args?: string[]; name?: string; icon?: string },
    options?: { localStartDir?: string; hidden?: boolean; activate?: boolean },
  ) => string | void;
  /** Close (and kill the PTY of) a workbench-bound hidden session. */
  onCloseSession?: (sessionId: string) => void;
}

/** Resolve the connection's bound session, or null when stale/closed. */
function resolveBoundSession(
  connection: AiWorkbenchConnection,
  sessions: TerminalSession[],
): TerminalSession | null {
  if (!connection) return null;
  const session = sessions.find((candidate) => candidate.id === connection.sessionId);
  return session ?? null;
}

const MODE_META: Record<AiAssistantMode, { emoji: string; labelKey: string }> = {
  smart: { emoji: '🧠', labelKey: 'supervisor.side.modeSmart' },
  auto: { emoji: '👁️', labelKey: 'supervisor.side.modeAuto' },
  supervisor: { emoji: '🚀', labelKey: 'supervisor.side.modeSupervisor' },
  collab: { emoji: '🤝', labelKey: 'supervisor.side.modeCollab' },
};

// Workbench shares the side panel's assistant mode (same storage key) so the
// two strips never disagree; the legacy workbench key is still honoured as a
// migration fallback (2026-12-05 user feedback: strips must stay in sync).
const WORKBENCH_MODE_STORAGE_KEY = 'netcatty.aiWorkbench.mode';

const readWorkbenchMode = (): AiAssistantMode => {
  try {
    const shared = localStorageAdapter.readString(AI_ASSISTANT_MODE_STORAGE_KEY);
    if (isAiAssistantMode(shared)) return shared;
    const legacy = localStorageAdapter.readString(WORKBENCH_MODE_STORAGE_KEY);
    if (legacy === 'supervisor' || legacy === 'collab') return legacy;
    return 'auto';
  } catch {
    return 'auto';
  }
};

const writeWorkbenchMode = (mode: AiAssistantMode): void => {
  try {
    localStorageAdapter.writeString(AI_ASSISTANT_MODE_STORAGE_KEY, mode);
  } catch {
    // Non-critical.
  }
  // Live-sync the side panel strip (and any other listeners).
  try {
    window.dispatchEvent(new CustomEvent('netcatty:assistant-mode', { detail: { mode } }));
  } catch {
    /* ignore */
  }
};

const PERMISSION_META: Array<{ value: AIPermissionMode; emoji: string; labelKey: string }> = [
  { value: 'auto', emoji: '🔓', labelKey: 'aiWorkbench.permissionAuto' },
  { value: 'confirm', emoji: '🛡️', labelKey: 'aiWorkbench.permissionConfirm' },
  { value: 'observer', emoji: '👁️', labelKey: 'aiWorkbench.permissionObserver' },
];

// -------------------------------------------------------------------
// Folder panel
// -------------------------------------------------------------------

const WorkbenchFolderPanel: React.FC<{
  t: Translate;
  hosts: Host[];
  sessions: TerminalSession[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  connection: AiWorkbenchConnection;
  /** 🌐 open the in-panel web viewer. */
  onBrowseWeb: () => void;
  /** Web viewer open state (null = closed). Rendered inline as a panel tab. */
  webViewer: string | null;
  /** Bumped on every chat-link open so re-clicking the same URL still activates browser tab. */
  webViewerNavSeq?: number;
  onCloseWebViewer: () => void;
  /** Inline document-preview tabs shared with the global preview bridge. */
  previewTabs: { path: string; name: string }[];
  previewActivePath: string;
  onSelectPreview: (path: string) => void;
  onClosePreview: (path: string) => void;
  onCloseAllPreviews: () => void;
  /** Open a local file: inline preview when supported, else the system app. */
  onOpenLocalPath: (fullPath: string, name?: string) => void;
  /** Download a remote file to temp and open it locally. */
  onOpenRemoteFile: (fullPath: string, name: string) => Promise<void>;
  /** Right-click a workspace file → "Add to chat" (2026-12-22 user request). */
  onAddFileToChat?: (fullPath: string, name: string) => void;
  /** ↔️ Drag-to-resize: persisted panel width and drag handlers. */
  panelWidth: number;
  panelResizing: boolean;
  onPanelResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
  onPanelResizeReset: () => void;
}> = ({ t, hosts, sessions, collapsed, onToggleCollapsed, connection, onBrowseWeb, webViewer, webViewerNavSeq = 0, onCloseWebViewer, previewTabs, previewActivePath, onSelectPreview, onClosePreview, onCloseAllPreviews, onOpenLocalPath, onOpenRemoteFile, onAddFileToChat, panelWidth, panelResizing, onPanelResizeStart, onPanelResizeReset }) => {
  const boundSession = resolveBoundSession(connection, sessions);
  // Single tab bar: folder / browser / document previews. Opening a preview
  // auto-activates its tab; closing falls back to the folder tab.
  type PanelTab = { key: string; kind: 'folder' | 'browser' | 'preview'; label: string; path?: string };
  const panelTabs: PanelTab[] = useMemo(() => [
    { key: 'folder', kind: 'folder', label: t('aiWorkbench.panelTitle') },
    ...(webViewer ? [{ key: 'browser', kind: 'browser' as const, label: '🌐' }] : []),
    ...previewTabs.map((tab) => ({ key: `preview:${tab.path}`, kind: 'preview' as const, label: `${officePreviewIconOf(tab.name)} ${tab.name}`, path: tab.path })),
  ], [webViewer, previewTabs, t]);
  const [activePanelTab, setActivePanelTab] = useState<string>('folder');
  // Follow newly opened previews/web viewer.
  useEffect(() => {
    if (previewActivePath) setActivePanelTab(`preview:${previewActivePath}`);
  }, [previewActivePath]);
  useEffect(() => {
    if (webViewer) setActivePanelTab('browser');
  }, [webViewer, webViewerNavSeq]);
  // Keep the active tab valid when its source disappears.
  useEffect(() => {
    if (panelTabs.length && !panelTabs.some((tab) => tab.key === activePanelTab)) {
      setActivePanelTab('folder');
    }
  }, [panelTabs, activePanelTab]);
  const activePreviewFile = previewTabs.find((tab) => tab.path === previewActivePath) ?? null;
  const [path, setPath] = useState('~');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  // 工作区文件右键菜单（2026-12-22）：只提供「添加到对话」，避免误触左键预览。
  const [fileContextMenu, setFileContextMenu] = useState<{ x: number; y: number; fullPath: string; name: string } | null>(null);
  useEffect(() => {
    if (!fileContextMenu) return;
    const close = () => setFileContextMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [Boolean(fileContextMenu)]);
  const [listing, setListing] = useState(false);
  // 🆕 Files that appeared in a browsed directory while the workbench was
  // connected — likely produced by the running AI task. Click opens the file.
  const [recentFiles, setRecentFiles] = useState<Array<{ key: string; path: string; name: string; remote: boolean }>>([]);
  const seenFilesRef = useRef<Map<string, Set<string>>>(new Map());
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  // Keep a ref to sessions for the polling refresh (avoids re-subscribing).
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const isRemoteConnection = connection?.kind === 'server';

  // Reset the browsed path when the bound folder changes.
  useEffect(() => {
    if (!connection) return;
    setPath(connection.kind === 'local' ? connection.path : (connection.workDir || '~'));
    setRecentFiles([]);
    seenFilesRef.current = new Map();
  }, [connection?.sessionId, connection?.kind, connection?.kind === 'server' ? connection.workDir : undefined]);

  // 用户要求（2026-12-10）：工作文件夹处必须显示服务器真实的工作目录，而不是字面量 "~"。
  // 连接就绪后主动向主进程取一次远端 cwd（getSessionPwd），写回 connection.workDir；
  // 用户之后手动选的目录会覆盖它。取不到就退回 home（不影响可用性）。
  useEffect(() => {
    if (connection?.kind !== 'server' || connection.workDir) return;
    const boundSession = resolveBoundSession(connection, sessions);
    if (!boundSession || boundSession.status !== 'connected') return;
    const sessionId = connection.sessionId;
    let cancelled = false;
    const bridge = getFolderBridge();
    void (async () => {
      let resolved: string | undefined;
      try {
        const pwd = await bridge?.getSessionPwd?.(sessionId);
        if (pwd?.success && pwd.cwd) resolved = pwd.cwd;
      } catch {
        resolved = undefined;
      }
      // getSessionPwd 在"同连接多终端通道"时会报 ambiguous（拿不到 shellPid），
      // 退一步直接在远端跑一次 pwd —— 结果一样准，且不依赖 PTY 归属推断。
      if (!resolved) {
        try {
          const exec = await bridge?.aiExec?.(sessionId, 'pwd -P 2>/dev/null || pwd');
          const line = String(exec?.stdout || '').trim().split(/\r?\n/).pop() || '';
          if (exec?.ok && line.startsWith('/')) resolved = line;
        } catch {
          resolved = undefined;
        }
      }
      const current = getAiWorkbenchState().connection;
      if (cancelled || !resolved) return;
      // 只有仍是同一会话、且用户还没选目录时才写入，避免覆盖用户的选择。
      // 注意：连接过程中可能发生重连（sessionId 变化），只要当前绑定的还是同一台
      // 服务器就允许写入 —— 工作目录属于主机，不该被易活的 sessionId 卡住。
      if (!current || current.kind !== 'server' || current.hostId !== connection.hostId || current.workDir) return;
      setAiWorkbenchConnection({ ...current, workDir: resolved });
      rememberAiWorkbenchConnectionDossier(current.sessionId, {
        kind: 'server',
        hostId: current.hostId,
        workDir: resolved,
      });
    })();
    return () => { cancelled = true; };
  }, [connection?.kind, connection?.sessionId, connection?.kind === 'server' ? connection.workDir : undefined, sessions]);

  const refreshListing = useCallback(async () => {
    const active = connectionRef.current;
    const bound = resolveBoundSession(active, sessionsRef.current);
    if (!active || !bound) return;
    const bridge = getFolderBridge();
    // Include files (foldersOnly=false): the tree shows directories and files,
    // and new files double as the "🆕 新生成文件" detector.
    const request = active.kind === 'local'
      ? bridge?.listAutocompleteLocalDir?.(path, false, '', 200)
      : bridge?.listAutocompleteRemoteDir?.(active.sessionId, path, false, '', 200);
    try {
      const result = await Promise.resolve(request);
      const next = result?.success ? (result.entries ?? []) : [];
      setEntries(next);
      // Diff against the previously seen names for this directory: brand-new
      // files are surfaced in the recent-files strip for quick inspection.
      const seen = seenFilesRef.current.get(path);
      const names = new Set(next.filter((entry) => entry.type === 'file').map((entry) => entry.name));
      if (seen) {
        const fresh = [...names].filter((name) => !seen.has(name))
          .map((name) => ({ key: `${path}/${name}`, path: `${path.endsWith('/') || path.endsWith('\\') ? path : `${path}/`}${name}`, name, remote: active.kind === 'server' }));
        if (fresh.length > 0) {
          setRecentFiles((prev) => [...fresh.filter((item) => !prev.some((p) => p.key === item.key)), ...prev].slice(0, 12));
        }
      }
      seenFilesRef.current.set(path, names);
    } catch {
      setEntries([]);
    }
  }, [path]);

  useEffect(() => {
    if (collapsed || !connection || !boundSession) return;
    setListing(true);
    void refreshListing().finally(() => setListing(false));
    // Poll while the panel is open so AI-produced files show up on their own.
    const timer = window.setInterval(() => { void refreshListing(); }, 5000);
    return () => window.clearInterval(timer);
  }, [collapsed, connection, boundSession, refreshListing]);

  const connectedLabel = useMemo(() => {
    if (!connection) return '';
    if (connection.kind === 'local') return connection.path;
    const host = hosts.find((candidate) => candidate.id === connection.hostId);
    return host?.label || host?.hostname || connection.hostId;
  }, [connection, hosts]);

  const parentOf = (current: string): string | null => {
    if (!current || current === '~' || current === '/') return null;
    const trimmed = current.replace(/[/\\]+$/, '');
    const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (idx <= 0) return current === '/' || trimmed.includes('\\') ? null : '/';
    return trimmed.slice(0, idx) || '/';
  };

  if (collapsed) {
    return (
      <div
        data-ai-workbench-panel="collapsed"
        className="flex h-full w-10 shrink-0 flex-col items-center gap-3 border-l border-border bg-secondary/60 py-2"
      >
        <button
          type="button"
          data-ai-workbench-panel-expand="true"
          onClick={onToggleCollapsed}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.expandPanel')}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          data-ai-workbench-panel-browse-web="true"
          onClick={onBrowseWeb}
          className="text-base"
          title={t('aiWorkbench.browseWeb')}
        >
          🌐
        </button>
        {connection ? (
          <div
            className="flex flex-col items-center gap-1 text-muted-foreground"
            title={connectedLabel}
          >
            {connection.kind === 'server'
              ? <Server size={14} className="ti-green" />
              : <Laptop size={14} className="ti-blue" />}
            <span className="max-w-[28px] truncate text-[10px]">{connectedLabel}</span>
          </div>
        ) : (
          <FolderOpen size={14} className="text-muted-foreground" />
        )}
      </div>
    );
  }

  return (
    <div
      data-ai-workbench-panel="expanded"
      data-ai-workbench-panel-width={panelWidth}
      className="relative flex h-full shrink-0 flex-col border-l border-border bg-secondary/40"
      style={{ width: panelWidth }}
    >
      {/* ↔️ Drag handle on the left edge: hover reveals a grip, double-click resets. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('aiWorkbench.railResize')}
        title={t('aiWorkbench.railResize')}
        data-ai-workbench-panel-resizer="true"
        className="app-no-drag group absolute left-0 top-0 z-20 flex h-full w-2 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        onPointerDown={onPanelResizeStart}
        onDoubleClick={onPanelResizeReset}
      >
        <span
          className={`pointer-events-none h-8 w-[3px] rounded-full transition-colors ${
            panelResizing ? 'bg-primary' : 'bg-border/70 group-hover:bg-primary/80'
          }`}
        />
      </div>
      {/* One tab bar for folder / browser / document previews (2026-12-07).
          Previews used to be a fixed overlay with a private tab strip that
          covered the composer; now every panel surface is a sibling tab here. */}
      <div
        className="flex items-center gap-1 border-b border-border px-1.5 py-1"
        data-ai-workbench-panel-tabs="true"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
          {panelTabs.map((tab) => {
            const active = tab.key === activePanelTab;
            return (
              <div
                key={tab.key}
                className={`group flex max-w-[150px] shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] ${
                  active ? 'bg-background font-semibold text-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted'
                }`}
                data-ai-workbench-panel-tab={tab.key}
                data-active={active ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-1"
                  onClick={() => {
                    setActivePanelTab(tab.key);
                    if (tab.kind === 'preview' && tab.path) onSelectPreview(tab.path);
                  }}
                  title={tab.label}
                >
                  {tab.kind === 'folder' && <FolderOpen size={12} className="ti-amber shrink-0" />}
                  {tab.kind === 'browser' && <span className="shrink-0">🌐</span>}
                  <span className="truncate">{tab.kind === 'folder' ? tab.label : tab.kind === 'browser' ? '' : tab.label}</span>
                </button>
                {tab.kind !== 'folder' && (
                  <button
                    type="button"
                    className="shrink-0 rounded px-0.5 text-[13px] leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
                    title="×"
                    data-ai-workbench-panel-tab-close={tab.key}
                    onClick={() => {
                      if (tab.kind === 'browser') onCloseWebViewer();
                      else if (tab.path) onClosePreview(tab.path);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          data-ai-workbench-panel-browse-web="true"
          onClick={onBrowseWeb}
          className="shrink-0 rounded p-0.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.browseWeb')}
        >
          🌐
        </button>
        <button
          type="button"
          data-ai-workbench-panel-collapse="true"
          onClick={onToggleCollapsed}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.collapsePanel')}
        >
          <ChevronRight size={14} />
        </button>
      </div>

      {activePanelTab === 'browser' && webViewer ? (
        <div className="min-h-0 flex-1" data-ai-workbench-inline-webviewer="true">
          <WebViewerPanel t={t} initialUrl={webViewer} navSeq={webViewerNavSeq} onClose={onCloseWebViewer} inline />
        </div>
      ) : activePanelTab.startsWith('preview:') && activePreviewFile ? (
        <div className="flex min-h-0 flex-1 flex-col" data-ai-workbench-inline-preview="true">
          <OfficePreviewInline
            t={t}
            file={activePreviewFile}
            onClose={() => {
              onCloseAllPreviews();
              setActivePanelTab('folder');
            }}
          />
        </div>
      ) : (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-xs">
        {connection && boundSession ? (
          <div
            data-ai-workbench-connection="connected"
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-2.5"
          >
            <div className="flex items-center gap-2 font-medium">
              {connection.kind === 'server'
                ? <Server size={14} className="ti-green" />
                : <Laptop size={14} className="ti-blue shrink-0" />}
              <span className="min-w-0 flex-1 truncate" title={connectedLabel}>{connectedLabel}</span>
              <span className="shrink-0 text-[10px] text-emerald-600">
                {boundSession.status === 'connected'
                  ? t('aiWorkbench.statusConnected')
                  : t('aiWorkbench.statusConnecting')}
              </span>
            </div>
            {connection.kind === 'local' && (
              <div className="mt-1 truncate text-[11px] text-muted-foreground">{connection.path}</div>
            )}
            {/* 连接 / 断开 / 切换入口已统一挪到输入框下方的 🗂️ 工作文件夹菜单
                （2026-12-09 用户要求），右栏只做「已连接之后的文件浏览」。 */}
            <div className="mt-1.5 text-[10.5px] text-muted-foreground">
              {t('aiWorkbench.switchFolderHint')}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border bg-background p-3 text-center" data-ai-workbench-connect="true">
            <div className="text-[11px] text-muted-foreground">🗂️ {t('aiWorkbench.composerNeedFolder')}</div>
          </div>
        )}

        {connection && boundSession && (
          <>
            {/* 🆕 Files that appeared while the AI was working — click to open. */}
            {recentFiles.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-2" data-ai-workbench-recent-files="true">
                <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-amber-600">
                  🆕 {t('aiWorkbench.recentFiles')}
                  <button
                    type="button"
                    onClick={() => setRecentFiles([])}
                    className="ml-auto rounded px-1 text-[10px] text-muted-foreground hover:text-foreground"
                    title={t('aiWorkbench.recentFilesClear')}
                  >
                    <X size={10} />
                  </button>
                </div>
                <ul className="space-y-0.5 font-mono text-[11px]">
                  {recentFiles.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        data-ai-workbench-recent-file={item.name}
                        onClick={() => {
                          setRecentFiles((prev) => prev.filter((candidate) => candidate.key !== item.key));
                          if (item.remote) void onOpenRemoteFile(item.path, item.name);
                          else onOpenLocalPath(item.path, item.name);
                        }}
                        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-muted"
                        title={item.path}
                      >
                        <span className="shrink-0">📄</span>
                        <span className="truncate">{item.name}</span>
                        <span className="ml-auto shrink-0 text-[9px] text-muted-foreground/60">{item.remote ? '⇣' : ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="min-h-0 flex-1 rounded-lg border border-border bg-background p-2" data-ai-workbench-tree="true">
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                <span className="truncate">{path}</span>
                <span className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-ai-workbench-tree-refresh="true"
                    onClick={() => { void refreshListing(); }}
                    className="rounded px-1 hover:bg-muted"
                    title={t('aiWorkbench.treeRefresh')}
                  >
                    ↻
                  </button>
                  {parentOf(path) && (
                    <button
                      type="button"
                      onClick={() => setPath(parentOf(path)!)}
                      className="rounded px-1 hover:bg-muted"
                      title={t('aiWorkbench.parentDir')}
                    >
                      <ChevronLeft size={12} className="inline" />
                      ..
                    </button>
                  )}
                </span>
              </div>
              {listing ? (
                <div className="text-[11px] text-muted-foreground">{t('aiWorkbench.listing')}</div>
              ) : entries.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">{t('aiWorkbench.emptyDir')}</div>
              ) : (
                <ul className="space-y-0.5 font-mono text-[11px]">
                  {entries.map((entry) => {
                    const isDir = entry.type !== 'file';
                    const childPath = `${path.endsWith('/') || path.endsWith('\\') ? path : `${path}/`}${entry.name}`;
                    return (
                      <li key={entry.name} data-entry-type={entry.type}>
                        <button
                          type="button"
                          data-ai-workbench-tree-entry={entry.name}
                          className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-muted"
                          onClick={() => {
                            if (isDir) {
                              setPath(childPath);
                            } else if (isRemoteConnection) {
                              void onOpenRemoteFile(childPath, entry.name);
                            } else {
                              onOpenLocalPath(childPath, entry.name);
                            }
                          }}
                          onContextMenu={(e) => {
                            if (isDir || !onAddFileToChat) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setFileContextMenu({ x: e.clientX, y: e.clientY, fullPath: childPath, name: entry.name });
                          }}
                          title={isDir ? childPath : t('aiWorkbench.openFileHint')}
                        >
                          {isDir
                            ? <Folder size={12} className="ti-amber shrink-0" />
                            : <span className="shrink-0 text-[10px]">📄</span>}
                          <span className="truncate">{entry.name}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
      )}
      {fileContextMenu && onAddFileToChat && createPortal(
        <>
          <div className="fixed inset-0 z-[999]" onClick={() => setFileContextMenu(null)} />
          <div
            role="menu"
            data-ai-workbench-file-context-menu="true"
            className="fixed z-[1000] min-w-[150px] rounded-lg border border-border bg-popover p-1 shadow-lg"
            style={{
              left: Math.max(4, Math.min(fileContextMenu.x, window.innerWidth - 170)),
              top: Math.max(4, Math.min(fileContextMenu.y, window.innerHeight - 48)),
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-ai-workbench-add-file-to-chat="true"
              onClick={() => {
                onAddFileToChat(fileContextMenu.fullPath, fileContextMenu.name);
                setFileContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-foreground hover:bg-muted"
            >
              <span className="shrink-0">💬</span>
              <span className="truncate">{t('aiWorkbench.addFileToChat')}</span>
            </button>
          </div>
        </>,
        document.body,
      )}
    </div>
  );
};

// -------------------------------------------------------------------
// Left rail: new chat / draggable sections (skill market, grouped history)
// -------------------------------------------------------------------

type RailSectionId = 'market' | 'history';
const RAIL_SECTION_ORDER_KEY = 'netcatty.aiWorkbench.railOrder';
const RAIL_HISTORY_COLLAPSED_KEY = 'netcatty.aiWorkbench.historyCollapsed';
/** 🗂️ 工作文件夹菜单里「服务器分组」的折叠状态：{ '<group>': true }。 */
const FOLDER_MENU_GROUP_COLLAPSE_KEY = 'netcatty.aiWorkbench.folderMenuGroupCollapsed';

function readFolderMenuGroupCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(FOLDER_MENU_GROUP_COLLAPSE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeFolderMenuGroupCollapsed(state: Record<string, boolean>): void {
  try {
    localStorage.setItem(FOLDER_MENU_GROUP_COLLAPSE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

/**
 * 🗂️ 工作文件夹菜单的尺寸偏好（2026-12-10 用户要求可拖动改宽）。
 * - 弹窗宽度：默认 560px（原来固定 44rem=704px，用户嫌宽）；
 * - 上下分栏：左「主机列表」占比 42%，右「目录选择」拿剩余。
 */
const AI_WORKBENCH_FOLDER_MENU_WIDTH_STORAGE_KEY = 'netcatty.aiWorkbench.folderMenuWidth';
const AI_WORKBENCH_FOLDER_MENU_SPLIT_STORAGE_KEY = 'netcatty.aiWorkbench.folderMenuSplit';
const AI_WORKBENCH_FOLDER_MENU_DEFAULT_WIDTH = 560;
const AI_WORKBENCH_FOLDER_MENU_MIN_WIDTH = 380;
const AI_WORKBENCH_FOLDER_MENU_MAX_WIDTH = 960;
const AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT = 42;
const AI_WORKBENCH_FOLDER_MENU_SPLIT_MIN = 22;
const AI_WORKBENCH_FOLDER_MENU_SPLIT_MAX = 78;
/** 估算整个菜单高度（表头 ~34 + 两栏 368 + 宽度把手 16 + 边距），用于选弹出方向。 */
const AI_WORKBENCH_FOLDER_MENU_ESTIMATED_HEIGHT = 430;

/** 至少给下拉菜单外面留出的可视余量（避免贴边溢出）。 */
const FOLDER_MENU_VIEWPORT_GUTTER = 48;

function clampFolderMenuWidth(width: number, viewportWidth?: number): number {
  let max = AI_WORKBENCH_FOLDER_MENU_MAX_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    max = Math.max(
      AI_WORKBENCH_FOLDER_MENU_MIN_WIDTH,
      Math.min(AI_WORKBENCH_FOLDER_MENU_MAX_WIDTH, Math.round(viewportWidth) - FOLDER_MENU_VIEWPORT_GUTTER),
    );
  }
  return Math.min(max, Math.max(AI_WORKBENCH_FOLDER_MENU_MIN_WIDTH, Math.round(width)));
}

function clampFolderMenuSplit(percent: number): number {
  if (!Number.isFinite(percent)) return AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT;
  return Math.min(
    AI_WORKBENCH_FOLDER_MENU_SPLIT_MAX,
    Math.max(AI_WORKBENCH_FOLDER_MENU_SPLIT_MIN, Math.round(percent)),
  );
}

/**
 * 分栏比例还要按当前弹窗宽度收一次：两栏各自至少留 200px，
 * 否则窄弹窗下拖到 78% 会把另一栏压成一条缝（截图里右侧只剩 166px）。
 */
const FOLDER_MENU_MIN_COLUMN_PX = 200;
function resolveFolderMenuSplit(percent: number, menuPx: number): number {
  if (!Number.isFinite(menuPx) || menuPx <= 0) return clampFolderMenuSplit(percent);
  const floorPct = Math.min(50, (FOLDER_MENU_MIN_COLUMN_PX / menuPx) * 100);
  return Math.min(
    Math.max(clampFolderMenuSplit(percent), floorPct),
    Math.max(floorPct, 100 - floorPct),
  );
}


function readRailSectionOrder(): RailSectionId[] {
  try {
    const raw = localStorage.getItem(RAIL_SECTION_ORDER_KEY);
    const parsed = raw ? (JSON.parse(raw) as string[]) : [];
    const valid = parsed.filter((id): id is RailSectionId => id === 'market' || id === 'history');
    return valid.length === 2 ? valid : ['market', 'history'];
  } catch {
    return ['market', 'history'];
  }
}

function writeRailSectionOrder(order: RailSectionId[]): void {
  try {
    localStorage.setItem(RAIL_SECTION_ORDER_KEY, JSON.stringify(order));
  } catch {
    /* ignore */
  }
}

function readRailHistoryCollapsed(): boolean {
  try {
    return localStorage.getItem(RAIL_HISTORY_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeRailHistoryCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(RAIL_HISTORY_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** 🌲 三级树的折叠状态：{ 'server:<key>': true, 'ws:<serverKey>::<wsKey>': true }。 */
export function readHistoryTreeCollapsed(): HistoryCollapseState {
  try {
    const raw = localStorage.getItem(HISTORY_TREE_COLLAPSE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as HistoryCollapseState) : {};
  } catch {
    return {};
  }
}

function writeHistoryTreeCollapsed(state: HistoryCollapseState): void {
  try {
    localStorage.setItem(HISTORY_TREE_COLLAPSE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

const TREE_SERVER_PREFIX = 'server:';
const TREE_WORKSPACE_PREFIX = 'ws:';

const WorkbenchLeftRail: React.FC<{
  t: Translate;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** 三级会话树：服务器 → 工作区 → 会话（2026-12-09 用户要求）。 */
  servers: HistoryServerNode[];
  activeSessionId: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onOpenSession: (sessionId: string) => void;
  onTogglePin: (sessionId: string) => void;
  onToggleFavorite: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onMoveSessionFolder: (sessionId: string, workDir: string) => void;
  getFolderCandidates: (sessionId: string) => string[];
  onOpenMarketplace: () => void;
}> = ({
  t,
  collapsed,
  onToggleCollapsed,
  servers,
  activeSessionId,
  search,
  onSearchChange,
  onOpenSession,
  onTogglePin,
  onToggleFavorite,
  onDeleteSession,
  onRenameSession,
  onMoveSessionFolder,
  getFolderCandidates,
  onOpenMarketplace,
}) => {
  const [sectionOrder, setSectionOrder] = useState<RailSectionId[]>(() => readRailSectionOrder());
  const dragIdRef = useRef<RailSectionId | null>(null);
  // 🗑️ Inline two-step delete confirm: first click arms the button (red),
  // second click within 3s deletes; anything else disarms it.
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const pendingDeleteTimerRef = useRef<number | null>(null);
  const armDeleteConfirm = (sessionId: string) => {
    setPendingDeleteId(sessionId);
    if (pendingDeleteTimerRef.current) window.clearTimeout(pendingDeleteTimerRef.current);
    pendingDeleteTimerRef.current = window.setTimeout(() => setPendingDeleteId(null), 3000);
  };
  const handleDeleteClick = (sessionId: string) => {
    if (pendingDeleteId === sessionId) {
      if (pendingDeleteTimerRef.current) window.clearTimeout(pendingDeleteTimerRef.current);
      setPendingDeleteId(null);
      onDeleteSession(sessionId);
    } else {
      armDeleteConfirm(sessionId);
    }
  };
  // 🕘 Conversation history collapsible (persisted; default expanded).
  const [historyCollapsed, setHistoryCollapsed] = useState<boolean>(() => readRailHistoryCollapsed());
  // 🌲 三级树的逐节点折叠状态（服务器 / 工作区），持久化到 localStorage。
  const [treeCollapsed, setTreeCollapsed] = useState<HistoryCollapseState>(() => readHistoryTreeCollapsed());
  const toggleTreeNode = (key: string) => {
    setTreeCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeHistoryTreeCollapsed(next);
      return next;
    });
  };
  // ✏️ Inline session rename: Enter commits, Esc / blur cancels.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const startRename = (sessionId: string, currentTitle: string) => {
    setRenamingId(sessionId);
    setRenameDraft(currentTitle);
  };
  const commitRename = () => {
    const id = renamingId;
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!id) return;
    if (title) onRenameSession(id, title);
  };
  // 📁 Inline move-session-to-folder: manual assignment wins over auto sync.
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const startMoveFolder = (sessionId: string, currentDir: string) => {
    setMovingFolderId(sessionId);
    setFolderDraft(currentDir === '~' ? '' : currentDir);
  };
  const commitMoveFolder = (sessionId: string) => {
    const dir = folderDraft.trim();
    setMovingFolderId(null);
    if (dir) onMoveSessionFolder(sessionId, dir);
  };
  // 🔄 Cross-instance chat sync toggle (editor sidebar ⇄ workbench tab).
  const [chatSyncEnabled, setChatSyncEnabled] = useChatSyncEnabled();

  // ↔️ Drag-to-resize rail. `useStoredNumber` persists lazily: width changes
  // during the drag stay in React state/DOM only, and a single write happens
  // on pointerup (no localStorage flooding at 60fps).
  const [railWidth, setRailWidth, persistRailWidth] = useStoredNumber(
    AI_WORKBENCH_RAIL_WIDTH_STORAGE_KEY,
    AI_WORKBENCH_RAIL_DEFAULT_WIDTH,
    { min: AI_WORKBENCH_RAIL_MIN_WIDTH, max: AI_WORKBENCH_RAIL_MAX_WIDTH },
  );
  const railRef = useRef<HTMLDivElement | null>(null);
  const railWidthRef = useRef(railWidth);
  railWidthRef.current = railWidth;
  const [isRailResizing, setIsRailResizing] = useState(false);

  const handleRailResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = railWidthRef.current;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    let frame = 0;
    let latestWidth = startWidth;

    setIsRailResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    if (railRef.current) railRef.current.style.willChange = 'width';

    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = clampWorkbenchRailWidth(
        startWidth + moveEvent.clientX - startX,
        window.innerWidth,
      );
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        railWidthRef.current = latestWidth;
        setRailWidth(latestWidth);
      });
    };
    const onUp = () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      const finalWidth = clampWorkbenchRailWidth(latestWidth, window.innerWidth);
      railWidthRef.current = finalWidth;
      setRailWidth(finalWidth);
      persistRailWidth(finalWidth);
      if (railRef.current) railRef.current.style.willChange = '';
      setIsRailResizing(false);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [persistRailWidth, setRailWidth]);

  // Double-click the handle → back to the original 224px width.
  const handleRailResizeReset = useCallback(() => {
    const width = AI_WORKBENCH_RAIL_DEFAULT_WIDTH;
    railWidthRef.current = width;
    setRailWidth(width);
    persistRailWidth(width);
  }, [persistRailWidth, setRailWidth]);

  const moveSection = (target: RailSectionId) => {
    const dragId = dragIdRef.current;
    if (!dragId || dragId === target) return;
    setSectionOrder((prev) => {
      const next = prev.filter((id) => id !== dragId);
      next.splice(next.indexOf(target), 0, dragId);
      writeRailSectionOrder(next);
      return next;
    });
    dragIdRef.current = null;
  };

  // Pointer-based drag reorder: press anywhere on the section's primary row,
  // move over the other section to swap, release to commit. (HTML5 drag
  // events don't fire reliably here, so we use raw pointer tracking; the
  // hidden dragId is kept in a ref because React state is not readable in
  // the same tick's async callbacks.)
  const rowDragProps = (id: RailSectionId) => ({
    onMouseDown: (event: React.MouseEvent) => {
      event.preventDefault();
      const rail = document.querySelector('[data-ai-workbench-rail="expanded"]');
      // One swap per drag: moving across the other section swaps once, then
      // this drag stops reordering (prevents oscillation while the pointer
      // keeps moving inside the target area after the DOM reflows).
      let swapped = false;
      const onMove = (moveEvent: MouseEvent) => {
        if (swapped) return;
        const sections = rail ? [...rail.querySelectorAll('[data-ai-workbench-rail-section]')] : [];
        const other = sections.find((el) => {
          const rect = el.getBoundingClientRect();
          return moveEvent.clientX >= rect.left && moveEvent.clientX <= rect.right
            && moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom;
        });
        const target = other?.getAttribute('data-ai-workbench-rail-section') as RailSectionId | null;
        if (target && target !== id) {
          swapped = true;
          setSectionOrder((prev) => {
            const next = prev.filter((candidate) => candidate !== id);
            next.splice(next.indexOf(target), 0, id);
            if (next.join() !== prev.join()) writeRailSectionOrder(next);
            return next.join() !== prev.join() ? next : prev;
          });
        }
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
  });

  const historyItemsCount = servers.reduce((sum, server) => sum + server.sessionCount, 0);
  // Shared row spec so ✨ 新对话 / 🛍️ 技能市场 / 🕘 对话历史 / 🔍 搜索框 all use
  // the same width, font size, padding and border treatment. No grip slots —
  // the market/history rows are dragged by pressing the row itself.
  const RAIL_ROW = 'flex w-full min-w-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-left';
  const newChatButton = (onClick: () => void) => (
    <button
      type="button"
      data-ai-workbench-rail-new-chat="true"
      onClick={onClick}
      className={`${RAIL_ROW} hover:bg-muted`}
    >
      ✨ {t('aiWorkbench.newChat')}
    </button>
  );

  if (collapsed) {
    return (
      <div
        data-ai-workbench-rail="collapsed"
        className="flex h-full w-10 shrink-0 flex-col items-center gap-3 border-r border-border bg-secondary/60 py-2"
      >
        <WorkbenchRobotIcon size={18} tone="color" />
        <button
          type="button"
          data-ai-workbench-rail-expand="true"
          onClick={onToggleCollapsed}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.railExpand')}
        >
          <PanelLeftOpen size={14} />
        </button>
        <button type="button" className="text-base" title={t('aiWorkbench.newChat')} onClick={() => { onToggleCollapsed(); onOpenSession('__new__'); }}>
          ✨
        </button>
        {sectionOrder.map((id) => (id === 'market' ? (
          <button
            key={id}
            type="button"
            data-ai-workbench-market-open-mini="true"
            onClick={onOpenMarketplace}
            className="text-base"
            title={t('aiWorkbench.railMarket')}
          >
            🛍️
          </button>
        ) : (
          <button key={id} type="button" className="text-base" title={t('aiWorkbench.railHistory')} onClick={onToggleCollapsed}>
            🕘
          </button>
        )))}
      </div>
    );
  }

  const historySection = (
    <div key="history" data-ai-workbench-rail-section="history">
      <div {...rowDragProps('history')} className="cursor-grab active:cursor-grabbing">
        <div className={RAIL_ROW} data-ai-workbench-rail-history-header="true">
          <span className="shrink-0">🕘 {t('aiWorkbench.railHistory')}</span>
          {historyItemsCount > 0 && <span className="ml-auto font-normal text-muted-foreground">({historyItemsCount})</span>}
          <button
            type="button"
            data-ai-workbench-rail-history-collapse="true"
            onClick={(event) => {
              event.stopPropagation();
              setHistoryCollapsed((prev) => {
                writeRailHistoryCollapsed(!prev);
                return !prev;
              });
            }}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
            title={historyCollapsed ? t('aiWorkbench.railHistoryExpand') : t('aiWorkbench.railHistoryCollapse')}
          >
            <ChevronDown size={12} className={`transition-transform ${historyCollapsed ? '-rotate-90' : ''}`} />
          </button>
        </div>
      </div>
      {!historyCollapsed && (
        <>
          <div className="mt-1 flex w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 font-medium">
            <Search size={12} className="shrink-0 text-muted-foreground" />
            <input
              data-ai-workbench-rail-search="true"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={t('aiWorkbench.searchHistory')}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/60"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X size={10} />
              </button>
            )}
          </div>
          {historyItemsCount === 0 ? (
            <div className="px-1 py-1 text-[11px] text-muted-foreground">{t('aiWorkbench.historyEmpty')}</div>
          ) : (
            /* 🌲 三级树：服务器 → 工作区（项目文件夹名）→ 会话。
               每一级都可折叠，折叠状态按 key 持久化（2026-12-09 用户要求）。 */
            servers.map((server) => {
              const serverCollapsed = !!treeCollapsed[`${TREE_SERVER_PREFIX}${server.key}`];
              return (
                <div key={server.key} data-ai-workbench-history-server={server.key}>
                  <button
                    type="button"
                    data-ai-workbench-history-server-header={server.key}
                    onClick={() => toggleTreeNode(`${TREE_SERVER_PREFIX}${server.key}`)}
                    className={`mt-1.5 flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[10.5px] hover:bg-muted ${
                      server.current ? 'text-primary' : server.reachable ? 'text-foreground/80' : 'text-muted-foreground'
                    }`}
                    title={server.groupPath ? `${server.groupPath} / ${server.label}` : server.label}
                  >
                    <ChevronDown size={10} className={`shrink-0 transition-transform ${serverCollapsed ? '-rotate-90' : ''}`} />
                    <span className="shrink-0">{server.isLocal ? '💻' : server.current ? '🟢' : server.reachable ? '🔵' : '⚪'}</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{server.label}</span>
                    <span className="shrink-0 font-normal text-muted-foreground">({server.sessionCount})</span>
                  </button>
                  {!serverCollapsed && server.workspaces.map((workspace) => {
                    const wsKey = `${TREE_WORKSPACE_PREFIX}${workspace.key}`;
                    const wsCollapsed = !!treeCollapsed[wsKey];
                    return (
                      <div key={workspace.key} data-ai-workbench-history-workspace={workspace.key} className="pl-3">
                        <button
                          type="button"
                          data-ai-workbench-history-workspace-header={workspace.key}
                          onClick={() => toggleTreeNode(wsKey)}
                          className={`flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[10.5px] hover:bg-muted ${
                            workspace.current ? 'text-primary' : 'text-muted-foreground'
                          }`}
                          title={workspace.path || workspace.label}
                        >
                          <ChevronDown size={9} className={`shrink-0 transition-transform ${wsCollapsed ? '-rotate-90' : ''}`} />
                          <span className="shrink-0">📁</span>
                          <span className="min-w-0 flex-1 truncate">{workspace.label}</span>
                          <span className="shrink-0 font-normal">({workspace.items.length})</span>
                        </button>
                        {!wsCollapsed && (
                          <ul className="space-y-0.5 pl-3">
                            {workspace.items.map(({ session, meta }) => {
                              const active = session.id === activeSessionId;
                              if (renamingId === session.id) {
                                return (
                                  <li key={session.id} className="group relative">
                                    <input
                                      autoFocus
                                      data-ai-workbench-history-rename-input={session.id}
                                      value={renameDraft}
                                      onChange={(event) => setRenameDraft(event.target.value)}
                                      onKeyDown={(event) => {
                                        if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
                                        else if (event.key === 'Escape') { event.preventDefault(); setRenamingId(null); }
                                      }}
                                      onBlur={commitRename}
                                      className="w-full rounded border border-primary/50 bg-background px-2 py-1 text-[11px] outline-none"
                                    />
                                  </li>
                                );
                              }
                              if (movingFolderId === session.id) {
                                const candidates = getFolderCandidates(session.id);
                                return (
                                  <li key={session.id} className="rounded border border-primary/30 bg-background p-1.5" data-ai-workbench-move-folder-box={session.id}>
                                    <input
                                      autoFocus
                                      data-ai-workbench-move-folder-input={session.id}
                                      value={folderDraft}
                                      onChange={(event) => setFolderDraft(event.target.value)}
                                      onKeyDown={(event) => {
                                        if (event.key === 'Enter') { event.preventDefault(); commitMoveFolder(session.id); }
                                        else if (event.key === 'Escape') { event.preventDefault(); setMovingFolderId(null); }
                                      }}
                                      placeholder={t('aiWorkbench.historyMoveFolderPlaceholder')}
                                      className="w-full rounded border border-primary/40 bg-background px-1.5 py-1 text-[11px] outline-none"
                                    />
                                    {candidates.length > 0 && (
                                      <div className="mt-1 flex flex-wrap gap-1">
                                        {candidates.slice(0, 6).map((dir) => (
                                          <button
                                            key={dir}
                                            type="button"
                                            onClick={() => { setFolderDraft(dir); }}
                                            title={dir}
                                            className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground hover:bg-primary/15"
                                          >
                                            📁 {workspaceNameOf(dir)}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                    <div className="mt-1 flex justify-end gap-1.5 text-[10px]">
                                      <button type="button" onClick={() => setMovingFolderId(null)} className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted">
                                        {t('aiWorkbench.historyMoveFolderCancel')}
                                      </button>
                                      <button type="button" data-ai-workbench-move-folder-ok={session.id} onClick={() => commitMoveFolder(session.id)} className="rounded bg-primary px-1.5 py-0.5 text-primary-foreground">
                                        {t('aiWorkbench.historyMoveFolderOk')}
                                      </button>
                                    </div>
                                  </li>
                                );
                              }
                              return (
                                <li key={session.id} className="group relative">
                                  <button
                                    type="button"
                                    data-ai-workbench-history-item={session.id}
                                    onClick={() => onOpenSession(session.id)}
                                    onDoubleClick={(event) => {
                                      event.preventDefault();
                                      startRename(session.id, session.title);
                                    }}
                                    className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-muted ${
                                      active ? 'bg-primary/10 text-primary' : workspace.connectable ? '' : 'opacity-50'
                                    }`}
                                    title={`${session.title}${t('aiWorkbench.historyRenameHint')}`}
                                  >
                                    {meta.pinned && <span className="shrink-0 text-[10px]">📌</span>}
                                    {meta.favorite && <span className="shrink-0 text-[10px]">⭐</span>}
                                    <span className="min-w-0 flex-1 truncate text-[11px]">{session.title}</span>
                                  </button>
                                  <span className="absolute right-1 top-1 hidden gap-0.5 group-hover:flex">
                                    <button
                                      type="button"
                                      data-ai-workbench-history-folder={session.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        startMoveFolder(session.id, meta.workDir || workspace.path || '');
                                      }}
                                      className="rounded bg-background p-0.5 text-muted-foreground shadow-sm hover:text-foreground"
                                      title={t('aiWorkbench.historyMoveFolder')}
                                    >
                                      📁
                                    </button>
                                    <button
                                      type="button"
                                      data-ai-workbench-history-rename={session.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        startRename(session.id, session.title);
                                      }}
                                      className="rounded bg-background p-0.5 text-muted-foreground shadow-sm hover:text-foreground"
                                      title={t('aiWorkbench.historyRename')}
                                    >
                                      ✏️
                                    </button>
                                    <button
                                      type="button"
                                      data-ai-workbench-history-pin={session.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        onTogglePin(session.id);
                                      }}
                                      className="rounded bg-background p-0.5 text-muted-foreground shadow-sm hover:text-foreground"
                                      title={meta.pinned ? t('aiWorkbench.historyUnpin') : t('aiWorkbench.historyPin')}
                                    >
                                      {meta.pinned ? <PinOff size={10} /> : <Pin size={10} />}
                                    </button>
                                    <button
                                      type="button"
                                      data-ai-workbench-history-favorite={session.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        onToggleFavorite(session.id);
                                      }}
                                      className="rounded bg-background p-0.5 text-muted-foreground shadow-sm hover:text-amber-500"
                                      title={meta.favorite ? t('aiWorkbench.historyUnfavorite') : t('aiWorkbench.historyFavorite')}
                                    >
                                      <Star size={10} className={meta.favorite ? 'fill-amber-400 text-amber-400' : ''} />
                                    </button>
                                    <button
                                      type="button"
                                      data-ai-workbench-history-delete={session.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        handleDeleteClick(session.id);
                                      }}
                                      className={`rounded bg-background p-0.5 shadow-sm ${
                                        pendingDeleteId === session.id
                                          ? 'bg-red-500 text-white hover:text-white'
                                          : 'text-muted-foreground hover:text-red-500'
                                      }`}
                                      title={pendingDeleteId === session.id ? t('aiWorkbench.historyDeleteConfirm') : t('aiWorkbench.historyDelete')}
                                    >
                                      🗑️
                                    </button>
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
          </>
        )}
    </div>
  );

  const marketSection = (
    <div key="market" data-ai-workbench-rail-section="market" {...rowDragProps('market')} className="cursor-grab active:cursor-grabbing">
      <button
        type="button"
        data-ai-workbench-market-open="true"
        onClick={onOpenMarketplace}
        className={`${RAIL_ROW} hover:bg-muted`}
      >
        🛍️ {t('aiWorkbench.railMarket')}
      </button>
    </div>
  );

  return (
    <div
      ref={railRef}
      data-ai-workbench-rail="expanded"
      data-ai-workbench-rail-width={railWidth}
      className="relative flex h-full shrink-0 flex-col border-r border-border bg-secondary/40"
      style={{ width: railWidth }}
    >
      {/* ↔️ Drag handle: hover reveals a primary-coloured grip, double-click resets. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('aiWorkbench.railResize')}
        title={t('aiWorkbench.railResize')}
        data-ai-workbench-rail-resizer="true"
        className="app-no-drag group absolute right-0 top-0 z-20 flex h-full w-2 translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        onPointerDown={handleRailResizeStart}
        onDoubleClick={handleRailResizeReset}
      >
        <span
          className={`pointer-events-none h-8 w-[3px] rounded-full transition-colors ${
            isRailResizing ? 'bg-primary' : 'bg-border/70 group-hover:bg-primary/80'
          }`}
        />
      </div>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-sm font-semibold">{t('aiWorkbench.railTitle')}</span>
        <button
          type="button"
          data-ai-workbench-rail-collapse="true"
          onClick={onToggleCollapsed}
          className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.railCollapse')}
        >
          <PanelLeftClose size={14} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 text-xs">
        {newChatButton(() => {
          onSearchChange('');
          onOpenSession('__new__');
        })}
        {sectionOrder.map((id) => (id === 'market' ? marketSection : historySection))}
        <label
          data-ai-workbench-rail-chat-sync="true"
          className="mt-auto flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
          title={t('aiWorkbench.chatSyncHint')}
        >
          <input
            type="checkbox"
            checked={chatSyncEnabled}
            onChange={(event) => setChatSyncEnabled(event.target.checked)}
            className="shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">🔄 {t('aiWorkbench.chatSync')}</span>
          <span className="shrink-0 text-[10px]">{chatSyncEnabled ? '✓' : ''}</span>
        </label>
      </div>
    </div>
  );
};

// -------------------------------------------------------------------
// Skill marketplace (bundled catalog, installs into the user skills dir)
// -------------------------------------------------------------------

const GITHUB_MARKET_CATEGORIES: Array<{ id: string; emoji: string; labelKey: string; query: string }> = [
  { id: 'hot', emoji: '🔥', labelKey: 'aiWorkbench.marketGithubCatHot', query: 'agent skills SKILL.md' },
  { id: 'devops', emoji: '🛠️', labelKey: 'aiWorkbench.marketGithubCatDevops', query: 'devops server agent skills SKILL.md' },
  { id: 'dev', emoji: '💻', labelKey: 'aiWorkbench.marketGithubCatDev', query: 'coding assistant skills SKILL.md' },
  { id: 'sec', emoji: '🔒', labelKey: 'aiWorkbench.marketGithubCatSec', query: 'security audit skills SKILL.md' },
  { id: 'doc', emoji: '📄', labelKey: 'aiWorkbench.marketGithubCatDoc', query: 'documentation writing skills SKILL.md' },
  { id: 'test', emoji: '🧪', labelKey: 'aiWorkbench.marketGithubCatTest', query: 'testing automation skills SKILL.md' },
];

// Best-effort platform inference from repo name/description keywords.
// SKILL.md format is shared by several agent CLIs; explicit mention narrows the guess.
const GITHUB_PLATFORM_KEYWORDS: Array<{ id: string; label: string; emoji: string; pattern: RegExp }> = [
  { id: 'claude', label: 'Claude Code', emoji: '🟧', pattern: /claude/i },
  { id: 'codex', label: 'Codex CLI', emoji: '🟦', pattern: /codex/i },
  { id: 'cursor', label: 'Cursor', emoji: '🟣', pattern: /cursor/i },
  { id: 'gemini', label: 'Gemini CLI', emoji: '💎', pattern: /gemini/i },
  { id: 'copilot', label: 'Copilot', emoji: '🟢', pattern: /copilot/i },
  { id: 'opencode', label: 'OpenCode', emoji: '🟤', pattern: /opencode|open\s*code/i },
];

const inferGithubPlatforms = (item: { repo: string; description?: string; title?: string }): Array<{ id: string; label: string; emoji: string }> => {
  const text = `${item.repo} ${item.title || ''} ${item.description || ''}`;
  const hits = GITHUB_PLATFORM_KEYWORDS.filter((p) => p.pattern.test(text));
  return hits.map(({ id, label, emoji }) => ({ id, label, emoji }));
};

interface WorkbenchGithubSkill {
  repo: string;
  slug: string;
  title: string;
  description: string;
  stars: number;
  language: string;
  updatedAt: string;
  htmlUrl: string;
}

function formatGithubStars(stars: number): string {
  if (stars >= 1000) return `★ ${(stars / 1000).toFixed(1)}k`;
  return `★ ${stars}`;
}

const WorkbenchMarketplace: React.FC<{
  t: Translate;
  installedSlugs: Set<string>;
  externalSkills: WorkbenchExternalSkill[];
  onInstall: (skill: WorkbenchMarketSkill) => Promise<boolean>;
  onDeleteSkill: (slug: string) => Promise<boolean>;
  onDeleteExternalSkill: (id: string) => Promise<boolean>;
  onGithubInstall: (repo: string) => Promise<{ ok: boolean; slug?: string; statusCode?: number }>;
  onClose: () => void;
}> = ({ t, installedSlugs, externalSkills, onInstall, onDeleteSkill, onDeleteExternalSkill, onGithubInstall, onClose }) => {
  const [tab, setTab] = useState<'installed' | 'bundled' | 'github'>('installed');
  const [busySlug, setBusySlug] = useState('');
  const [cat, setCat] = useState<WorkbenchMarketCategoryId>('all');
  const [deletingSlug, setDeletingSlug] = useState('');
  const [installed, setInstalled] = useState(() => new Set(installedSlugs));
  const [error, setError] = useState('');

  const handleDelete = useCallback(async (slug: string) => {
    setDeletingSlug(slug);
    setError('');
    try {
      const ok = await onDeleteSkill(slug);
      if (ok) {
        setInstalled((prev) => {
          const next = new Set(prev);
          next.delete(slug);
          return next;
        });
      } else {
        setError(t('aiWorkbench.marketplaceDeleteFailed'));
      }
    } finally {
      setDeletingSlug('');
    }
  }, [onDeleteSkill, t]);

  const handleExternalDelete = useCallback(async (id: string) => {
    setDeletingSlug(id);
    setError('');
    const ok = onDeleteExternalSkill ? await onDeleteExternalSkill(id) : false;
    if (!ok) setError(t('aiWorkbench.marketplaceDeleteFailed'));
    setDeletingSlug('');
  }, [onDeleteExternalSkill, t]);

  const catMatch = (name: string, description: string, category?: Exclude<WorkbenchMarketCategoryId, 'all'>) =>
    cat === 'all' || (category || classifyMarketSkill(name, description)) === cat;
  const catChipRow = (
    <div className="mb-3 flex flex-wrap gap-1.5" data-ai-workbench-market-cats="true">
      {WORKBENCH_MARKET_CATEGORIES.map((candidate) => (
        <button
          key={candidate.id}
          type="button"
          data-ai-workbench-market-cat={candidate.id}
          onClick={() => setCat(candidate.id)}
          className={`rounded-full px-2.5 py-1 text-[11px] transition-colors ${
            cat === candidate.id
              ? 'bg-primary text-primary-foreground'
              : 'border border-border text-muted-foreground hover:bg-muted'
          }`}
        >
          {candidate.emoji} {t(candidate.labelKey)}
        </button>
      ))}
    </div>
  );

  // GitHub tab state
  const [ghQuery, setGhQuery] = useState('');
  const [ghCategory, setGhCategory] = useState('hot');
  const [ghResults, setGhResults] = useState<WorkbenchGithubSkill[]>([]);
  const [ghLoading, setGhLoading] = useState(false);
  const [ghBusyRepo, setGhBusyRepo] = useState('');
  const [ghError, setGhError] = useState('');
  const [ghInstalledRepos, setGhInstalledRepos] = useState<Record<string, string>>(() => readGithubInstalledRepos());
  const ghSearchedRef = useRef(false);

  useEffect(() => {
    setInstalled(new Set(installedSlugs));
  }, [installedSlugs]);

  const ghSearch = useCallback(async (rawQuery: string) => {
    const bridge = getFolderBridge();
    if (!bridge?.aiUserSkillsGithubSearch) {
      setGhError(t('aiWorkbench.marketGithubFailed'));
      return;
    }
    setGhLoading(true);
    setGhError('');
    try {
      const result = await bridge.aiUserSkillsGithubSearch(rawQuery);
      if (result?.ok && Array.isArray(result.results)) {
        setGhResults(result.results);
        ghSearchedRef.current = true;
      } else {
        setGhResults([]);
        setGhError(result?.statusCode === 403 ? t('aiWorkbench.marketGithubRateLimit') : t('aiWorkbench.marketGithubFailed'));
      }
    } catch {
      setGhResults([]);
      setGhError(t('aiWorkbench.marketGithubFailed'));
    } finally {
      setGhLoading(false);
    }
  }, [t]);

  const openGithubTab = useCallback(() => {
    setTab('github');
    setError('');
    if (!ghSearchedRef.current && ghResults.length === 0) {
      const preset = GITHUB_MARKET_CATEGORIES.find((category) => category.id === 'hot');
      setGhQuery(preset?.query || '');
      void ghSearch(preset?.query || 'agent skills SKILL.md');
    }
  }, [ghResults.length, ghSearch]);

  const handleGithubInstall = useCallback(async (item: WorkbenchGithubSkill) => {
    setGhBusyRepo(item.repo);
    setGhError('');
    try {
      const result = await onGithubInstall(item.repo);
      if (result?.ok && result.slug) {
        setInstalled((prev) => new Set([...prev, result.slug as string]));
        rememberGithubInstalledRepo(item.repo, result.slug);
        setGhInstalledRepos((prev) => ({ ...prev, [item.repo]: result.slug as string }));
      } else if (result?.statusCode === 404) {
        setGhError(t('aiWorkbench.marketGithubNotFound'));
      } else if (result?.statusCode === 403) {
        setGhError(t('aiWorkbench.marketGithubRateLimit'));
      } else {
        setGhError(t('aiWorkbench.marketGithubInstallFailed'));
      }
    } catch {
      setGhError(t('aiWorkbench.marketGithubInstallFailed'));
    } finally {
      setGhBusyRepo('');
    }
  }, [onGithubInstall, t]);

  return (
    <div
      data-ai-workbench-marketplace="true"
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/40 px-6 py-8"
      onClick={onClose}
    >
      <div
        className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <span className="text-sm font-semibold">🛍️ {t('aiWorkbench.marketplaceTitle')}</span>
          <div className="ml-2 flex items-center gap-1 rounded-full bg-secondary/60 p-0.5">
            <button
              type="button"
              data-ai-workbench-market-tab="installed"
              onClick={() => { setTab('installed'); setError(''); }}
              className={`rounded-full px-3 py-1 text-[11px] ${
                tab === 'installed' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              📥 {t('aiWorkbench.marketplaceTabInstalled')}
            </button>
            <button
              type="button"
              data-ai-workbench-market-tab="bundled"
              onClick={() => { setTab('bundled'); setError(''); }}
              className={`rounded-full px-3 py-1 text-[11px] ${
                tab === 'bundled' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              📦 {t('aiWorkbench.marketplaceTabBundled')}
            </button>
            <button
              type="button"
              data-ai-workbench-market-tab="github"
              onClick={openGithubTab}
              className={`rounded-full px-3 py-1 text-[11px] ${
                tab === 'github' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              🐙 {t('aiWorkbench.marketplaceTabGithub')}
            </button>
          </div>
          <span className="text-[11px] text-muted-foreground">{t('aiWorkbench.marketplaceHint')}</span>
          <button
            type="button"
            data-ai-workbench-marketplace-close="true"
            onClick={onClose}
            className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t('aiWorkbench.marketplaceClose')}
          >
            <X size={14} />
          </button>
        </div>

        {tab === 'installed' && (() => {
          const catalogBySlug = new Map(WORKBENCH_MARKET_SKILLS.map((skill) => [skill.slug, skill]));
          const installedEntries = [...installed].map((slug) => {
            const catalog = catalogBySlug.get(slug);
            return catalog
              ? { slug, emoji: catalog.emoji, name: catalog.name, description: catalog.description }
              : { slug, emoji: '🧩', name: slug, description: ghInstalledRepos[Object.keys(ghInstalledRepos).find((repo) => ghInstalledRepos[repo] === slug) || ''] || '' };
          });
          const hasAny = installedEntries.length > 0 || externalSkills.length > 0;
          const filteredInstalled = installedEntries.filter((entry) => catMatch(entry.name, entry.description));
          const filteredExternal = externalSkills.filter((skill) => catMatch(skill.name, skill.description || ''));
          return (
            <div data-ai-workbench-market-installed="true" className="min-h-0 flex-1 overflow-y-auto p-4">
              {catChipRow}
              {!hasAny && (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  {t('aiWorkbench.marketplaceInstalledEmpty')}
                </div>
              )}
              {filteredInstalled.length > 0 && (
                <div className="mb-4">
                  <div className="mb-2 text-[11px] font-semibold text-muted-foreground">🧩 {t('aiWorkbench.marketplaceInstalledLocalTitle')}</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {filteredInstalled.map((entry) => (
                      <div key={entry.slug} data-ai-workbench-installed-skill={entry.slug} className="flex flex-col gap-1.5 rounded-xl border border-border bg-secondary/40 p-3">
                        <div className="flex items-center gap-2">
                          <span className="text-base">{entry.emoji}</span>
                          <span className="truncate text-xs font-semibold" title={entry.name}>{entry.name}</span>
                          <span className="ml-auto shrink-0 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-600">
                            {t('aiWorkbench.marketplaceInstalled')}
                          </span>
                          <button
                            type="button"
                            data-ai-workbench-installed-delete={entry.slug}
                            disabled={deletingSlug === entry.slug}
                            onClick={() => void handleDelete(entry.slug)}
                            className="rounded p-1 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50"
                            title={t('aiWorkbench.marketplaceDelete')}
                          >
                            🗑️
                          </button>
                        </div>
                        {entry.description && <div className="text-[11px] leading-snug text-muted-foreground">{entry.description}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="mb-2 text-[11px] font-semibold text-muted-foreground">
                🤖 {t('aiWorkbench.marketplaceInstalledExternalTitle')}
                {filteredExternal.length > 0 && <span className="ml-1 font-normal">({filteredExternal.length})</span>}
              </div>
              {filteredExternal.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-6 text-center text-[11px] text-muted-foreground">
                  {t('aiWorkbench.marketplaceInstalledExternalEmpty')}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredExternal.map((skill) => (
                    <div key={skill.id} data-ai-workbench-market-external-skill={skill.id} className="flex flex-col gap-1.5 rounded-xl border border-border bg-secondary/40 p-3" title={`${skill.agentName} · ${skill.description || skill.name}`}>
                      <div className="flex items-center gap-2">
                        <span className="text-base">{skill.agentIcon}</span>
                        <span className="truncate text-xs font-semibold">{skill.name}</span>
                        <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[9px] text-muted-foreground">{skill.agentName}</span>
                        <span className="ml-auto rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-600">
                          {t('aiWorkbench.marketplaceInstalled')}
                        </span>
                        <button
                          type="button"
                          data-ai-workbench-external-delete={skill.id}
                          disabled={deletingSlug === skill.id}
                          onClick={() => void handleExternalDelete(skill.id)}
                          className="rounded p-1 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50"
                          title={t('aiWorkbench.marketplaceDelete')}
                        >
                          🗑️
                        </button>
                      </div>
                      <div className="truncate text-[11px] leading-snug text-muted-foreground">{skill.description || skill.name}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {tab === 'bundled' && (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {catChipRow}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {WORKBENCH_MARKET_SKILLS.filter((skill) => catMatch(skill.name, skill.description, skill.category)).map((skill) => {
              const isInstalled = installed.has(skill.slug);
              return (
                <div
                  key={skill.slug}
                  data-ai-workbench-market-item={skill.slug}
                  className="flex flex-col gap-1.5 rounded-xl border border-border bg-secondary/40 p-3"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-base">{skill.emoji}</span>
                    <span className="text-xs font-semibold">{skill.name}</span>
                    <button
                      type="button"
                      data-ai-workbench-market-install={skill.slug}
                      disabled={isInstalled || busySlug === skill.slug}
                      onClick={async () => {
                        setBusySlug(skill.slug);
                        setError('');
                        const ok = await onInstall(skill);
                        setBusySlug('');
                        if (ok) {
                          setInstalled((prev) => new Set([...prev, skill.slug]));
                        } else {
                          setError(t('aiWorkbench.marketplaceInstallFailed'));
                        }
                      }}
                      className={`ml-auto rounded-full px-2.5 py-1 text-[11px] ${
                        isInstalled
                          ? 'bg-emerald-500/10 text-emerald-600'
                          : 'bg-primary text-primary-foreground disabled:opacity-50'
                      }`}
                    >
                      {isInstalled
                        ? t('aiWorkbench.marketplaceInstalled')
                        : busySlug === skill.slug
                          ? t('aiWorkbench.marketplaceInstalling')
                          : t('aiWorkbench.marketplaceInstall')}
                    </button>
                  </div>
                  <div className="text-[11px] leading-snug text-muted-foreground">{skill.description}</div>
                </div>
              );
            })}
            </div>
          </div>
        )}

        {tab === 'github' && (
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <div className="mb-2 flex items-center gap-2">
              <input
                data-ai-workbench-market-github-input="true"
                value={ghQuery}
                onChange={(event) => setGhQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && ghQuery.trim()) void ghSearch(ghQuery.trim());
                }}
                placeholder={t('aiWorkbench.marketGithubPlaceholder')}
                className="h-8 flex-1 rounded-lg border border-border bg-secondary/40 px-3 text-xs outline-none focus:border-primary/60"
              />
              <button
                type="button"
                data-ai-workbench-market-github-search="true"
                disabled={ghLoading || !ghQuery.trim()}
                onClick={() => void ghSearch(ghQuery.trim())}
                className="h-8 rounded-lg bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50"
              >
                🔍 {t('aiWorkbench.marketGithubSearch')}
              </button>
            </div>
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {GITHUB_MARKET_CATEGORIES.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  data-ai-workbench-market-github-cat={category.id}
                  onClick={() => {
                    setGhCategory(category.id);
                    setGhQuery(category.query);
                    void ghSearch(category.query);
                  }}
                  className={`rounded-full px-2.5 py-1 text-[11px] ${
                    ghCategory === category.id
                      ? 'bg-primary/10 text-primary'
                      : 'bg-secondary/40 text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {category.emoji} {t(category.labelKey)}
                </button>
              ))}
            </div>
            {ghResults.length > 0 && catChipRow}
            <div data-ai-workbench-market-github-list="true" className="grid min-h-0 flex-1 grid-cols-1 content-start gap-2 overflow-y-auto sm:grid-cols-2">
              {ghLoading && (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  🔄 {t('aiWorkbench.marketGithubLoading')}
                </div>
              )}
              {!ghLoading && ghResults.length === 0 && !ghError && (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  {t('aiWorkbench.marketGithubEmpty')}
                </div>
              )}
              {!ghLoading && ghResults.filter((item) => catMatch(item.title, item.description)).map((item) => {
                const isInstalled = installed.has(item.slug) || Boolean(ghInstalledRepos[item.repo]);
                return (
                  <div
                    key={item.repo}
                    data-ai-workbench-market-github-item={item.repo}
                    className="flex flex-col gap-1 rounded-xl border border-border bg-secondary/40 p-3"
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-semibold" title={item.repo}>{item.title || item.repo}</span>
                      <span className="shrink-0 text-[11px] text-amber-500">{formatGithubStars(item.stars)}</span>
                      <button
                        type="button"
                        data-ai-workbench-market-github-install={item.repo}
                        disabled={isInstalled || ghBusyRepo === item.repo}
                        onClick={() => void handleGithubInstall(item)}
                        className={`ml-auto shrink-0 rounded-full px-2.5 py-1 text-[11px] ${
                          isInstalled
                            ? 'bg-emerald-500/10 text-emerald-600'
                            : 'bg-primary text-primary-foreground disabled:opacity-50'
                        }`}
                      >
                        {isInstalled
                          ? t('aiWorkbench.marketplaceInstalled')
                          : ghBusyRepo === item.repo
                            ? t('aiWorkbench.marketplaceInstalling')
                            : t('aiWorkbench.marketplaceInstall')}
                      </button>
                    </div>
                    <div className="text-[11px] leading-snug text-muted-foreground">{item.description || item.repo}</div>
                    {(() => {
                      const platforms = inferGithubPlatforms(item);
                      const universal = {
                        id: 'universal',
                        emoji: '🧩',
                        label: t('aiWorkbench.marketGithubPlatformUniversal'),
                      };
                      const badges = platforms.length > 0
                        ? [...platforms, { id: 'guess', emoji: '❓', label: t('aiWorkbench.marketGithubPlatformGuess') }]
                        : [universal];
                      return (
                        <div data-ai-workbench-market-github-platforms={item.repo} className="flex flex-wrap items-center gap-1">
                          {badges.map((badge) => (
                            <span
                              key={badge.id}
                              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                                badge.id === 'guess'
                                  ? 'bg-muted text-muted-foreground/70'
                                  : 'bg-primary/10 text-primary'
                              }`}
                            >
                              {badge.emoji} {badge.label}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                    <div className="text-[10px] text-muted-foreground/70">
                      {item.repo}
                      {item.language ? ` · ⬢ ${item.language}` : ''}
                      {item.updatedAt ? ` · ${t('aiWorkbench.marketGithubUpdated')} ${new Date(item.updatedAt).toLocaleDateString()}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
            {ghError && <div className="pt-2 text-[11px] text-rose-500">{ghError}</div>}
          </div>
        )}
        {tab === 'bundled' && error && <div className="px-4 pb-3 text-[11px] text-rose-500">{error}</div>}
      </div>
    </div>
  );
};

// -------------------------------------------------------------------
// Welcome screen
// -------------------------------------------------------------------

/** Connected working folder — the "＋" picker is scoped to this root. */
export interface WorkspaceFolderInfo {
  rootPath: string;
  label: string;
  sessionId?: string;
  isRemote: boolean;
}

/**
 * 🗂️ 工作文件夹连接器（2026-12-09 用户要求）。
 *
 * 连接 / 断开 / 切换工作文件夹的入口从右侧面板搬到对话输入框下方：
 * 右栏只负责「已连接之后的文件浏览」，不再提供连接入口。
 * 这里同时是欢迎页与聊天页共用的唯一入口，保证两处行为一致。
 */
export const FolderConnectorMenu: React.FC<{
  t: Translate;
  hosts: Host[];
  connection: AiWorkbenchConnection;
  connectedLabel: string;
  isConnected: boolean;
  /** 全部终端会话——主机行用真实 SSH 状态显示「连接中 / 已连接」。 */
  sessions: TerminalSession[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnectServer: (host: Host) => void;
  onConnectLocal: (path: string) => void;
  onDisconnect: () => void;
  /** 当前是否已显式授予 agent 本机 Shell（隐藏本地终端）。 */
  localShellEnabled?: boolean;
  onToggleLocalShell?: () => void;
  /** 连接后自动打开右侧文件面板。 */
  onShowFiles: () => void;
  /** 服务器连接后，选择远程目录作为 AI 工作文件夹。 */
  onSelectWorkDir?: (dir: string) => void;
}> = ({ t, hosts, sessions, connection, connectedLabel, isConnected, open, onOpenChange, onConnectServer, onConnectLocal, onDisconnect, localShellEnabled = false, onToggleLocalShell, onShowFiles, onSelectWorkDir }) => {
  const [localError, setLocalError] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => readFolderMenuGroupCollapsed());
  // 远程工作文件夹选择器：null=未打开，否则为正在浏览的目录。
  const [pickerPath, setPickerPath] = useState<string | null>(null);
  const [pickerEntries, setPickerEntries] = useState<Array<{ name: string; type: string }>>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState('');
  // 列目录失败时的手动输入兜底：SSH 会话不可用时仍可直接指定工作目录。
  const [pickerManualPath, setPickerManualPath] = useState('');
  // 2026-12-10 用户要求：连接服务器时就直接选工作目录。
  // pendingHostId = 用户点了某主机、正在连接，等连接就绪后自动弹出目录选择器。
  const [pendingHostId, setPendingHostId] = useState<string | null>(null);
  // SSH 刚建连时列目录可能失败，自动重试（sessionId 就绪 != SFTP 可用）。
  const [pickerAttempt, setPickerAttempt] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const columnsRef = useRef<HTMLDivElement | null>(null);

  // ↔️ 弹窗宽度可拖（2026-12-10 用户要求）：右下角把手拖动改宽，双击复位。
  // 用 useStoredNumber 惰性持久化——拖动过程只走 React state，松手才写一次。
  const [menuWidth, setMenuWidth, persistMenuWidth] = useStoredNumber(
    AI_WORKBENCH_FOLDER_MENU_WIDTH_STORAGE_KEY,
    AI_WORKBENCH_FOLDER_MENU_DEFAULT_WIDTH,
    { min: AI_WORKBENCH_FOLDER_MENU_MIN_WIDTH, max: AI_WORKBENCH_FOLDER_MENU_MAX_WIDTH },
  );
  // ↔️ 左右分栏比例可拖：左「主机列表」占 %，右「目录选择」拿剩余。
  const [splitPercent, setSplitPercent, persistSplitPercent] = useStoredNumber(
    AI_WORKBENCH_FOLDER_MENU_SPLIT_STORAGE_KEY,
    AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT,
    { min: AI_WORKBENCH_FOLDER_MENU_SPLIT_MIN, max: AI_WORKBENCH_FOLDER_MENU_SPLIT_MAX },
  );
  const [isMenuResizing, setIsMenuResizing] = useState(false);
  const menuWidthRef = useRef(menuWidth);
  menuWidthRef.current = menuWidth;
  const splitRef = useRef(splitPercent);
  splitRef.current = splitPercent;

  // ↕️ 弹出方向（2026-12-10 用户要求「向下弹窗」）：这个菜单挂在输入框上方的
  // 工具条里，屏幕下半部分没那么多空间，硬向下会顶出窗口底部（右下角把手被
  // 页面底栏盖住，拖不动）。所以先量一次挂点上下各有多少空间，够就向下，
  // 不够再向上翻——默认场景仍是向下。
  const [placement, setPlacement] = useState<'down' | 'up'>('down');
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const anchor = wrapRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const needed = AI_WORKBENCH_FOLDER_MENU_ESTIMATED_HEIGHT;
      const below = window.innerHeight - anchor.bottom - 16;
      const above = anchor.top - 16;
      setPlacement(below >= needed || below >= above ? 'down' : 'up');
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, menuWidth, splitPercent]);

  // 渲染用的分栏比例：已按当前弹窗宽度收过，保证两栏都不会窄成一条缝。
  const effectiveSplit = resolveFolderMenuSplit(splitPercent, menuWidth);

  const beginPointerDrag = useCallback((
    event: React.PointerEvent<HTMLElement>,
    axis: 'x' | 'y',
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidth = menuWidthRef.current;
    const startSplit = splitRef.current;
    const columnsWidth = columnsRef.current?.getBoundingClientRect().width ?? 0;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    let frame = 0;
    let latestWidth = startWidth;
    let latestSplit = startSplit;
    setIsMenuResizing(true);
    document.body.style.cursor = axis === 'x' ? 'ew-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
    if (menuRef.current) menuRef.current.style.willChange = axis === 'x' ? 'width' : '';

    const onMove = (moveEvent: PointerEvent) => {
      if (axis === 'x') {
        latestWidth = clampFolderMenuWidth(startWidth + moveEvent.clientX - startX, window.innerWidth);
      } else if (columnsWidth > 0) {
        const delta = ((moveEvent.clientX - startX) / columnsWidth) * 100;
        latestSplit = resolveFolderMenuSplit(startSplit + delta, menuWidthRef.current);
      }
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (axis === 'x') {
          menuWidthRef.current = latestWidth;
          setMenuWidth(latestWidth);
        } else {
          splitRef.current = latestSplit;
          setSplitPercent(latestSplit);
        }
      });
    };
    const onUp = () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      if (axis === 'x') {
        const finalWidth = clampFolderMenuWidth(latestWidth, window.innerWidth);
        menuWidthRef.current = finalWidth;
        setMenuWidth(finalWidth);
        persistMenuWidth(finalWidth);
      } else {
        const finalSplit = resolveFolderMenuSplit(latestSplit, menuWidthRef.current);
        splitRef.current = finalSplit;
        setSplitPercent(finalSplit);
        persistSplitPercent(finalSplit);
      }
      if (menuRef.current) menuRef.current.style.willChange = '';
      setIsMenuResizing(false);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [persistMenuWidth, persistSplitPercent, setMenuWidth, setSplitPercent]);

  const resetMenuWidth = useCallback(() => {
    menuWidthRef.current = AI_WORKBENCH_FOLDER_MENU_DEFAULT_WIDTH;
    setMenuWidth(AI_WORKBENCH_FOLDER_MENU_DEFAULT_WIDTH);
    persistMenuWidth(AI_WORKBENCH_FOLDER_MENU_DEFAULT_WIDTH);
  }, [persistMenuWidth, setMenuWidth]);

  const resetSplit = useCallback(() => {
    splitRef.current = AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT;
    setSplitPercent(AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT);
    persistSplitPercent(AI_WORKBENCH_FOLDER_MENU_SPLIT_DEFAULT);
  }, [persistSplitPercent, setSplitPercent]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) onOpenChange(false);
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [open, onOpenChange]);

  const toggleGroup = (group: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [group]: !prev[group] };
      writeFolderMenuGroupCollapsed(next);
      return next;
    });
  };

  const pickLocal = async () => {
    setLocalError('');
    const bridge = getFolderBridge();
    if (!bridge?.pickLocalDirectory) {
      setLocalError(t('aiWorkbench.unsupported'));
      return;
    }
    try {
      const result = await bridge.pickLocalDirectory();
      const picked = result?.filePaths?.[0];
      if (!result?.canceled && picked) {
        onOpenChange(false);
        onConnectLocal(picked);
      }
    } catch {
      setLocalError(t('aiWorkbench.pickFailed'));
    }
  };

  // 远程目录选择器：只列文件夹，点击进子目录，支持返回上一级。
  // ready=false（连接时选目录、SSH 尚未就绪）：先只立起「连接中」占位，
  // 等主进程报 SSH ready 后再挂 pickerPath 真正列目录——否则列目录会走
  // hidden 会话的 Session not found 分支，白白重试。
  const openPicker = (ready = true) => {
    if (!onSelectWorkDir || connection?.kind !== 'server') return;
    setPickerError('');
    setPickerManualPath('');
    setPickerAttempt(0);
    setPickerWaiting(ready ? false : true);
    setPickerPath(ready ? (connection.workDir || '~') : null);
    setPickerArmed(!ready);
  };

  const pickerParent = (current: string): string | null => {
    if (!current || current === '~' || current === '/') return null;
    const trimmed = current.replace(/[/\\]+$/, '');
    const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (idx <= 0) return trimmed.includes('\\') ? null : '/';
    return trimmed.slice(0, idx) || '/';
  };

  // 列目录：先确认 SSH 真就绪再列。hidden 会话建好 ≠ PTY 已 auth，
  // 之前直接列会拿到 Session not found，用户看到红色「读取远程目录失败」。
  const [pickerWaiting, setPickerWaiting] = useState(false);
  // picker 已"立起"但还在等 SSH ready（`pickerPath` 仍为 null，界面显示的是
  // 「连接中」占位而非目录列表）。
  const [pickerArmed, setPickerArmed] = useState(false);
  // 等待预算：约 20s。超时后从「连接中」占位切换成手动输入兜底，
  // 绝不无限停在「SSH 连接中…」。
  const SSH_WAIT_TICKS = 40;
  const SSH_WAIT_INTERVAL_MS = 500;

  // A) 等待 gate：picker 已 armed 但还没有 pickerPath 时，每 500ms 问一次主进程
  //    SSH 是否就绪；就绪才挂 pickerPath 进入真正的列目录。
  useEffect(() => {
    if (!pickerArmed || connection?.kind !== 'server') return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sessionId = connection.sessionId;
    const bridge = getFolderBridge();
    let ticks = 0;
    const tick = async () => {
      if (!alive) return;
      let connected = false;
      try {
        const state = bridge?.getSessionConnectionState
          ? await bridge.getSessionConnectionState(sessionId)
          : null;
        connected = Boolean(state?.connected);
      } catch { connected = false; }
      if (!alive) return;
      if (connected) {
        setPickerArmed(false);
        setPickerWaiting(false);
        setPendingHostId(null);
        setPickerPath(connection.workDir || '~');
        return;
      }
      ticks += 1;
      if (ticks * SSH_WAIT_INTERVAL_MS >= SSH_WAIT_TICKS * SSH_WAIT_INTERVAL_MS) {
        // 超时：退出手动输入兜底，不要让用户永远看到「SSH 连接中…」。
        setPickerArmed(false);
        setPickerWaiting(false);
        setPickerError(t('aiWorkbench.workDirListFailed'));
        setPendingHostId(null);
        setPickerPath(connection.workDir || '~');
        return;
      }
      timer = setTimeout(tick, SSH_WAIT_INTERVAL_MS);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [pickerArmed, connection?.kind, connection?.sessionId, t]);

  useEffect(() => {
    if (pickerPath === null || connection?.kind !== 'server') return;
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setPickerLoading(true);
    setPickerError('');
    const bridge = getFolderBridge();
    const sessionId = connection.sessionId;
    // 走到这里说明 gate 已确认 SSH ready（arm 流程负责），第一轮可直接列；
    // 仍保留一轮轻量确认，避免 ready 后瞬间断连造成误报。
    const request = (async () => {
      let connected = true;
      if (bridge?.getSessionConnectionState) {
        try {
          const state = await bridge.getSessionConnectionState(sessionId);
          connected = Boolean(state?.connected);
        } catch { connected = false; }
      }
      if (!alive) return null;
      if (!connected) {
        setPickerWaiting(true);
        return null;
      }
      setPickerWaiting(false);
      return bridge?.listAutocompleteRemoteDir?.(sessionId, pickerPath, true, '', 300);
    })();
    Promise.resolve(request)
      .then((result) => {
        if (!alive) return;
        if (result?.success) {
          setPickerEntries((result.entries ?? []).filter((e) => e.type !== 'file'));
          setPickerAttempt(0);
          setPickerLoading(false);
        } else {
          throw new Error('list-failed');
        }
      })
      .catch(() => {
        if (!alive) return;
        setPickerWaiting(false);
        // SSH 刚建连时 SFTP 可能尚未就绪——重试几次再报错，避免「连接时选目录」误判失败。
        if (pickerAttempt < 6) {
          retryTimer = setTimeout(() => setPickerAttempt((n) => n + 1), 700);
          return;
        }
        setPickerEntries([]);
        setPickerError(t('aiWorkbench.workDirListFailed'));
        setPickerLoading(false);
      });
    return () => { alive = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [pickerPath, connection?.kind, connection?.sessionId, pickerAttempt, t]);

  // 主进程 SSH 就绪状态（按 sessionId）。
  const [connStates, setConnStates] = useState<Record<string, boolean>>({});

  // 连接就绪到 gate：用户点主机后 connection 拿到 sessionId。若 SSH 已连上就直接  // 列目录；否则保持 armed（显示「SSH 连接中…」），由 gate effect 探测到就绪后
  // 才挂 pickerPath。标记 pendingHostId 现在完成于此或 gate，保留用于行内状态。
  useEffect(() => {
    if (!pendingHostId) return;
    if (connection?.kind === 'server' && connection.hostId === pendingHostId && connection.sessionId) {
      const live = connStates?.[connection.sessionId] === true;
      setPickerError('');
      setPickerManualPath('');
      setPickerAttempt(0);
      if (live) {
        setPickerArmed(false);
        setPickerWaiting(false);
        setPickerPath(connection.workDir || '~');
      } else {
        setPickerArmed(true);
        setPickerWaiting(true);
        setPickerPath(null);
      }
    }
  }, [pendingHostId, connection?.kind, connection?.sessionId, connection?.kind === 'server' ? connection.hostId : undefined, connection?.kind === 'server' ? connection.workDir : undefined, connStates]);

  // 主机行状态轮询：主进程问「这个 session 的 SSH 到底连上没有」。
  // 只在菜单打开且有 pending / 当前连接时轮询，避免空转。
  const probedSessions = useMemo(() => {
    const ids = new Set<string>();
    if (pendingHostId) {
      // pending 时还没有 sessionId 命中，用 connection 兜底（连接建立后才有值）
      if (connection?.kind === 'server' && connection.hostId === pendingHostId) ids.add(connection.sessionId);
    }
    if (connection?.kind === 'server' && connection.sessionId) ids.add(connection.sessionId);
    return [...ids];
  }, [pendingHostId, connection?.kind, connection?.sessionId]);

  useEffect(() => {
    if (!open || probedSessions.length === 0) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bridge = getFolderBridge();
    const tick = async () => {
      const next: Record<string, boolean> = {};
      for (const sessionId of probedSessions) {
        try {
          const state = bridge?.getSessionConnectionState
            ? await bridge.getSessionConnectionState(sessionId)
            : null;
          next[sessionId] = Boolean(state?.connected);
        } catch {
          next[sessionId] = false;
        }
      }
      if (!alive) return;
      setConnStates(next);
      // 已连上的不再轮询；还有没连上的就 800ms 后再问。
      if (Object.values(next).some((value) => !value)) timer = setTimeout(tick, 800);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [open, probedSessions.join('|')]);

  // 连接失败/超时兜底：30s 内没连上目标主机就清掉「连接中」。
  // 与列目录的等待预算一致——hidden 会话的 PTY 可能因面板隐藏而启动很慢，
  // 过早清掉会让用户以为「点连接没反应」。
  useEffect(() => {
    if (!pendingHostId) return;
    const timer = setTimeout(() => setPendingHostId(null), 30000);
    return () => clearTimeout(timer);
  }, [pendingHostId]);

  const groupedHosts = useMemo(() => buildFolderMenuGroups(hosts), [hosts]);

  // 布局用「是否已有连接的服务器/本地文件夹」判定，比上层 isConnected 更宽松：
  // isConnected 依赖 sessions 里存在对应会话，而 hidden 会话在刷新/恢复路径下
  // 可能还没进 sessions（此时主进程已连上，主机行也显示 🟢 /root）。
  // 若仍用 isConnected，会出现「主机显示已连接但菜单是单栏、左侧空一片」的错位。
  const hasConnectionContext = isConnected
    || Boolean(connection && connection.sessionId && connStates[connection.sessionId] === true);

  return (
    <div className="relative shrink-0" ref={wrapRef} data-ai-workbench-folder-connector="true">
      <button
        type="button"
        data-ai-workbench-folder-chip="true"
        onClick={() => onOpenChange(!open)}
        className={`flex min-w-0 max-w-[300px] items-center gap-1.5 ${hasConnectionContext ? 'text-muted-foreground hover:text-foreground' : 'text-amber-600 hover:text-amber-700'}`}
        title={hasConnectionContext ? connectedLabel : t('aiWorkbench.connectServer')}
      >
        <span className="shrink-0">🗂️</span>
        <span className="shrink-0">{t('aiWorkbench.contextFolder')}</span>
        <span className="min-w-0 truncate font-medium">{hasConnectionContext ? connectedLabel : t('aiWorkbench.notConnected')}</span>
        <span className="shrink-0">▾</span>
      </button>
      {open && (
        <div
          data-ai-workbench-folder-menu="true"
          data-layout="two-column"
          data-menu-direction={placement}
          ref={menuRef}
          style={{ width: `${menuWidth}px` }}
          className={`absolute left-0 z-40 flex max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-lg ${
            placement === 'down' ? 'top-full mt-2' : 'bottom-full mb-2'
          }`}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
            <span className="shrink-0">🗂️</span>
            <span className="min-w-0 flex-1 truncate">{t('aiWorkbench.contextFolder')}</span>
            {hasConnectionContext && (
              <span className="shrink-0 text-[10px] text-muted-foreground/60 tabular-nums" title={t('aiWorkbench.folderMenuSplitHint')}>
                ⇔ {100 - Math.round(effectiveSplit)}% · {Math.round(effectiveSplit)}%
              </span>
            )}
          </div>
          {/* 左右两栏（2026-12-10 用户要求）：左=连接入口+主机列表，右=当前连接+远程目录选择。
              两栏之间是可拖动分隔条（改分栏宽度），菜单右下角把手拖动改弹窗宽度。 */}
          <div
            data-ai-workbench-folder-columns="true"
            ref={columnsRef}
            style={hasConnectionContext
              ? { gridTemplateColumns: `minmax(0, ${effectiveSplit}fr) minmax(0, ${100 - effectiveSplit}fr)` }
              : undefined}
            className={`relative grid min-h-0 ${hasConnectionContext ? 'h-[23rem]' : 'max-h-[21rem] grid-cols-1'}`}
          >
          {/* 左=连接入口+主机列表，右=当前连接+远程目录选择（2026-12-10 用户要求把选目录窗口放右边）。
              DOM 顺序保持「左栏块在前」，视觉顺序用 order 对调，避免搬动大段 JSX。 */}
          <div data-ai-workbench-folder-left="true" className="order-2 flex min-w-0 flex-col">
          {hasConnectionContext && (
            <div data-ai-workbench-folder-current-wrap="true" className="flex min-h-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2 text-[11px]" data-ai-workbench-folder-current="true">
                <span className="shrink-0">{connection?.kind === 'local' ? '💻' : '🖥️'}</span>
                <span className="min-w-0 flex-1 truncate" title={connectedLabel}>{connectedLabel}</span>
                <button
                  type="button"
                  data-ai-workbench-folder-show-files="true"
                  onClick={() => { onOpenChange(false); onShowFiles(); }}
                  className="shrink-0 rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                >
                  📂 {t('aiWorkbench.panelTitle')}
                </button>
                <button
                  type="button"
                  data-ai-workbench-disconnect="true"
                  onClick={() => { onOpenChange(false); onDisconnect(); }}
                  className="shrink-0 rounded px-1.5 py-0.5 text-destructive hover:bg-destructive/10"
                >
                  ⏏️ {t('aiWorkbench.disconnect')}
                </button>
              </div>
              {connection?.kind === 'server' && onSelectWorkDir && pickerPath === null && (
                <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-[10.5px]" data-ai-workbench-workdir-row="true">
                  <span className="shrink-0">🎯</span>
                  <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.workDir')}</span>
                  <span className="min-w-0 flex-1 truncate font-medium" title={connection.workDir || '~'}>{connection.workDir || '~'}</span>
                  <button
                    type="button"
                    data-ai-workbench-pick-workdir="true"
                    onClick={() => openPicker(true)}
                    className="shrink-0 rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
                  >
                    ✏️ {t('aiWorkbench.changeWorkDir')}
                  </button>
                </div>
              )}
              {connection?.kind === 'server' && pickerPath === null && pickerArmed && (
                // 「连接时选目录」：SSH 还没就绪，先只显示连接中占位。
                // 就绪后由 gate 挂上 pickerPath，切换成真正的目录列表。
                <div className="border-b border-border bg-background px-2 py-1.5" data-ai-workbench-workdir-picker="true">
                  <div className="mb-1 flex items-center gap-1.5 px-1 text-[10.5px] font-medium text-primary" data-ai-workbench-workdir-picker-title="true">
                    <span className="shrink-0">🎯</span>
                    <span className="min-w-0 truncate">{t('aiWorkbench.selectWorkDirTitle')}</span>
                    <button
                      type="button"
                      data-ai-workbench-workdir-close="true"
                      onClick={() => { setPickerArmed(false); setPickerWaiting(false); setPendingHostId(null); }}
                      className="ml-auto shrink-0 rounded px-1 hover:bg-muted"
                      title={t('aiWorkbench.cancel')}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 px-1 py-1 text-[10.5px] text-muted-foreground" data-ai-workbench-workdir-waiting="ssh">
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
                    <span className="min-w-0 truncate">{t('aiWorkbench.sshConnecting')}</span>
                  </div>
                </div>
              )}
              {connection?.kind === 'server' && pickerPath !== null && (
                <div className="flex min-h-0 flex-1 flex-col border-b border-border bg-background px-2 py-1.5" data-ai-workbench-workdir-picker="true">
                  <div className="mb-1 flex shrink-0 items-center gap-1.5 px-1 text-[10.5px] font-medium text-primary" data-ai-workbench-workdir-picker-title="true">
                    <span className="shrink-0">🎯</span>
                    <span className="min-w-0 truncate">{t('aiWorkbench.selectWorkDirTitle')}</span>
                  </div>
                  <div className="mb-1 flex shrink-0 items-center gap-1.5 text-[10.5px]">
                    <button
                      type="button"
                      data-ai-workbench-workdir-up="true"
                      disabled={pickerParent(pickerPath) === null}
                      onClick={() => { const p = pickerParent(pickerPath); if (p) setPickerPath(p); }}
                      className="shrink-0 rounded px-1 hover:bg-muted disabled:opacity-40"
                      title={t('aiWorkbench.parentDir')}
                    >
                      ← ..
                    </button>
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={pickerPath}>{pickerPath}</span>
                    <button
                      type="button"
                      data-ai-workbench-workdir-close="true"
                      onClick={() => setPickerPath(null)}
                      className="shrink-0 rounded px-1 hover:bg-muted"
                    >
                      ✕
                    </button>
                  </div>
                  {pickerLoading ? (
                    <div className="flex items-center gap-1.5 px-1 py-1 text-[10.5px] text-muted-foreground" data-ai-workbench-workdir-waiting={pickerWaiting ? 'ssh' : 'list'}>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${pickerWaiting ? 'animate-pulse bg-amber-500' : 'bg-primary'}`} />
                      <span className="min-w-0 truncate">{pickerWaiting ? t('aiWorkbench.sshConnecting') : t('aiWorkbench.listing')}</span>
                    </div>
                  ) : pickerError ? (
                    <>
                      <div className="px-1 py-1 text-[10.5px] text-rose-500">{pickerError}</div>
                      <input
                        type="text"
                        data-ai-workbench-workdir-manual="true"
                        value={pickerManualPath}
                        onChange={(e) => setPickerManualPath(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && pickerManualPath.trim()) {
                            onSelectWorkDir?.(pickerManualPath.trim());
                            setPickerPath(null);
                            onOpenChange(false);
                          }
                        }}
                        placeholder={t('aiWorkbench.workDirManualPlaceholder')}
                        className="mt-1 w-full rounded border border-border bg-background px-2 py-1 font-mono text-[10.5px] outline-none focus:border-primary/50"
                      />
                    </>
                  ) : pickerEntries.length === 0 ? (
                    <div className="px-1 py-1 text-[10.5px] text-muted-foreground">{t('aiWorkbench.emptyDir')}</div>
                  ) : (
                    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto font-mono text-[10.5px]">
                      {pickerEntries.map((entry) => {
                        const child = `${pickerPath.endsWith('/') ? pickerPath : `${pickerPath}/`}${entry.name}`;
                        return (
                          <button
                            key={entry.name}
                            type="button"
                            data-ai-workbench-workdir-entry={entry.name}
                            onClick={() => setPickerPath(child)}
                            className="flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left hover:bg-muted"
                            title={child}
                          >
                            <span className="shrink-0">📁</span>
                            <span className="truncate">{entry.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <button
                    type="button"
                    data-ai-workbench-workdir-confirm="true"
                    onClick={() => { onSelectWorkDir?.((pickerManualPath.trim() || pickerPath)); setPickerPath(null); onOpenChange(false); }}
                    className="sticky bottom-0 z-10 mt-1.5 w-full shrink-0 rounded-lg border border-primary/40 bg-primary/5 py-1 text-[10.5px] font-medium text-primary backdrop-blur hover:bg-primary/10"
                  >
                    ✅ {t('aiWorkbench.useThisWorkDir')}
                  </button>
                </div>
              )}
            </div>
          )}
          </div>
          {/* ↔️ 分栏拖动条：拖动改左右宽度，双击复位。视觉上落在两栏之间
              （右栏 border-r 已充当分隔线，这里只叠一条可命中的把手）。 */}
          {hasConnectionContext && (
            <div
              data-ai-workbench-folder-splitter="true"
              role="separator"
              aria-orientation="vertical"
              title={t('aiWorkbench.folderMenuSplitHint')}
              onPointerDown={(event) => beginPointerDrag(event, 'y')}
              onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); resetSplit(); }}
              className="group absolute bottom-0 top-0 z-20 flex w-2 cursor-col-resize items-center justify-center hover:bg-primary/10"
              style={{ left: `calc(${effectiveSplit}% - 4px)` }}
            >
              <span className="h-6 w-[3px] rounded-full bg-border transition-colors group-hover:bg-primary/60" />
            </div>
          )}
          {/* 单栏（未连接）时必须给本栏一个确定高度上限 + min-h-0：columns 只有
              max-h-[21rem]（grid 行 auto，item 默认 min-height:auto 会被内容撑破），
              若 right 不限高，hostlist 的 flex-1 会拿到内容全高、clientH==scrollH
              不产生滚动条，最终被外层 overflow-hidden 硬裁 → 用户「无法向下滑动」。
              双栏时 columns 已是 h-[23rem] 固定高度，right 不能加 max-h（会覆盖 23rem）。 */}
          <div data-ai-workbench-folder-right="true" className={`order-1 flex min-w-0 flex-col border-r border-border ${hasConnectionContext ? '' : 'max-h-[21rem] min-h-0'}`}>
          {/* 同一层级并排的两个连接入口（2026-12-10 用户要求）：
              「连接服务器」与「连接本地文件夹」不再上下分栏、不再夹着主机列表。 */}
          <div className="grid grid-cols-2 gap-2 border-b border-border p-2" data-ai-workbench-connect-actions="true">
            <button
              type="button"
              data-ai-workbench-connect-server-tab="true"
              onClick={() => {
                // 服务器入口：主机列表已常驻展示，点击时展开全部折叠分组，
                // 避免「点了没反应」的错觉。
                if (Object.keys(collapsedGroups).length) {
                  setCollapsedGroups({});
                  writeFolderMenuGroupCollapsed({});
                }
              }}
              className="flex min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border px-2 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              <span className="shrink-0">🖥️</span>
              <span className="min-w-0 truncate">{t('aiWorkbench.connectServer')}</span>
            </button>
            <button
              type="button"
              data-ai-workbench-pick-local="true"
              onClick={() => { void pickLocal(); }}
              className="flex min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border px-2 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
              title={t('aiWorkbench.connectLocal')}
            >
              <span className="shrink-0">💻</span>
              <span className="min-w-0 truncate">{t('aiWorkbench.connectLocal')}</span>
            </button>
          </div>
          {onToggleLocalShell && (
            <>
              <button
                type="button"
                data-ai-workbench-toggle-local-shell="true"
                data-enabled={localShellEnabled ? 'true' : 'false'}
                onClick={onToggleLocalShell}
                className={`mx-2 mt-2 flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition-colors ${
                  localShellEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/15'
                    : 'border-border text-foreground hover:border-primary/40 hover:bg-primary/5'
                }`}
                title={localShellEnabled ? t('aiWorkbench.disableLocalShellHint') : t('aiWorkbench.enableLocalShellHint')}
              >
                <span className="shrink-0">{localShellEnabled ? '🛡️' : '💻'}</span>
                <span className="min-w-0 truncate">
                  {localShellEnabled ? t('aiWorkbench.disableLocalShell') : t('aiWorkbench.enableLocalShell')}
                </span>
              </button>
              {localShellEnabled && (
                <div className="px-3 py-1 text-[10px] leading-snug text-muted-foreground" data-ai-workbench-local-shell-hint="true">
                  {t('aiWorkbench.localShellGrantedHint')}
                </div>
              )}
            </>
          )}
          {localError && <div className="px-3 py-1 text-[10.5px] text-rose-500">{localError}</div>}
          {pendingHostId && (
            <div className="flex items-center gap-1.5 border-b border-border bg-primary/5 px-3 py-1.5 text-[10.5px] text-primary" data-ai-workbench-connect-picking="true">
              <span className="shrink-0">⏳</span>
              <span className="min-w-0 flex-1 truncate">
                {t('aiWorkbench.connectPickWorkDirHint')}
              </span>
              <button
                type="button"
                data-ai-workbench-connect-pick-cancel="true"
                onClick={() => setPendingHostId(null)}
                className="shrink-0 rounded px-1 hover:bg-muted"
                title={t('aiWorkbench.cancel')}
              >
                ✕
              </button>
            </div>
          )}
          {/* 右栏主机列表：左右布局下与左栏目录列表等高，两栏共用同一可视高度 */}
          <div className="min-h-0 flex-1 overflow-y-auto py-1" data-ai-workbench-host-list="true">
            {groupedHosts.length === 0 && (
              <div className="px-3 py-1 text-[11px] text-muted-foreground">{t('aiWorkbench.pickHost')}</div>
            )}
            {groupedHosts.map((bucket) => {
              const groupKey = bucket.group || '__none__';
              const isCollapsed = isFolderMenuGroupCollapsed(collapsedGroups, bucket.group);
              const collapsible = bucket.collapsible;
              return (
                <div key={groupKey} data-ai-workbench-folder-group={groupKey}>
                  {collapsible && (
                    <button
                      type="button"
                      data-ai-workbench-folder-group-header={groupKey}
                      data-collapsed={isCollapsed ? 'true' : 'false'}
                      onClick={() => toggleGroup(bucket.group)}
                      className="flex w-full items-center gap-1.5 px-2.5 py-1 text-left text-[10.5px] font-medium text-muted-foreground hover:bg-muted/60"
                      title={bucket.group}
                    >
                      <span className="shrink-0 text-[9px] text-muted-foreground/70">{isCollapsed ? '▶' : '▼'}</span>
                      <span className="shrink-0">📁</span>
                      <span className="min-w-0 flex-1 truncate">{bucket.group}</span>
                      <span className="shrink-0 text-[9.5px] text-muted-foreground/60">{bucket.hosts.length}</span>
                    </button>
                  )}
                  {!isCollapsed && bucket.hosts.map((host) => {
                    const isCurrent = connection?.kind === 'server' && connection.hostId === host.id;
                    // 状态色：仅当「这个主机的会话」真正连上才算已连接（connection 只记 sessionId，
                    // SSH PTY 由 TerminalPane 异步建立，连接中要如实显示）。
                    const liveSession = sessions.find((candidate) => candidate.id === (isCurrent ? connection?.sessionId : undefined));
                    // 已连接以「主进程 SSH 真就绪」为准（connStates），renderer 的
                    // session.status 只作早期兜底——hidden 会话建好但 PTY 未 auth 时会误判。
                    const isLive = isCurrent
                      && (connStates[connection?.sessionId ?? ''] === true
                        || (liveSession?.status === 'connected' && connStates[connection?.sessionId ?? ''] !== false));
                    const isPending = pendingHostId === host.id && !isLive;
                    // 「连接中」= 已发起连接但主进程还没报 SSH 就绪（点了连接/点了行）。
                    const isProgressing = pendingHostId === host.id && !isLive;
                    const statusDot = isProgressing ? '🟡' : isLive ? '🟢' : '🔵';
                    const statusText = isProgressing
                      ? `${t('aiWorkbench.connecting')}…`
                      : isLive
                        ? `${t('aiWorkbench.workDir')} ${connection?.kind === 'server' ? (connection.workDir || '~') : '~'}`
                        : '';
                    return (
                      <div
                        key={host.id}
                        data-ai-workbench-folder-host={host.id}
                        onClick={() => {
                          // 连接时直接选工作目录：保持菜单打开，标记待办主机并连接，
                          // 连接就绪后 effect 才会弹出远程目录选择器（选好后即完成）。
                          if (onSelectWorkDir) {
                            // 只有「主进程已确认 SSH 就绪」才直接列目录；
                            // 否则一律先挂「连接中」占位（armed），等 gate 探测到
                            // 就绪再切换成目录列表。绝不在未就绪时调 listdir——
                            // hidden 会话 PTY 尚未 auth，必然 Session not found。
                            if (isLive) {
                              openPicker(true);
                            } else if (isCurrent) {
                              // 已有 session 但还没连上：不重建连接，直接进入等待态。
                              openPicker(false);
                            } else {
                              setPendingHostId(host.id);
                              setPickerError('');
                              setPickerManualPath('');
                              setPickerAttempt(0);
                              setPickerEntries([]);
                              setPickerArmed(true);
                              setPickerWaiting(true);
                              onConnectServer(host);
                            }
                          } else {
                            onOpenChange(false);
                            onConnectServer(host);
                          }
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2 py-1.5 pl-7 pr-2 text-left text-[11px] hover:bg-muted ${isLive ? 'text-primary' : ''}`}
                        title={`${host.username}@${host.hostname}`}
                      >
                        <span className="shrink-0" data-ai-workbench-host-status-dot={statusDot}>{statusDot}</span>
                        <span className="min-w-0 flex-1 truncate">{hostDisplayLabel(host, host.id)}</span>
                        {statusText && (
                          <span
                            data-ai-workbench-host-status={isLive ? 'connected' : 'connecting'}
                            className={`max-w-[8.5rem] shrink-0 truncate text-[10px] ${isLive ? 'text-emerald-600' : 'text-amber-600'}`}
                            title={statusText}
                          >
                            {statusText}
                          </span>
                        )}
                        {isLive ? (
                          <span className="shrink-0 text-emerald-600" data-ai-workbench-host-connected="true" title={t('aiWorkbench.sshConnected')}>✓</span>
                        ) : (
                          <button
                            type="button"
                            data-ai-workbench-host-connect={host.id}
                            data-connecting={isProgressing ? 'true' : 'false'}
                            disabled={isProgressing}
                            title={isProgressing ? t('aiWorkbench.sshConnecting') : t('aiWorkbench.connect')}
                            aria-label={isProgressing ? t('aiWorkbench.connecting') : t('aiWorkbench.connect')}
                            onClick={(event) => {
                              // 行本身点击=选目录；这个按钮=明确发起连接（不改变行语义）。
                              event.stopPropagation();
                              setPickerPath(null);
                              setPickerError('');
                              setPickerManualPath('');
                              setPickerAttempt(0);
                              setPickerEntries([]);
                              if (onSelectWorkDir) {
                                // 连接与选目录一体：先挂「连接中」占位，等 SSH 就绪再列目录。
                                setPendingHostId(host.id);
                                setPickerArmed(true);
                                setPickerWaiting(true);
                              }
                              onConnectServer(host);
                            }}
                            className={`flex shrink-0 items-center gap-1 rounded-full border px-2 py-[1px] text-[10px] font-medium transition-colors ${
                              isProgressing
                                ? 'cursor-default border-amber-400/60 bg-amber-50 text-amber-600 dark:bg-amber-500/10'
                                : 'border-primary/40 bg-primary/5 text-primary hover:border-primary hover:bg-primary/10'
                            }`}
                          >
                            {isProgressing ? (
                              <span className="h-2 w-2 shrink-0 animate-spin rounded-full border-[1.5px] border-amber-500 border-t-transparent" />
                            ) : (
                              <Plug size={10} className="shrink-0" />
                            )}
                            <span>{isProgressing ? t('aiWorkbench.connecting') : t('aiWorkbench.connect')}</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          </div>
          </div>
          {/* ↔️ 右下角宽度把手：拖动改弹窗宽度，双击复位到默认宽度。
              底色必须不透明（2026-12-22 用户要求）：半透明 bg-muted/30 会让下方主机行透出来，像边框被穿透。 */}
          <div
            data-ai-workbench-folder-resizer="true"
            role="separator"
            aria-orientation="horizontal"
            title={t('aiWorkbench.folderMenuResizeHint')}
            onPointerDown={(event) => beginPointerDrag(event, 'x')}
            onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); resetMenuWidth(); }}
            data-resizing={isMenuResizing ? 'true' : 'false'}
            className="relative z-30 flex h-4 shrink-0 cursor-ew-resize items-center justify-end gap-1 border-t border-border bg-muted px-2 text-[9px] text-muted-foreground/60 hover:bg-accent hover:text-primary"
          >
            <span className="tabular-nums">{menuWidth}px</span>
            <span className="leading-none tracking-tighter">⋰⋰</span>
          </div>
        </div>
      )}
    </div>
  );
};


// -------------------------------------------------------------------

const WorkbenchWelcome: React.FC<{
  t: Translate;
  connectedLabel: string;
  isConnected: boolean;
  mode: AiAssistantMode;
  onModeChange: (mode: AiAssistantMode) => void;
  permissionMode: AIPermissionMode;
  onPermissionChange: (mode: AIPermissionMode) => void;
  onOpenFolderPanel: () => void;
  /** 🗂️ 输入框下方的唯一连接入口（连接 / 断开 / 切换工作文件夹）。 */
  hosts: Host[];
  /** 全部终端会话：主机行需按真实 SSH 状态显示「连接中 / 已连接」。 */
  sessions: TerminalSession[];
  connection: AiWorkbenchConnection;
  onConnectServer: (host: Host) => void;
  onConnectLocal: (path: string) => void;
  onDisconnect: () => void;
  localShellEnabled?: boolean;
  onToggleLocalShell?: () => void;
  /** 🗂️ 服务器连接后选择远程工作文件夹。 */
  onSelectWorkDir: (dir: string) => void;
  /** Connected working folder — the "＋" picker lists files under this root. */
  workspaceFolder?: WorkspaceFolderInfo | null;
  onSend: (text: string) => void;
  modelLabel: string;
  modelProviders: ProviderConfig[];
  modelPresets: AgentModelPreset[];
  modelPrefsScope: string;
  selectedProviderId?: string;
  selectedModelId?: string;
  onProviderModelSelect: (providerId: string, modelId: string, contextWindow?: number) => void;
  onModelSelect: (modelId: string) => void;
  currentAgentId: string;
  agentLabel: string;
  agentOptions: Array<{ id: string; name: string; builtin: boolean; icon?: string; command?: string }>;
  /** Full external agent configs — needed to list the host's model presets. */
  externalAgents: ExternalAgentConfig[];
  onAgentSelect: (agentId: string) => void;
  /** Provider configs + active model — the model config panel uses them to
   *  offer real model choices for the built-in Catty agent. */
  providers: ProviderConfig[];
  activeModelId?: string;
  /** True when the workbench's active agent is Catty (provider-backed models). */
  isCattyWorkbench: boolean;
}> = ({
  t,
  connectedLabel,
  isConnected,
  mode,
  onModeChange,
  permissionMode,
  onPermissionChange,
  onOpenFolderPanel,
  hosts,
  sessions,
  connection,
  onConnectServer,
  onConnectLocal,
  onDisconnect,
  localShellEnabled = false,
  onToggleLocalShell,
  onSelectWorkDir,
  workspaceFolder,
  onSend,
  modelLabel,
  modelProviders,
  modelPresets,
  modelPrefsScope,
  selectedProviderId,
  selectedModelId,
  onProviderModelSelect,
  onModelSelect,
  currentAgentId,
  agentLabel,
  agentOptions,
  externalAgents,
  onAgentSelect,
  providers,
  activeModelId,
  isCattyWorkbench,
}) => {
  const { detectedIds } = useAgentDetection();
  const [draft, setDraft] = useState('');
  const contextSubmitBusyRef = useRef(false);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionMirrorRef = useRef<HTMLDivElement | null>(null);
  const [isComposingMention, setIsComposingMention] = useState(false);
  // Files picked via the @ menu. The token shown after @ is the basename; the
  // full path is kept here so submit can rebuild workspace-relative context.
  const [fileMentions, setFileMentions] = useState<FileMentionLike[]>([]);
  // 2026-12-25：@收藏模型 —— 与 IDE 侧栏 / 监督控制台同一份 pinned 收藏与
  // 同一套 provider 目录显示名，所以工作台的 @ 菜单也能按模型名协作。
  // Use useState + subscribe (like ChatInput), NOT useSyncExternalStore with a
  // getSnapshot that returns a freshly-parsed array on every call (infinite loop).
  const [favoritePinned, setFavoritePinned] = useState<ComposerModelPrefEntry[]>(
    () => readComposerModelPrefs(modelPrefsScope).pinned,
  );
  useEffect(() => {
    setFavoritePinned(readComposerModelPrefs(modelPrefsScope).pinned);
    return subscribeComposerModelPrefs(() => {
      setFavoritePinned(readComposerModelPrefs(modelPrefsScope).pinned);
    });
  }, [modelPrefsScope]);
  const providerModelNames = useProviderModelNames(modelProviders);
  const favoriteModels = useMemo<FavoriteModelEntry[]>(() => {
    const modelPool = isCattyWorkbench
      ? modelProviders.filter((p) => !!p.defaultModel).map((p) => ({
        modelId: String(p.defaultModel),
        label: String(p.defaultModel),
        vendor: p.name,
        backend: { kind: 'provider' as const, providerId: p.id },
      }))
      : modelPresets.map((preset) => ({
        modelId: preset.id,
        label: preset.name || preset.id,
        vendor: currentAgentId,
        backend: { kind: 'agent' as const, agentId: currentAgentId },
      }));
    return resolveFavoriteModels({
      pinned: favoritePinned,
      modelPool,
      catalogNames: providerModelNames,
      providerNames: new Map(modelProviders.map((p) => [p.id, p.name])),
    });
  }, [favoritePinned, isCattyWorkbench, modelProviders, modelPresets, currentAgentId, providerModelNames]);
  const mentionModels = useMemo<MentionModelLike[]>(
    () => favoriteModels.map((m) => ({ token: m.token })),
    [favoriteModels],
  );
  // Only paint the transparent-textarea mirror when a resolved @agent/@file/@model
  // exists; during IME composition the textarea keeps its real text so Chinese
  // input stays visible. With no mention the composer behaves as before.
  const mentionHighlightActive = useMemo(
    () => !isComposingMention && splitMentionSegments(
      draft, agentOptions, fileMentions, { models: mentionModels },
    ).some((s) => s.mention),
    [draft, agentOptions, fileMentions, mentionModels, isComposingMention],
  );
  // Drafts restored after a hot reload (or pasted from an older message) can
  // still hold "@discovered_codex". Normalize them without requiring retyping.
  useEffect(() => {
    if (!draft || !agentOptions.length) return;
    const element = inputRef.current;
    const caret = element?.selectionStart ?? draft.length;
    const normalized = normalizeAgentMentionText(draft, agentOptions, caret);
    if (normalized.text === draft) return;
    setDraft(normalized.text);
    requestAnimationFrame(() => {
      element?.setSelectionRange(normalized.caret, normalized.caret);
    });
  }, [draft, agentOptions]);
  // @ mention: typing "@xxx" in the composer opens a picker with both agents
  // and files from the connected working folder. Picking an agent inserts its
  // short label "@codex" (never "@discovered_codex"); picking a file inserts
  // "@<basename>" in the text, resolved back to a context path on send.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  // 2026-12-25：工作台 @ 菜单改为与 IDE 侧栏 / 监督控制台相同的分组折叠菜单
  // （收藏模型 / Agent / 文件 默认全部折叠），键盘规则走同一个 reducer。
  const mentionMenuRef = useRef<MentionGroupedMenuHandle | null>(null);
  const [mentionMenuPos, setMentionMenuPos] = useState<{ left: number; bottom: number; width: number } | null>(null);
  // Workspace files available to the @ menu (root-level listing, cached per
  // open). Loaded lazily so an ordinary session never pays an IPC round-trip.
  const [workspaceFilesForMention, setWorkspaceFilesForMention] = useState<FileMentionLike[]>([]);
  const mentionOpen = mention !== null;
  useEffect(() => {
    if (!mentionOpen) return;
    const root = workspaceFolder?.rootPath;
    if (!root) { setWorkspaceFilesForMention([]); return; }
    let cancelled = false;
    const bridge = getFolderBridge();
    const request = workspaceFolder?.isRemote
      ? bridge?.listAutocompleteRemoteDir?.(workspaceFolder?.sessionId ?? '', root, false, '', 200)
      : bridge?.listAutocompleteLocalDir?.(root, false, '', 200);
    Promise.resolve(request)
      .then((result) => {
        if (cancelled) return;
        const files = (result?.success ? result.entries ?? [] : [])
          .filter((entry: WorkspaceDirEntry) => entry.type !== 'dir' && entry.type !== 'directory')
          .map((entry: WorkspaceDirEntry) => ({ token: entry.name, path: joinWorkspacePath(root, entry.name) }));
        setWorkspaceFilesForMention(files);
      })
      .catch(() => { if (!cancelled) setWorkspaceFilesForMention([]); });
    return () => { cancelled = true; };
  }, [mentionOpen, workspaceFolder?.rootPath, workspaceFolder?.sessionId, workspaceFolder?.isRemote]);

  // 2026-12-25：菜单条目按"种类 + 标识"插入，替代原先的扁平 mentionMatches 列表。
  const insertMentionByKind = (kind: 'model' | 'agent' | 'file', key: string) => {
    if (!mention) return;
    let label = key;
    let path: string | undefined;
    if (kind === 'model') {
      const model = favoriteModels.find((m) => m.token === key);
      if (model) label = model.token;
    } else if (kind === 'file') {
      const file = workspaceFilesForMention.find((f) => f.path === key);
      if (file) { label = file.token; path = file.path; }
    } else {
      const agent = agentOptions.find((option) => option.id === key);
      if (agent) label = getAgentMentionLabel(agent);
    }
    const next = `${draft.slice(0, mention.start)}@${label} ${draft.slice(mention.start + 1 + mention.query.length)}`;
    setDraft(next);
    if (kind === 'file' && path) {
      setFileMentions((prev) => prev.some((f) => f.path === path)
        ? prev
        : [...prev, { token: label, path }]);
    }
    setMention(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      const caret = mention.start + label.length + 2;
      inputRef.current?.setSelectionRange(caret, caret);
    });
  };
  // 输入的过滤词（"@" 之后的光标前文本）。空词 = 全部折叠；非空 = 直接展开匹配组，
  // 否则用户输入 "@cl" 时菜单永远停在组标题上（2026-12-25 用户反馈）。
  const mentionQuery = mention?.query ?? '';
  const mentionGroups = useMemo<MentionGroupSpec[]>(() => {
    const q = mentionQuery.trim().toLowerCase();
    const pick = (text: string) => !q || text.toLowerCase().includes(q);
    const models = favoriteModels
      .filter((m) => pick(m.token) || pick(m.modelId))
      .slice(0, 8)
      .map((m) => ({
        id: m.modelId,
        label: m.label,
        onPick: () => insertMentionByKind('model', m.token),
      }));
    const agents = agentOptions
      .filter((option) => pick(getAgentMentionLabel(option)) || pick(option.id) || pick(option.name))
      .slice(0, 8)
      .map((option) => ({
        id: option.id,
        label: getAgentMentionLabel(option),
        onPick: () => insertMentionByKind('agent', option.id),
      }));
    const files = workspaceFilesForMention
      .filter((file) => pick(file.token))
      .slice(0, 8)
      .map((file) => ({
        id: file.path,
        label: `@${file.token}`,
        onPick: () => insertMentionByKind('file', file.path),
      }));
    return [
      { id: 'model' as const, label: t('ai.chat.mentionGroupModels'), icon: '⭐', items: models },
      { id: 'agent' as const, label: t('ai.chat.mentionGroupAgents'), icon: '🤖', items: agents },
      { id: 'file' as const, label: t('ai.chat.mentionGroupFiles'), icon: '📄', items: files },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionQuery, favoriteModels, agentOptions, workspaceFilesForMention, t]);
  const syncMention = (value: string, caret: number) => {
    const upto = value.slice(0, caret);
    // Only the @ token that is *immediately before* the caret counts. Using
    // lastIndexOf('@') on the whole prefix made typing "@" in the middle of a
    // paragraph resolve to an earlier "@claude" token whose query contained
    // spaces, so the menu silently never opened (2026-12-09 user report).
    let at = -1;
    for (let i = upto.length - 1; i >= 0; i -= 1) {
      const ch = upto[i];
      if (/\s/.test(ch)) break;      // whitespace ends the candidate token
      if (ch === '@') { at = i; break; }
    }
    // A mention starts at a word boundary. Chinese text is written without
    // spaces, so "然后给@" must count as a boundary too — previously only
    // whitespace did, which made @-mentions unreachable mid-sentence for CJK
    // users (2026-12-09 user report: 在文字段落中想 @ 对应的 agent 没有反应).
    // Treat CJK ideographs and common full-width punctuation as separators.
    const isMentionBoundary = (ch: string | undefined): boolean => (
      ch === undefined || /[\s\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]/.test(ch)
    );
    if (at < 0 || !isMentionBoundary(upto[at - 1])) { setMention(null); return; }
    const query = upto.slice(at + 1);
    if (/\s/.test(query) || query.length > 24) { setMention(null); return; }
    setMention({ start: at, query });
  };
  // 2026-12-25：@ 菜单用 portal 固定在输入框上方，不再把输入区往下挤。
  const mentionMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const syncMentionMenuPos = useCallback(() => {
    const anchor = mentionMenuAnchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    setMentionMenuPos({ left: rect.left, bottom: window.innerHeight - rect.top + 8, width: rect.width });
  }, []);
  useEffect(() => {
    if (!mention) return;
    syncMentionMenuPos();
    const onResize = () => syncMentionMenuPos();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [mention, syncMentionMenuPos]);
  // 菜单的键盘规则与 IDE 侧栏 / 监督控制台共用：↑↓ 在组间移动，Enter/Space 展开，
  // 展开后再 ↑↓ 选条目、Enter/Space 选中，← 收起，Esc 关闭。菜单未消费的按键
  // （如展开状态下的 ←→）继续交给输入框原有逻辑。
  const MENTION_MENU_KEYS = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'Enter', ' ', 'Escape']);
  const handleMentionMenuKey = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mention || !mentionMenuRef.current) return false;
    if (!MENTION_MENU_KEYS.has(event.key)) return false;
    const consumed = mentionMenuRef.current.handleKey(event.key, event.shiftKey);
    if (consumed) event.preventDefault();
    return consumed;
  }, [mention]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [squadOpen, setSquadOpen] = useState(false);
  // 🤝 Agent 编队面板宽度：支持左右边缘自由拖拽调整并持久化记住（2026-12-30 用户要求）。
  const [squadMenuBox, setSquadMenuBox] = useState<SquadMenuBox>(() =>
    parseSquadMenuBox(localStorage.getItem(STORAGE_KEY_AI_SQUAD_MENU_SIZE), window.innerWidth),
  );
  const squadDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => squadDragCleanupRef.current?.(), []);
  const startSquadMenuResize = useCallback((edge: 'left' | 'right', event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    squadDragCleanupRef.current?.();
    const start = squadMenuBox;
    const startX = event.clientX;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
    const compute = (cx: number) => resizeSquadMenuBox(start, cx - startX, edge, window.innerWidth);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      squadDragCleanupRef.current = null;
    };
    const onMove = (ev: PointerEvent) => setSquadMenuBox(compute(ev.clientX));
    const onUp = (ev: PointerEvent) => {
      const next = compute(ev.clientX);
      setSquadMenuBox(next);
      try { localStorage.setItem(STORAGE_KEY_AI_SQUAD_MENU_SIZE, JSON.stringify(next)); } catch { /* best effort */ }
      cleanup();
    };
    squadDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [squadMenuBox]);
  const resetSquadMenuSize = useCallback(() => {
    const next = { width: SQUAD_MENU_DEFAULT_WIDTH, left: 0 };
    setSquadMenuBox(next);
    try { localStorage.setItem(STORAGE_KEY_AI_SQUAD_MENU_SIZE, JSON.stringify(next)); } catch { /* best effort */ }
  }, []);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  /** Full paths of files attached from the working folder. */
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  // 2026-12-23：@文件 / 右键「添加到对话」一律以内联 @token 显示在对话文本中，
  // 由 MentionHighlightOverlay 整体加背景色；不再出现单独的附件 chip。
  const addInlineFileMention = useCallback((fullPath: string, name?: string) => {
    const rel = relativeWorkspacePath(workspaceFolder?.rootPath ?? '', fullPath) || name || fullPath;
    const token = rel.split('/').pop() || rel;
    setDraft((prev) => {
      const already = resolveFileMentionPaths(prev, fileMentions).includes(fullPath);
      if (already) return prev;
      return `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${token} `;
    });
    setFileMentions((prev) => (prev.some((f) => f.path === fullPath)
      ? prev
      : [...prev, { token, path: fullPath }]));
  }, [workspaceFolder?.rootPath, fileMentions]);
  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; name?: string; target?: string }>).detail;
      if (detail?.target !== 'welcome' || !detail.path) return;
      addInlineFileMention(detail.path, detail.name);
    };
    window.addEventListener('netcatty:add-workspace-file-to-chat', onAdd);
    return () => window.removeEventListener('netcatty:add-workspace-file-to-chat', onAdd);
  }, [addInlineFileMention]);
  const [squadConfig, setSquadConfig] = useState<HostCollabConfig>(() => readHostCollabConfig());
  const [squadWrapRef, setSquadWrapRef] = useState<HTMLDivElement | null>(null);
  const [filePickerWrapRef, setFilePickerWrapRef] = useState<HTMLDivElement | null>(null);
  const [modelPrefs, setModelPrefs] = useState<ComposerModelPrefs>(
    () => readComposerModelPrefs(modelPrefsScope),
  );
  const pickerWrapRef = useRef<HTMLDivElement | null>(null);
  const agentWrapRef = useRef<HTMLDivElement | null>(null);

  // Model prefs are scoped per agent; reload them when the active agent changes.
  useEffect(() => {
    setModelPrefs(readComposerModelPrefs(modelPrefsScope));
  }, [modelPrefsScope]);

  // Dismiss any popover on outside click / Escape. Popovers are mutually
  // exclusive so they never stack over the composer.
  useEffect(() => {
    if (!modelPickerOpen && !agentMenuOpen && !squadOpen && !filePickerOpen) return;
    const onDocDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // Combobox option lists render in a Radix portal (body-level), i.e. OUTSIDE
      // every wrap ref. Dismissing on their mousedown (capture phase, before the
      // option's click handler applies the value) closes the squad panel and drops
      // the model change — the option's click never fires because the subtree
      // unmounts. Let Radix dismiss its own dropdown instead.
      if (target instanceof Element && target.closest('[data-combobox-portal="true"]')) {
        return;
      }
      if (modelPickerOpen && pickerWrapRef.current && !pickerWrapRef.current.contains(target)) {
        setModelPickerOpen(false);
      }
      if (agentMenuOpen && agentWrapRef.current && !agentWrapRef.current.contains(target)) {
        setAgentMenuOpen(false);
      }
      if (squadOpen && squadWrapRef && !squadWrapRef.contains(target)) {
        setSquadOpen(false);
      }
      if (filePickerOpen && filePickerWrapRef && !filePickerWrapRef.contains(target)) {
        setFilePickerOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setModelPickerOpen(false);
        setAgentMenuOpen(false);
        setSquadOpen(false);
        setFilePickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [modelPickerOpen, agentMenuOpen, squadOpen, filePickerOpen, squadWrapRef, filePickerWrapRef]);

  const submit = () => {
    const text = draft.trim();
    if (!text || !isConnected) return;
    if (contextSubmitBusyRef.current) return;
    const root = workspaceFolder?.rootPath ?? '';
    // 2026-12-23：所有 @file 都是对话文本中的内联 @token（＋ 选择器与右键都写入 draft），
    // 从 draft 解析出完整路径后内嵌正文；不再有单独附件 chip。
    const contextFullPaths = resolveFileMentionPaths(draft, fileMentions);
    const finish = (payload: string) => {
      onSend(payload);
      setDraft('');
      setSelectedFiles([]);
      setFileMentions([]);
      setFilePickerOpen(false);
    };
    if (contextFullPaths.length === 0) {
      finish(buildWorkspaceContextText(text, [], t('aiWorkbench.fileContextHeader')));
      return;
    }
    // 📎 内嵌文件正文（2026-12-22）：只给路径在外部 CLI / 远端工作文件夹下不生效，
    // 读得到正文就随消息一起发出去；读不到（二进制 / 无权限 / 断线）仍保留路径行。
    contextSubmitBusyRef.current = true;
    void (async () => {
      try {
        const contents = await readWorkspaceFileContents(
          getFolderBridge(),
          { isRemote: Boolean(workspaceFolder?.isRemote), sessionId: workspaceFolder?.sessionId },
          contextFullPaths,
        );
        const entries = contextFullPaths.map((full) => {
          const path = relativeWorkspacePath(root, full);
          const hit = contents.get(full);
          return hit ? { path, content: hit.text, truncated: hit.truncated } : { path };
        });
        finish(buildWorkspaceContextTextWithContents(text, entries, t('aiWorkbench.fileContextHeader')));
      } catch {
        const entries = contextFullPaths.map((full) => ({ path: relativeWorkspacePath(root, full) }));
        finish(buildWorkspaceContextTextWithContents(text, entries, t('aiWorkbench.fileContextHeader')));
      } finally {
        contextSubmitBusyRef.current = false;
      }
    })();
  };

  const agentNameOf = (id: string) =>
    agentOptions.find((option) => option.id === id)?.name || id;

  // 🤝 Squad members must be enabled AND actually detected. Build the list
  // from `externalAgents` (not the send-capable switcher list): Cursor can be
  // enabled + runtime-installed but still `available:false` before CLI login.
  // Virtual `catalogOnly` placeholders still need the live probe.
  const squadAgentOptions = useMemo(
    () => [
      { id: 'catty', name: t('ai.defaultAgent.catty'), builtin: true },
      ...externalAgents
        .filter((agent) => canJoinSquad(agent.id, externalAgents, detectedIds))
        .map((agent) => ({ id: agent.id, name: agent.name || agent.id, builtin: false, icon: agent.icon, command: agent.command })),
    ],
    [externalAgents, detectedIds, t],
  );

  // Drop executor/host ids that aren't eligible squad members (e.g. stale
  // entries, disabled agents, or undetected catalog-only placeholders). Display
  // always filters; the stored config is rewritten only when the popover opens
  // (agent discovery is settled by then, so valid ids can't be wiped by a
  // late-loading list).
  const validAgentIds = useMemo(() => new Set(squadAgentOptions.map((option) => option.id)), [squadAgentOptions]);
  const displayConfig = useMemo(() => ({
    ...squadConfig,
    hostAgentId: squadConfig.hostAgentId && validAgentIds.has(squadConfig.hostAgentId) ? squadConfig.hostAgentId : '',
    executorAgentIds: squadConfig.executorAgentIds.filter((id) => validAgentIds.has(id)),
  }), [squadConfig, validAgentIds]);
  useEffect(() => {
    if (!squadOpen) return;
    // Pure state derivation only. Persisting here (inside the updater) used to
    // dispatch HOST_COLLAB_CONFIG_CHANGED_EVENT synchronously while React was
    // still rendering WorkbenchWelcome, which made CollabSidePanel's listener
    // call setState on a different component mid-render.
    setSquadConfig((prev) => {
      const executors = prev.executorAgentIds.filter((id) => validAgentIds.has(id));
      const host = prev.hostAgentId && validAgentIds.has(prev.hostAgentId) ? prev.hostAgentId : '';
      if (executors.length === prev.executorAgentIds.length && host === prev.hostAgentId) return prev;
      return { ...prev, executorAgentIds: executors, hostAgentId: host };
    });
  }, [squadOpen, validAgentIds]);

  // Persist squad edits AFTER commit, never during render. writeHostCollabConfig
  // dispatches a synchronous CustomEvent that CollabSidePanel / global model
  // subscribers react to with setState; doing that inside a setState updater
  // triggered "Cannot update a component while rendering a different component"
  // and could escalate to the whole AI workbench being caught by the lazy-load
  // error boundary ("AI workbench could not load").
  const squadConfigHydratedRef = useRef(false);
  useEffect(() => {
    if (!squadConfigHydratedRef.current) {
      squadConfigHydratedRef.current = true;
      return; // don't rewrite storage on mount with the value we just read
    }
    writeHostCollabConfig(squadConfig);
  }, [squadConfig]);

  // 🧠 Smart mode: every enabled agent joins the default squad and the lead
  // agent proposes the actual executors / execution mode before dispatch.
  // This is a display-time overlay only — other modes keep the saved config.
  const smartSquad = mode === 'smart';
  const squadForDisplay = useMemo(
    () => smartSquad
      ? {
          ...displayConfig,
          executorAgentIds: squadAgentOptions.map((option) => option.id),
          autoSquad: true,
        }
      : displayConfig,
    [smartSquad, displayConfig, squadAgentOptions],
  );
  const squadHasConfig = !!squadForDisplay.hostAgentId || squadForDisplay.executorAgentIds.length > 0;
  // Bottom-bar squad chip shows the actually selected executor agents
  // (aggregated "Name ×N"), not the host.
  const squadExecutorsSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of squadForDisplay.executorAgentIds) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return [...counts.entries()]
      .map(([id, count]) => (count > 1 ? `${agentNameOf(id)} ×${count}` : agentNameOf(id)))
      .join('、');
  }, [squadForDisplay.executorAgentIds, agentOptions]);
  const squadChipLabel = squadHasConfig
    ? (squadExecutorsSummary || t('aiWorkbench.squadEmptyExecutors'))
    : t('aiWorkbench.squadChip');
  // The composer agent chip (①) represents the squad host: sync the active
  // agent to the configured host once on mount / when the host changes.
  useEffect(() => {
    if (displayConfig.hostAgentId && displayConfig.hostAgentId !== currentAgentId) {
      onAgentSelect(displayConfig.hostAgentId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayConfig.hostAgentId]);
  // Selecting the host in the popover also switches the composer agent (①).
  const handleSquadHostChange = (id: string) => {
    updateSquadConfig({ hostAgentId: id });
    if (id) onAgentSelect(id);
  };
  // Edits in the welcome popover write straight through to the same hostCollab
  // config the collab-side panel reads, so both stay in sync. The updater stays
  // pure; the persistence effect above writes after commit (see its comment).
  const updateSquadConfig = (patch: Partial<HostCollabConfig>) => {
    setSquadConfig((prev) => {
      const base = {
        ...prev,
        hostAgentId: prev.hostAgentId && validAgentIds.has(prev.hostAgentId) ? prev.hostAgentId : '',
        executorAgentIds: prev.executorAgentIds.filter((id) => validAgentIds.has(id)),
      };
      return { ...base, ...patch };
    });
  };

  // Host model — 2026-12-09 (user): no separate picker any more. The lead agent
  // is one of the agents listed in the "Agent + model" row / bottom bar, so it
  // follows that single global setting. Here we only DERIVE the effective model
  // label for a read-only display, so the popover still tells the user what
  // will run without offering a second place to configure it.
  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  // 2026-12-26（用户）：主导 Agent 旁的模型入口。模型写在全局 per-agent
  // 映射里（与底栏「Agent + 模型」同一来源），「主持模型应用到全部」据此
  // 把主持的模型下发给其他执行 Agent。
  const [hostModelRefresh, setHostModelRefresh] = useState(0);
  const hostAgentForModel = useMemo(
    () => (externalAgents ?? []).find((agent) => agent.id === displayConfig.hostAgentId) ?? null,
    [externalAgents, displayConfig.hostAgentId],
  );
  const hostPresetsForModel = useMemo(() => {
    void dynamicModelsVersion;
    void hostModelRefresh;
    if (!hostAgentForModel) return [];
    return getAgentModelPresets(hostAgentForModel.command, getExternalAgentSdkBackend(hostAgentForModel));
  }, [hostAgentForModel, dynamicModelsVersion, hostModelRefresh]);
  const hostModelIdForModel = useMemo(() => {
    void hostModelRefresh;
    if (!hostAgentForModel) return '';
    return readGlobalAgentModels()[hostAgentForModel.id] || '';
  }, [hostAgentForModel, hostModelRefresh]);
  const hostEffortForModel = useAgentEffort(hostAgentForModel?.id ?? '');
  const hostModelLabel = useMemo(() => {
    void dynamicModelsVersion;
    const host = (externalAgents ?? []).find((agent) => agent.id === displayConfig.hostAgentId);
    if (!host) return '';
    const presets = getAgentModelPresets(host.command, getExternalAgentSdkBackend(host));
    const current = readGlobalAgentModels()[host.id] || '';
    if (!current) return t('collab.console.hostModelDefault');
    return presets.find((preset) => preset.id === current)?.name || current;
    // `t` intentionally not a dep: label text is stable per language switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalAgents, displayConfig.hostAgentId, dynamicModelsVersion]);

  return (
    <div
      data-ai-workbench-welcome="true"
      className="absolute inset-0 z-10 flex flex-col items-center overflow-y-auto bg-background px-6 py-10"
    >
      <div className="flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-5 py-6">
        <div className="text-center">
          <div
            data-ai-workbench-welcome-title="true"
            className="flex items-center justify-center gap-2.5 text-2xl font-semibold"
          >
            <WorkbenchRobotIcon size={30} tone="color" />
            <span>{t('aiWorkbench.welcomeTitle')}</span>
          </div>
          <div className="mt-1 text-sm text-muted-foreground">
            {isConnected
              ? t('aiWorkbench.welcomeConnectedSubtitle', { name: connectedLabel })
              : t('aiWorkbench.welcomeSubtitle')}
          </div>
        </div>

        <div className="flex items-center gap-2" data-ai-workbench-mode-switch="true">
          {(Object.keys(MODE_META) as AiAssistantMode[]).map((candidate) => {
            const meta = MODE_META[candidate];
            const active = mode === candidate;
            return (
              <button
                key={candidate}
                type="button"
                data-ai-workbench-mode={candidate}
                onClick={() => onModeChange(candidate)}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-primary/10 text-primary'
                    : 'border border-border text-muted-foreground hover:bg-muted'
                }`}
              >
                {meta.emoji} {t(meta.labelKey)}
              </button>
            );
          })}
        </div>
        {/* 四个模式的区别说明（2026-12-06 用户要求在欢迎页介绍）。 */}
        <div className="grid w-full max-w-2xl grid-cols-2 gap-x-4 gap-y-1 text-[11px] leading-snug text-muted-foreground" data-ai-workbench-mode-help="true">
          {(Object.keys(MODE_META) as AiAssistantMode[]).map((candidate) => (
            <div
              key={candidate}
              data-ai-workbench-mode-help-item={candidate}
              className={mode === candidate ? 'font-medium text-foreground' : ''}
            >
              {MODE_META[candidate].emoji} <span className="font-medium">{t(MODE_META[candidate].labelKey)}</span>
              {` — ${t(`supervisor.side.${candidate}Desc`)}`}
            </div>
          ))}
        </div>

        <div className="w-full rounded-2xl border border-border bg-background p-3 shadow-sm">
        <div ref={mentionMenuAnchorRef} className="relative">
          <MentionHighlightOverlay
            ref={mentionMirrorRef}
            text={draft}
            agents={agentOptions}
            fileMentions={fileMentions}
            mentionModels={mentionModels}
            className={mentionHighlightActive ? '' : 'invisible'}
          />
          <textarea
            ref={inputRef}
            data-ai-workbench-composer="true"
            value={draft}
            onChange={(event) => {
              const raw = event.target.value;
              const caret = event.target.selectionStart ?? raw.length;
              // Legacy "@discovered_codex" (typed before short labels shipped)
              // becomes "@codex" as soon as the token is complete, keeping the
              // caret in the same logical position.
              const normalized = normalizeAgentMentionText(raw, agentOptions, caret);
              setDraft(normalized.text);
              syncMention(normalized.text, normalized.caret);
              if (normalized.text !== raw) {
                requestAnimationFrame(() => {
                  inputRef.current?.setSelectionRange(normalized.caret, normalized.caret);
                });
              }
            }}
            onScroll={(event) => {
              if (mentionMirrorRef.current) mentionMirrorRef.current.scrollTop = event.currentTarget.scrollTop;
            }}
            onSelect={(event) => {
              // Caret moved without editing (click / arrow keys): re-resolve the
              // @ token in front of the new caret so a stale picker never stays
              // open and a fresh "@" spot is picked up immediately.
              if (isComposingMention) return;
              const caret = event.currentTarget.selectionStart ?? draft.length;
              if (draft[caret - 1] === '@') return; // let onChange handle a freshly typed @
              syncMention(draft, caret);
            }}
            onDoubleClick={() => {
              const ta = inputRef.current;
              if (!ta) return;
              for (const caret of [ta.selectionStart ?? 0, ta.selectionEnd ?? 0]) {
                const hit = findMentionAtOffset({
                  text: draft,
                  offset: caret,
                  agents: agentOptions,
                  files: fileMentions,
                  extras: { models: mentionModels },
                });
                if (hit) {
                  ta.setSelectionRange(hit.start, hit.tokenEnd);
                  break;
                }
              }
            }}
            onCompositionStart={() => setIsComposingMention(true)}
            onCompositionEnd={() => setIsComposingMention(false)}
            onBlur={() => { window.setTimeout(() => setMention(null), 150); }}
            onKeyDown={(event) => {
              // IME composition must never trigger mention navigation/deletion.
              if (event.nativeEvent.isComposing || isComposingMention) return;
              // 2026-12-25：分组折叠菜单优先消费 ↑↓/Enter/Space/←/Esc（Enter 展开/选中，
              // 不会触发发送）。必须在下方 Enter→submit 之前处理。
              if (handleMentionMenuKey(event)) return;
              const caret = inputRef.current?.selectionStart ?? draft.length;
              if (event.key === 'Escape' && mention) {
                event.preventDefault();
                setMention(null);
                return;
              }
              // 2026-12-23：@短语作为整体，左右方向键直接跳到 @主体前后。
              if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight')
                && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
                && inputRef.current && inputRef.current.selectionStart === inputRef.current.selectionEnd) {
                const next = moveCaretAcrossMention({
                  text: draft,
                  caret,
                  direction: event.key === 'ArrowLeft' ? 'left' : 'right',
                  agents: agentOptions,
                  files: fileMentions,
                  extras: { models: mentionModels },
                });
                if (next != null) {
                  event.preventDefault();
                  inputRef.current.setSelectionRange(next, next);
                }
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                // 菜单已展开时 Enter 已由 handleMentionMenuKey 消费并 return；
                // 走到这里说明菜单不在或没有可选项，正常发送。
                submit();
                return;
              }
              // Delete/Backspace on a resolved @agent/@file/@model token
              // removes the whole token (including its trailing space), never a
              // character or "word" at a time.
              if ((event.key === 'Backspace' || event.key === 'Delete')
                && !event.ctrlKey && !event.metaKey && !event.altKey) {
                const hit = findMentionAtCaret({
                  text: draft,
                  caret,
                  agents: agentOptions,
                  files: fileMentions,
                  extras: { models: mentionModels },
                });
                if (hit) {
                  const remove = event.key === 'Backspace'
                    ? caret === hit.tokenEnd || caret === hit.end
                    : caret === hit.start;
                  if (remove) {
                    event.preventDefault();
                    const next = draft.slice(0, hit.start) + draft.slice(hit.end);
                    setDraft(next);
                    if (hit.kind === 'file') {
                      setFileMentions((prev) => prev.filter((f) => `@${f.token}` !== hit.token));
                    }
                    setMention(null);
                    requestAnimationFrame(() => {
                      inputRef.current?.focus();
                      inputRef.current?.setSelectionRange(hit.start, hit.start);
                    });
                  }
                }
              }
            }}
            rows={3}
            placeholder={t('aiWorkbench.composerPlaceholder')}
            className={`relative z-0 w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground/70 ${mentionHighlightActive ? 'text-transparent' : ''}`}
            style={{ ...MENTION_COMPOSER_METRICS, caretColor: 'hsl(var(--foreground))' }}
          />
        </div>
          {/* 2026-12-25：@ 分组折叠菜单（收藏模型 / Agent / 文件），与 IDE 侧栏、监督控制台同一组件，
              portal + fixed 锚定在输入框上方，不再挤压输入区。 */}
          {mention && mentionMenuPos && createPortal(
            <>
              <div className="fixed inset-0 z-[999]" onClick={() => setMention(null)} />
              <div
                data-ai-workbench-mention-menu="true"
                className="fixed z-[1000] w-[300px] overflow-hidden rounded-xl border border-border/60 shadow-lg"
                // 2026-12-25：自定义的 `bg-popover` 在本页被外面的渐变/毛玻璃层透出，
                // 标题行看起来是半透明（用户截图反馈“底下文字透出来”），这里显式给
                // 不透明底色；同时标题单行截断，避免被裁成两行。
                style={{
                  left: mentionMenuPos.left,
                  bottom: mentionMenuPos.bottom,
                  backgroundColor: 'hsl(var(--popover))',
                }}
                // 2026-12-25：点分组标题时不能让输入框失焦 —— 输入框失焦 150ms 后
                // 会把整个 @ 菜单关掉，看起来像“点一下收藏模型菜单就没了”。
                onMouseDown={(event) => event.preventDefault()}
              >
                <div className="flex items-center gap-1 whitespace-nowrap border-b border-border/50 px-3 py-1.5 text-[11px] text-muted-foreground">
                  <span className="shrink-0">🎯</span>
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">{t('aiWorkbench.mentionMenuTitle')}</span>
                </div>
                {mentionGroups.every((group) => group.items.length === 0) ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">{t('aiWorkbench.mentionNoMatch')}</div>
                ) : (
                  <MentionGroupedMenu
                    ref={mentionMenuRef}
                    key={mentionQuery}
                    // 2026-12-25 用户要求：收藏模型 / Agent 列表一律默认折叠，
                    // 打字过滤时也不再自动展开（与 IDE 侧栏、监督控制台一致）。
                    defaultExpanded={null}
                    groups={mentionGroups}
                    style={{ position: 'relative', left: 0, bottom: 0, width: '100%', border: 0, boxShadow: 'none', borderRadius: 0 }}
                    onClose={() => setMention(null)}
                  />
                )}
              </div>
            </>,
            document.body,
          )}
          <div className="mt-2 flex items-center gap-2">
            <div className="relative" ref={setFilePickerWrapRef} data-ai-workbench-file-picker-wrap="true">
              <button
                type="button"
                data-ai-workbench-add-file="true"
                onClick={() => {
                  setFilePickerOpen((open) => !open);
                  setModelPickerOpen(false);
                  setAgentMenuOpen(false);
                  setSquadOpen(false);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted"
                title={t('aiWorkbench.addWorkspaceFiles')}
                aria-label={t('aiWorkbench.addWorkspaceFiles')}
              >
                ＋
              </button>
              {filePickerOpen && (
                <WorkspaceFilePicker
                  t={t}
                  rootPath={workspaceFolder?.rootPath ?? ''}
                  sessionId={workspaceFolder?.sessionId}
                  isRemote={Boolean(workspaceFolder?.isRemote)}
                  selectedFiles={selectedFiles}
                  onSelectionChange={(next) => {
                    const before = new Set(selectedFiles);
                    const after = new Set(next);
                    const removed = [...before].filter((full) => !after.has(full));
                    if (removed.length) {
                      const removedSet = new Set(removed);
                      setDraft((prev) => resolveFileMentionPaths(prev, fileMentions)
                        .filter((full) => removedSet.has(full))
                        .reduce((text, full) => {
                          const hit = findFileMentionTokenAtCaretInclusive(text, fileMentions, text.length);
                          if (!hit || hit.path !== full) return text;
                          return text.slice(0, hit.start) + text.slice(hit.end);
                        }, prev));
                      setFileMentions((prev) => prev.filter((f) => !removedSet.has(f.path)));
                    }
                    for (const full of next) {
                      if (!before.has(full)) addInlineFileMention(full);
                    }
                    setSelectedFiles(next);
                  }}
                  onOpenFolderPanel={onOpenFolderPanel}
                  onClose={() => setFilePickerOpen(false)}
                />
              )}
            </div>
            <div className="relative" ref={agentWrapRef} data-ai-workbench-agent-picker="true">
              <button
                type="button"
                data-ai-workbench-agent-chip="true"
                onClick={() => { setAgentMenuOpen((open) => !open); setModelPickerOpen(false); setSquadOpen(false); setFilePickerOpen(false); }}
                className="inline-flex max-w-[190px] items-center gap-1 whitespace-nowrap rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                title={t('aiWorkbench.agentSwitch')}
                aria-label={t('aiWorkbench.agentSwitch')}
              >
                <AgentIdIconBadge agentId={currentAgentId} name={agentLabel} icon={agentOptions.find((option) => option.id === currentAgentId)?.icon} command={agentOptions.find((option) => option.id === currentAgentId)?.command} className="shrink-0 opacity-90" />
                <span className="min-w-0 truncate">{agentLabel}</span>
                <span className="shrink-0">▾</span>
              </button>
              {agentMenuOpen && (
                <div
                  data-ai-workbench-agent-menu="true"
                  className="absolute bottom-full left-0 z-30 mb-2 w-72 overflow-hidden rounded-xl border border-border bg-background shadow-lg"
                >
                  <div className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
                    {t('aiWorkbench.agentMenuTitle')}
                  </div>
                  <div className="max-h-64 overflow-y-auto py-1">
                    {agentOptions.map((option) => {
                      const active = option.id === currentAgentId;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          data-ai-workbench-agent-option={option.id}
                          onClick={() => { onAgentSelect(option.id); setAgentMenuOpen(false); }}
                          className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs ${
                            active ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted'
                          }`}
                        >
                          <AgentIdIconBadge agentId={option.id} name={option.name} icon={option.icon} command={option.command} className="shrink-0 opacity-90" />
                          <span className="min-w-0 flex-1 truncate">{option.name}</span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {option.builtin ? t('aiWorkbench.agentBuiltin') : t('aiWorkbench.agentCli')}
                          </span>
                          {active && <span className="shrink-0 text-xs">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                  {/* 2026-12-09 用户要求删除：此下拉里的「👑 主导 / 主持模型 /
                      执行 Agent 模型」三块已移除。这三项在「🤝 编队」浮层与欢迎页
                      最底部的「🎛️ Agents & models」底栏里都有，重复占版面；
                      本下拉恢复为纯 Agent 切换器。 */}
                  <div className="border-t border-border bg-muted/40 px-3 py-2 text-[10.5px] leading-snug text-muted-foreground">
                    {t('aiWorkbench.agentSwitchHint')}
                  </div>
                </div>
              )}
            </div>
            <div
              className="relative"
              ref={pickerWrapRef}
              data-ai-workbench-model-picker="true"
            >
              <button
                type="button"
                data-ai-workbench-model-chip="true"
                onClick={() => { refreshExternalModelCatalog(); setModelPickerOpen((open) => !open); setAgentMenuOpen(false); setSquadOpen(false); setFilePickerOpen(false); }}
                className="max-w-[240px] truncate rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                title={modelLabel}
              >
                🤖 {modelLabel}
              </button>
              {modelPickerOpen && (
                <div
                  data-ai-workbench-model-menu="true"
                  className="absolute bottom-full right-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-background shadow-lg"
                >
                  <ComposerModelPicker
                    providers={modelProviders}
                    modelPresets={modelPresets}
                    selectedProviderId={selectedProviderId}
                    selectedModelId={selectedModelId}
                    prefs={modelPrefs}
                    onSelectProviderModel={(providerId, modelId, contextWindow) => {
                      onProviderModelSelect(providerId, modelId, contextWindow);
                      setModelPrefs(
                        rememberComposerRecentModel(modelPrefsScope, { providerId, modelId }),
                      );
                      setModelPickerOpen(false);
                    }}
                    onSelectModel={(modelId) => {
                      onModelSelect(modelId);
                      setModelPrefs(
                        rememberComposerRecentModel(modelPrefsScope, { modelId }),
                      );
                      setModelPickerOpen(false);
                    }}
                    onTogglePinned={(entry: ComposerModelPrefEntry) => {
                      setModelPrefs(toggleComposerPinnedModel(modelPrefsScope, entry));
                    }}
                  />
                </div>
              )}
            </div>
            <button
              type="button"
              data-ai-workbench-send="true"
              onClick={submit}
              disabled={!draft.trim() || !isConnected}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
              title={t('aiWorkbench.send')}
            >
              <Send size={14} />
            </button>
          </div>
        </div>

        <div className="flex w-full flex-col gap-2 rounded-xl bg-muted/60 px-3 py-2 text-xs">
          <div className="flex w-full items-center gap-2">
          <FolderConnectorMenu
            t={t}
            hosts={hosts}
            sessions={sessions}
            connection={connection}
            connectedLabel={connectedLabel}
            isConnected={isConnected}
            open={folderMenuOpen}
            onOpenChange={setFolderMenuOpen}
            onConnectServer={onConnectServer}
            onConnectLocal={onConnectLocal}
            onDisconnect={onDisconnect}
            localShellEnabled={localShellEnabled}
            onToggleLocalShell={onToggleLocalShell}
            onShowFiles={onOpenFolderPanel}
            onSelectWorkDir={onSelectWorkDir}
          />
          <span className="mx-1 h-3 w-px shrink-0 bg-border" />
          <div
            className="relative shrink-0"
            ref={setSquadWrapRef}
            data-ai-workbench-squad-picker="true"
          >
            <button
              type="button"
              data-ai-workbench-squad-chip="true"
              onClick={() => {
                setSquadConfig(readHostCollabConfig());
                setSquadOpen((open) => !open);
                setModelPickerOpen(false);
                setAgentMenuOpen(false);
                setFilePickerOpen(false);
              }}
              className="flex max-w-[260px] items-center gap-1.5 truncate text-muted-foreground hover:text-foreground"
              title={t('aiWorkbench.squadTitle')}
              aria-label={t('aiWorkbench.squadTitle')}
            >
              <span className="shrink-0">🤝</span>
              <span className="truncate">{squadChipLabel}</span>
              <span className="shrink-0">▾</span>
            </button>
            {squadOpen && (
              <div
                data-ai-workbench-squad-menu="true"
                style={{ width: squadMenuBox.width, left: squadMenuBox.left }}
                className="absolute bottom-full z-30 mb-2 max-h-[80vh] overflow-y-auto rounded-xl border border-border bg-background shadow-lg"
              >
                <div
                  data-squad-resize-edge="left"
                  role="separator"
                  aria-label="拖拽调整编队面板宽度"
                  title="拖动左右边缘调整宽度（双击恢复默认）"
                  onPointerDown={(event) => startSquadMenuResize('left', event)}
                  onDoubleClick={resetSquadMenuSize}
                  className="absolute bottom-0 left-0 top-0 z-20 w-2 cursor-ew-resize touch-none hover:bg-primary/20"
                />
                <div
                  data-squad-resize-edge="right"
                  role="separator"
                  aria-label="拖拽调整编队面板宽度"
                  title="拖动左右边缘调整宽度（双击恢复默认）"
                  onPointerDown={(event) => startSquadMenuResize('right', event)}
                  onDoubleClick={resetSquadMenuSize}
                  className="absolute bottom-0 right-0 top-0 z-20 w-2 cursor-ew-resize touch-none hover:bg-primary/20"
                />
                <div className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
                  🤝 {t('aiWorkbench.squadTitle')}
                </div>
                <div className="px-3 py-2 text-xs" data-ai-workbench-squad-details="true">
                  <div className="flex items-center gap-2 py-1" data-ai-workbench-squad-host="true">
                    <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.squadHost')}</span>
                    <select
                      value={displayConfig.hostAgentId}
                      onChange={(event) => handleSquadHostChange(event.target.value)}
                      className="min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-transparent px-1.5 py-0.5 text-xs outline-none"
                    >
                      <option value="">{t('aiWorkbench.squadEmptyHost')}</option>
                      <option value="catty">{t('ai.defaultAgent.catty')}</option>
                      {squadAgentOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-start gap-2 py-1" data-ai-workbench-squad-executors="true">
                    <span className="shrink-0 pt-1 text-muted-foreground">{t('aiWorkbench.squadExecutors')}</span>
                    {smartSquad ? (
                      <div
                        className="min-w-0 flex-1 rounded-md border border-primary/30 bg-primary/5 px-2 py-1 text-[11px] leading-snug text-primary"
                        data-ai-workbench-smart-squad="true"
                      >
                        🤖 {t('aiWorkbench.squadSmartExecutors', { count: String(squadForDisplay.executorAgentIds.length) })}
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                        {squadAgentOptions.map((option) => {
                          const checked = squadForDisplay.executorAgentIds.includes(option.id);
                          return (
                            <label
                              key={option.id}
                              data-ai-workbench-squad-executor-option={option.id}
                              className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                                checked
                                  ? 'border-primary/40 bg-primary/10 text-primary'
                                  : 'border-border text-muted-foreground hover:bg-muted'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(event) => {
                                  const next = event.target.checked
                                    ? [...squadForDisplay.executorAgentIds, option.id]
                                    : squadForDisplay.executorAgentIds.filter((id) => id !== option.id);
                                  updateSquadConfig({ executorAgentIds: next });
                                }}
                                className="hidden"
                              />
                              {checked ? '✓ ' : ''}{option.name}
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {smartSquad ? (
                    <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground" data-ai-workbench-squad-smart-hint="true">
                      🪄 {t('aiWorkbench.squadSmartHint')}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 py-1" data-ai-workbench-squad-mode="true">
                      <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.squadMode')}</span>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={!!displayConfig.autoSquad}
                          onChange={(event) => updateSquadConfig({ autoSquad: event.target.checked })}
                        />
                        {displayConfig.autoSquad
                          ? `🪄 ${t('aiWorkbench.squadModeAuto')}`
                          : t('aiWorkbench.squadModeManual')}
                      </label>
                    </div>
                  )}
                  <div className="flex items-center gap-2 py-1" data-ai-workbench-squad-rounds="true">
                    <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.squadRounds')}</span>
                    <div className="flex min-w-0 flex-1 gap-1">
                      {([1, 2, 3] as const).map((rounds) => (
                        <button
                          key={rounds}
                          type="button"
                          data-ai-workbench-squad-round={String(rounds)}
                          onClick={() => updateSquadConfig({ maxRounds: rounds })}
                          className={`flex-1 rounded-md border px-1 py-0.5 text-[11px] transition-colors ${
                            displayConfig.maxRounds === rounds
                              ? 'border-primary/40 bg-primary/10 font-semibold text-primary'
                              : 'border-border text-muted-foreground hover:bg-muted'
                          }`}
                        >
                          {rounds}
                        </button>
                      ))}
                    </div>
                  </div>
                  {!smartSquad && (
                    <div className="flex items-center gap-2 py-1" data-ai-workbench-squad-parallel="true">
                      <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.squadParallel')}</span>
                      <div className="flex min-w-0 flex-1 gap-1">
                        {[true, false].map((value) => (
                          <button
                            key={String(value)}
                            type="button"
                            data-ai-workbench-squad-parallel-option={value ? 'on' : 'off'}
                            onClick={() => updateSquadConfig({ parallel: value })}
                            className={`flex-1 rounded-md border px-1 py-0.5 text-[11px] transition-colors ${
                              displayConfig.parallel === value
                                ? 'border-primary/40 bg-primary/10 font-semibold text-primary'
                                : 'border-border text-muted-foreground hover:bg-muted'
                            }`}
                          >
                            {value ? t('collab.console.parallelOn') : t('collab.console.parallelOff')}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {hostAgentForModel && (
                    <div className="flex items-center gap-2 py-1" data-ai-workbench-squad-host-model="true">
                      <span className="shrink-0 text-muted-foreground">{t('aiWorkbench.squadHostModel')}</span>
                      {/* 2026-12-26（用户）：主导 Agent 旁边直接给模型选择入口，
                          选中的模型写入全局 per-agent 映射（与底栏同一来源），
                          「主持模型应用到全部」据此下发给其他 Agent。 */}
                      <AgentModelPicker
                        presets={hostPresetsForModel}
                        current={hostModelIdForModel}
                        onChange={(value) => {
                          writeGlobalAgentModel(hostAgentForModel.id, value);
                          setHostModelRefresh((n) => n + 1);
                        }}
                        defaultLabel={t('collab.console.hostModelDefault')}
                        emptyText={t('agentModels.noMatch')}
                        ariaLabel={t('aiWorkbench.squadHostModel')}
                        dataAttrName="data-squad-host-model-select"
                        dataId={hostAgentForModel.id}
                        className="min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-transparent px-1.5 py-0.5 text-xs outline-none"
                      />
                      <AgentEffortPicker
                        agentId={hostAgentForModel.id}
                        modelId={hostModelIdForModel}
                        presets={hostPresetsForModel}
                        current={hostEffortForModel}
                        onChange={() => setHostModelRefresh((n) => n + 1)}
                        defaultLabel={t('agentModels.effortDefault')}
                        ariaLabel={t('agentModels.effortLabel')}
                        title={t('agentModels.effortLabel')}
                        className="w-[92px] shrink-0 cursor-pointer rounded-md border border-border bg-transparent px-1 py-0.5 text-[11px] outline-none"
                      />
                    </div>
                  )}
                  {/* 各执行 Agent 的模型设置：写同一份 executorModels 覆盖，
                      与输入框下方 Agent 选择器 / 协作控制台共享、实时同步。 */}
                  {squadForDisplay.executorAgentIds.length > 0 && (
                    <div className="mt-2 border-t border-border pt-2" data-ai-workbench-squad-executor-models="true">
                      <AgentModelOverrides
                        t={t}
                        externalAgents={externalAgents}
                        agentIds={squadForDisplay.executorAgentIds}
                      />
                    </div>
                  )}
                </div>
                <div className="border-t border-border bg-muted/40 px-3 py-2">
                  <div className="text-[10.5px] leading-snug text-muted-foreground">
                    {t('aiWorkbench.squadHint')}
                  </div>
                </div>
              </div>
            )}
          </div>
          <label className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground" data-ai-workbench-permission="true">
            <select
              value={permissionMode}
              onChange={(event) => onPermissionChange(event.target.value as AIPermissionMode)}
              className="cursor-pointer bg-transparent text-xs text-muted-foreground outline-none"
            >
              {PERMISSION_META.map((candidate) => (
                <option key={candidate.value} value={candidate.value}>
                  {candidate.emoji} {t(candidate.labelKey)}
                </option>
              ))}
            </select>
          </label>
          </div>

          {/* Agent + 各自模型（2026-12-09 用户要求）：作为欢迎页最下面一行的
              工具栏常驻显示，方便一眼看到每个 agent 当前用的模型；点开可改。
              与「🗂️ Working folder · 🤝 编队 · 🛡️ 权限」同属底部工具条，展开
              时向下增长，不挤压输入框和快捷提示。 */}
          <AgentModelBottomBar
            t={t}
            agentOptions={agentOptions}
            externalAgents={externalAgents}
            providers={providers}
            activeModelId={activeModelId}
          />
        </div>

        {!isConnected && (
          <div className="text-xs text-amber-600">{t('aiWorkbench.composerNeedFolder')}</div>
        )}

        <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2" data-ai-workbench-quick-prompts="true">
          {[1, 2, 3, 4].map((index) => (
            <button
              key={index}
              type="button"
              onClick={() => {
                setDraft(t(`aiWorkbench.quickPrompt${index}`));
                inputRef.current?.focus();
              }}
              className="flex items-center gap-2 rounded-full border border-border px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted"
            >
              <span className="truncate">{t(`aiWorkbench.quickPrompt${index}`)}</span>
              <span className="ml-auto shrink-0 text-muted-foreground/60">↗</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

// -------------------------------------------------------------------
// Chat (real engine, kept mounted under the welcome overlay)
// -------------------------------------------------------------------

const EMPTY_AI_TERMINAL_SESSIONS: AITerminalSessionInfo[] = [];

const WorkbenchChat: React.FC<{
  session: TerminalSession;
  host: Host | undefined;
  hosts: Host[];
  portForwardingRules: PortForwardingRule[];
  isVisible: boolean;
  externalSendRequest: { text: string; nonce: number; agentId?: string; mode: AiAssistantMode } | null;
  assistantModeOverride: AiAssistantMode;
  onAssistantModeChangeOverride: (mode: AiAssistantMode) => void;
  /**
   * AI chat scope owner. On a reconnect the live PTY gets a brand-new id but
   * the persisted conversations are still scoped to the original terminal id;
   * keeping that id as the chat scope makes history/resume work without any
   * data migration. Undefined means "same as the live session id".
   */
  chatScopeTargetId?: string;
  /** Explicitly granted auxiliary sessions (e.g. a hidden local shell). */
  extraTerminalSessions?: AITerminalSessionInfo[];
  /** Connected working folder for the @file mention picker in the chat composer. */
  workspaceFolder?: { rootPath: string; isRemote: boolean; sessionId?: string };
}> = ({
  session,
  host,
  hosts,
  portForwardingRules,
  isVisible,
  externalSendRequest,
  assistantModeOverride,
  onAssistantModeChangeOverride,
  chatScopeTargetId,
  extraTerminalSessions = EMPTY_AI_TERMINAL_SESSIONS,
  workspaceFolder,
}) => {
  const aiConfig = useContext(AIConfigContext);
  const { sessions: aiSessions, activeSessionIdMap, draftsByScope, panelViewByScope } = useAISessionsStore();

  if (!aiConfig) {
    throw new Error('WorkbenchChat must be rendered inside AIStateProvider');
  }

  const localOs = detectLocalOs(navigator.userAgent || navigator.platform);
  const scopeTargetId = chatScopeTargetId || session.id;

  const terminalSessions = useMemo(() => [
    buildAITerminalSessionInfo(session, host, localOs, {
      allHosts: hosts,
      portForwardingRules,
    }),
    ...extraTerminalSessions,
  ], [session, host, hosts, portForwardingRules, localOs, extraTerminalSessions]);

  const extraTerminalSessionsRef = useRef(extraTerminalSessions);
  extraTerminalSessionsRef.current = extraTerminalSessions;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const hostRef = useRef(host);
  hostRef.current = host;
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;
  const rulesRef = useRef(portForwardingRules);
  rulesRef.current = portForwardingRules;
  const chatScopeRef = useRef(chatScopeTargetId);
  chatScopeRef.current = chatScopeTargetId;

  const resolveExecutorContext = useCallback((scope: {
    type: 'terminal' | 'workspace';
    targetId?: string;
    label?: string;
  }): ExecutorContext => {
    // Workbench always binds a single live terminal. After reconnect, the persisted
    // chat scope points at the old terminal id (chatScopeId) which differs from the
    // new live PTY id — both must resolve to the current session.
    const targetId = scope.targetId;
    const bound = !targetId
      || targetId === sessionRef.current.id
      || targetId === chatScopeRef.current
      ? sessionRef.current
      : undefined;
    const os = detectLocalOs(navigator.userAgent || navigator.platform);
    return {
      sessions: bound
        ? [
          buildAITerminalSessionInfo(bound, hostRef.current, os, {
            allHosts: hostsRef.current,
            portForwardingRules: rulesRef.current,
          }),
          ...extraTerminalSessionsRef.current,
        ]
        : [],
      readTerminalContext: () => Promise.resolve({
        ok: false as const,
        error: 'AI Workbench session has no readable terminal buffer.',
      }),
    };
  }, []);

  return (
    <AIChatSidePanel
      sessions={aiSessions as AISession[]}
      activeSessionIdMap={activeSessionIdMap}
      draftsByScope={draftsByScope}
      panelViewByScope={panelViewByScope}
      setActiveSessionId={aiConfig.setActiveSessionId}
      ensureDraftForScope={aiConfig.ensureDraftForScope}
      updateDraft={aiConfig.updateDraft}
      showDraftView={aiConfig.showDraftView}
      showSessionView={aiConfig.showSessionView}
      clearDraftForScope={aiConfig.clearDraftForScope}
      addDraftFiles={aiConfig.addDraftFiles}
      removeDraftFile={aiConfig.removeDraftFile}
      createSession={aiConfig.createSession}
      createBranchSession={aiConfig.createBranchSession}
      deleteSession={aiConfig.deleteSession}
      updateSessionTitle={aiConfig.updateSessionTitle}
      updateSessionExternalSessionId={aiConfig.updateSessionExternalSessionId}
      addMessageToSession={aiConfig.addMessageToSession}
      updateLastMessage={aiConfig.updateLastMessage}
      updateMessageById={aiConfig.updateMessageById}
      truncateMessagesFrom={aiConfig.truncateMessagesFrom}
      persistContextCompaction={aiConfig.persistContextCompaction}
      providers={aiConfig.providers}
      activeProviderId={aiConfig.activeProviderId}
      activeModelId={aiConfig.activeModelId}
      defaultAgentId={aiConfig.defaultAgentId}
      toolIntegrationMode={aiConfig.toolIntegrationMode}
      externalAgents={aiConfig.externalAgents}
      setExternalAgents={aiConfig.setExternalAgents}
      agentModelMap={aiConfig.agentModelMap}
      setAgentModel={aiConfig.setAgentModel}
      agentProviderMap={aiConfig.agentProviderMap}
      setAgentProvider={aiConfig.setAgentProvider}
      agentThinkingMap={aiConfig.agentThinkingMap}
      setAgentThinking={aiConfig.setAgentThinking}
      updateProvider={aiConfig.updateProvider}
      globalPermissionMode={aiConfig.globalPermissionMode}
      setGlobalPermissionMode={aiConfig.setGlobalPermissionMode}
      commandBlocklist={aiConfig.commandBlocklist}
      commandTimeout={aiConfig.commandTimeout}
      responseIdleTimeout={aiConfig.responseIdleTimeout}
      maxIterations={aiConfig.maxIterations}
      webSearchConfig={aiConfig.webSearchConfig}
      quickMessages={aiConfig.quickMessages}
      scopeType="terminal"
      scopeTargetId={scopeTargetId}
      scopeHostIds={[
        ...(session.hostId ? [session.hostId] : []),
        ...extraTerminalSessions.map((entry) => entry.hostId).filter((hostId): hostId is string => Boolean(hostId)),
      ]}
      scopeLabel={session.hostLabel ?? ''}
      terminalSessions={terminalSessions}
      hosts={hosts}
      resolveExecutorContext={resolveExecutorContext}
      workspaceFolder={workspaceFolder}
      isVisible={isVisible}
      externalSendRequest={externalSendRequest}
      // While a workbench-confirmed send is being handed off, pin the side
      // panel's mode to the confirmed target. Otherwise the panel's smart
      // route gate pops its own confirm card, the user presses 发送 again,
      // and 自主/协作 chose from the card is silently dropped.
      assistantModeOverride={externalSendRequest && assistantModeOverride !== 'smart' ? assistantModeOverride : undefined}
      onAssistantModeChangeOverride={onAssistantModeChangeOverride}
      workbenchSquadBar
    />
  );
};

// -------------------------------------------------------------------
// Page
// -------------------------------------------------------------------

const WorkbenchInner: React.FC<AiWorkbenchPageProps> = ({
  t,
  hosts,
  sessions,
  portForwardingRules,
  onConnectHost,
  onEnsureHiddenSshSession,
  onCreateLocalTerminal,
  onCloseSession,
}) => {
  const aiConfig = useContext(AIConfigContext);
  const { detectedIds } = useAgentDetection();
  const activeTabId = useActiveTabId();
  const workbench = useSyncExternalStore(subscribeAiWorkbench, getAiWorkbenchState, getAiWorkbenchState);
  const { connection, panelCollapsed, railCollapsed } = workbench;
  const { sessions: aiSessions, activeSessionIdMap, draftsByScope, panelViewByScope } = useAISessionsStore();

  // Explicit local-shell grant — GLOBAL (shared with the terminal side-panel
  // agent). The grant id lives in localShellGrant store, not in this component:
  // granting from either entry point makes the hidden local terminal visible to
  // every AI scope, so any agent can download locally then sftp.upload to the
  // connected server. Closing is centralized in revokeLocalShell().
  const localShellSessionId = useLocalShellGrant();
  const localShellSession = useMemo(() => sessions.find((candidate) => (
    candidate.id === localShellSessionId
    && candidate.protocol === 'local'
    && candidate.status !== 'disconnected'
  )), [sessions, localShellSessionId]);
  const localShellTerminalSessions = useMemo(() => localShellSession
    ? [buildAITerminalSessionInfo(
      localShellSession,
      undefined,
      detectLocalOs(navigator.userAgent || navigator.platform),
      { allHosts: hosts },
    )]
    : EMPTY_AI_TERMINAL_SESSIONS, [localShellSession, hosts]);
  const toggleLocalShell = useCallback(() => {
    toggleLocalShellGrant();
  }, []);

  const [mode, setModeRaw] = useState<AiAssistantMode>(() => readWorkbenchMode());
  // Follow assistant-mode changes made by the side panel strip (shared mode).
  useEffect(() => {
    const onMode = (event: Event) => {
      const next = (event as CustomEvent<{ mode?: AiAssistantMode }>).detail?.mode;
      if (isAiAssistantMode(next)) setModeRaw(next);
    };
    window.addEventListener('netcatty:assistant-mode', onMode);
    return () => window.removeEventListener('netcatty:assistant-mode', onMode);
  }, []);
const setMode = useCallback((next: AiAssistantMode) => {
  setModeRaw(next);
  writeWorkbenchMode(next);
  // Broadcast so the side panel (and any other workbench tab) mirrors the
  // mode change — otherwise the supervisor console never mounts on this tab
  // and an @模型 send silently disappears into an empty assistant bubble.
  window.dispatchEvent(new CustomEvent('netcatty:assistant-mode', { detail: { mode: next } }));
}, []);
  // Workbench is the only surface that opens on the welcome (draft) view, so it
  // owns the "where is the user right now" decision: welcome composer vs the
  // chat view. Deriving it from the shared panel view (instead of a one-way
  // `chatActive` latch set on send) keeps the two in lockstep — sending from
  // the welcome page used to leave `chatActive=false`, which re-mounted the
  // welcome composer *on top of* the live chat for that render (the "sent but
  // nothing happened / 又冒出一个空输入框" bug).
  // Must match the AI panel's scope key format (`terminal:<anchor>`). Using the
  // bare anchor id missed every entry in `panelViewByScope`, so `chatActive`
  // stayed false while the session view was actually active — the welcome
  // composer re-mounted on top of the live chat and the app looked unresponsive
  // after sending / after opening a conversation from history.
  const workbenchAnchorId = connection?.chatScopeId ?? connection?.sessionId ?? '';
  const workbenchScopeKey = workbenchAnchorId ? `terminal:${workbenchAnchorId}` : '';
  const workbenchPanelView: AIPanelView | undefined = workbenchScopeKey
    ? panelViewByScope[workbenchScopeKey]
    : undefined;
  const chatActive = workbenchPanelView?.mode === 'session';
  // Send in flight from the welcome composer (auto mode skips the confirm
  // card): the panel has NOT switched to a session yet, so keep the welcome
  // composer as the single input instead of flashing the chat view's composer.
  const [sendingFromWelcome, setSendingFromWelcome] = useState(false);
  // `mode` records the mode the user already confirmed in the workbench card, so
  // the side panel gets it directly instead of re-deriving it from its own
  // (one render behind) assistant mode — otherwise it opened a second
  // smart-mode confirm card and the message never went out.
  const [sendRequest, setSendRequest] = useState<
    { text: string; nonce: number; agentId?: string; mode: AiAssistantMode } | null
  >(null);
  // 🧠 智能模式 / 手动模式的执行前确认卡（模式 + agent + 任务分配）。
  const [modeConfirm, setModeConfirm] = useState<ModeConfirmState | null>(null);
  // Guards against a late lead-agent reply overwriting a newer confirmation.
  const proposalSeqRef = useRef(0);
  const collabConfigForConfirm = useMemo(() => readHostCollabConfig(), [modeConfirm]);

  // ↔️ Right side panel (folder / browser / previews) drag-to-resize. Same
  // pattern as the left rail; dragging its left edge grows/shrinks the panel.
  const [panelWidth, setPanelWidth, persistPanelWidth] = useStoredNumber(
    AI_WORKBENCH_PANEL_WIDTH_STORAGE_KEY,
    AI_WORKBENCH_PANEL_DEFAULT_WIDTH,
    { min: AI_WORKBENCH_PANEL_MIN_WIDTH, max: AI_WORKBENCH_PANEL_MAX_WIDTH },
  );
  const panelWidthRef = useRef(panelWidth);
  panelWidthRef.current = panelWidth;
  const [isPanelResizing, setIsPanelResizing] = useState(false);

  const handlePanelResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = panelWidthRef.current;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    let frame = 0;
    let latestWidth = startWidth;

    setIsPanelResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent) => {
      // Panel sits on the right edge: moving the handle left widens it.
      latestWidth = clampWorkbenchPanelWidth(
        startWidth - (moveEvent.clientX - startX),
        window.innerWidth,
      );
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        panelWidthRef.current = latestWidth;
        setPanelWidth(latestWidth);
      });
    };
    const onUp = () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      const finalWidth = clampWorkbenchPanelWidth(latestWidth, window.innerWidth);
      panelWidthRef.current = finalWidth;
      setPanelWidth(finalWidth);
      persistPanelWidth(finalWidth);
      setIsPanelResizing(false);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [persistPanelWidth, setPanelWidth]);

  // Double-click the handle → back to the original 288px width.
  const handlePanelResizeReset = useCallback(() => {
    const width = AI_WORKBENCH_PANEL_DEFAULT_WIDTH;
    panelWidthRef.current = width;
    setPanelWidth(width);
    persistPanelWidth(width);
  }, [persistPanelWidth, setPanelWidth]);

  const boundSession = resolveBoundSession(connection, sessions);
  const boundHost = connection?.kind === 'server'
    ? hosts.find((candidate) => candidate.id === connection.hostId)
    : undefined;
  // Chat scope anchor: after reconnect, persisted AI sessions stay keyed to the
  // original terminal id (chatScopeId) instead of the fresh PTY id.
  const chatAnchorId = connection?.chatScopeId ?? connection?.sessionId ?? '';
  const scopeKey = `terminal:${chatAnchorId}`;

  const connectedLabel = useMemo(() => {
    if (!connection) return '';
    if (connection.kind === 'local') return connection.path;
    const host = hosts.find((candidate) => candidate.id === connection.hostId);
    return host?.label || host?.hostname || connection.hostId;
  }, [connection, hosts]);

  // The "＋" file picker is scoped to the connected working folder: local
  // connections use the absolute path, remote ones start at the home dir.
  const workspaceFolder = useMemo<WorkspaceFolderInfo | null>(() => {
    if (!connection || !boundSession) return null;
    return {
      rootPath: connection.kind === 'local' ? connection.path : (connection.workDir || '~'),
      label: connectedLabel,
      sessionId: connection.sessionId,
      isRemote: connection.kind === 'server',
    };
  }, [connection, boundSession, connectedLabel]);

  // 工作区文件右键「添加到对话」（2026-12-22）：欢迎页加到附件 chips，
  // 会话中由侧栏插入 @token 并登记正文内嵌；统一走事件避免跨组件透传状态。
  const handleAddFileToChat = useCallback((fullPath: string, name: string) => {
    const rel = relativeWorkspacePath(workspaceFolder?.rootPath ?? '', fullPath) || name;
    window.dispatchEvent(new CustomEvent('netcatty:add-workspace-file-to-chat', {
      detail: { path: fullPath, name: rel, target: chatActive ? 'chat' : 'welcome' },
    }));
  }, [chatActive, workspaceFolder?.rootPath]);

  const activeAiSessionId = activeSessionIdMap[scopeKey] ?? null;  const activeAiSession = activeAiSessionId
    ? aiSessions.find((candidate) => candidate.id === activeAiSessionId)
    : undefined;
  const hasConversation = Boolean(activeAiSession && activeAiSession.messages.length > 0);

  // Follow the real conversation state (restores, new chat from inside the
  // panel, etc.). The welcome view is derived from the shared panel view, so
  // there is nothing to force here; a pending welcome send is cleared once the
  // panel actually lands on a session.
  useEffect(() => {
    if (chatActive) setSendingFromWelcome(false);
  }, [chatActive]);

  // A fresh connection starts on the welcome screen.
  useEffect(() => {
    setSendingFromWelcome(false);
    setSendRequest(null);
  }, [connection?.sessionId]);

  const workbenchAgentId = aiConfig?.defaultAgentId || 'catty';
  const isCattyWorkbench = workbenchAgentId === 'catty';

  // Agent switcher / @mention / mode confirm: only agents that are enabled AND
  // detected by the main-process CLI probe. The full-catalog placeholders stay
  // visible in Settings (where they can be enabled), but must not be offered
  // as executable agents in any work mode (2026-12-07).
  const agentOptions = useMemo(() => {
    const external = aiConfig?.externalAgents ?? [];
    return [
      { id: 'catty', name: t('ai.defaultAgent.catty'), builtin: true },
      ...external
        .filter((agent) => canJoinSquad(agent.id, external, detectedIds))
        .map((agent) => ({ id: agent.id, name: agent.name || agent.id, builtin: false, icon: agent.icon, command: agent.command })),
    ];
  }, [aiConfig?.externalAgents, detectedIds, t]);

  // Squad proposals / collab dispatch only consider members that are enabled
  // AND detected. Both lists now share the same contract as the switcher.
  const squadAgentOptions = useMemo(() => {
    const external = aiConfig?.externalAgents ?? [];
    return [
      { id: 'catty', name: t('ai.defaultAgent.catty'), builtin: true },
      ...external
        .filter((agent) => canJoinSquad(agent.id, external, detectedIds))
        .map((agent) => ({ id: agent.id, name: agent.name || agent.id, builtin: false, icon: agent.icon, command: agent.command })),
    ];
  }, [aiConfig?.externalAgents, detectedIds, t]);

  const agentLabel = useMemo(() => {
    const found = agentOptions.find((option) => option.id === workbenchAgentId);
    return found?.name || (workbenchAgentId === 'catty' ? t('ai.defaultAgent.catty') : workbenchAgentId);
  }, [agentOptions, workbenchAgentId, t]);

  const handleAgentSelect = useCallback((agentId: string) => {
    if (!aiConfig) return;
    // The welcome screen resolves its agent from the global default, while
    // AIChatSidePanel resolves the send agent from draft.agentId first. Update
    // both so the chip, model picker, header selector and send path all agree.
    aiConfig.setDefaultAgentId(agentId);
    if (connection?.sessionId) {
      aiConfig.updateDraft(scopeKey, agentId, (draft) => ({
        ...selectDraftForAgentSwitch(draft, agentId, false),
      }));
    }
  }, [aiConfig, connection?.sessionId, scopeKey]);

  const workbenchExternalAgent = useMemo(
    () => (isCattyWorkbench ? undefined : aiConfig?.externalAgents.find((item) => item.id === workbenchAgentId)),
    [isCattyWorkbench, aiConfig?.externalAgents, workbenchAgentId],
  );
  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const externalModelPresets = useMemo<AgentModelPreset[]>(
    () => (workbenchExternalAgent
      ? getAgentModelPresets(workbenchExternalAgent.command, getExternalAgentSdkBackend(workbenchExternalAgent))
      : []),
    [workbenchExternalAgent, dynamicModelsVersion],
  );

  // Effective model selection mirrors AIChatSidePanel's catty-agent resolution
  // so the welcome picker and the in-chat picker always agree.
  const cattyAgentProvider = useMemo(() => {
    const overrideId = aiConfig?.agentProviderMap?.['catty'];
    if (overrideId) {
      const provider = aiConfig?.providers.find((item) => item.id === overrideId);
      if (provider) return provider;
    }
    return aiConfig?.activeProvider;
  }, [aiConfig?.agentProviderMap, aiConfig?.providers, aiConfig?.activeProvider]);

  const cattyAgentModelId = useMemo(() => {
    const trim = (value: string | undefined | null): string => (value ?? '').trim();
    const overrideId = aiConfig?.agentProviderMap?.['catty'];
    const overrideProvider = overrideId
      ? aiConfig?.providers.find((item) => item.id === overrideId)
      : undefined;
    if (overrideProvider) {
      return trim(aiConfig?.agentModelMap?.['catty']) || trim(overrideProvider.defaultModel);
    }
    return trim(cattyAgentProvider?.defaultModel) || trim(aiConfig?.activeModelId);
  }, [aiConfig?.agentModelMap, aiConfig?.agentProviderMap, aiConfig?.providers, cattyAgentProvider, aiConfig?.activeModelId]);

  const modelProviders = useMemo(
    () => (isCattyWorkbench ? (aiConfig?.providers ?? []).filter((provider) => provider.enabled) : []),
    [isCattyWorkbench, aiConfig?.providers],
  );
  // No configured providers (common on a fresh dev profile): still offer the
  // current model as a selectable entry instead of an empty picker.
  const fallbackPreset = useMemo<AgentModelPreset[]>(() => {
    const current = aiConfig?.activeModelId?.trim();
    return current ? [{ id: current, name: current }] : [];
  }, [aiConfig?.activeModelId]);
  const modelPresets = useMemo(
    () => (isCattyWorkbench
      ? (modelProviders.length === 0 ? fallbackPreset : [])
      : (externalModelPresets.length > 0 ? externalModelPresets : fallbackPreset)),
    [isCattyWorkbench, modelProviders.length, externalModelPresets, fallbackPreset],
  );
  const selectedModelId = isCattyWorkbench
    ? cattyAgentModelId || undefined
    : (aiConfig?.agentModelMap?.[workbenchAgentId] || aiConfig?.activeModelId || undefined);

  // 2026-12-25: shared favorite-model list for the workbench send path, so an
  // @model instruction is detected identically in the welcome composer and the
  // IDE side panel (same pinned prefs + provider catalog display names).
  const [workbenchFavoritePinned, setWorkbenchFavoritePinned] = useState<ComposerModelPrefEntry[]>(
    () => readComposerModelPrefs(workbenchAgentId).pinned,
  );
  useEffect(() => {
    setWorkbenchFavoritePinned(readComposerModelPrefs(workbenchAgentId).pinned);
    return subscribeComposerModelPrefs(() => {
      setWorkbenchFavoritePinned(readComposerModelPrefs(workbenchAgentId).pinned);
    });
  }, [workbenchAgentId]);
  const workbenchProviderNames = useProviderModelNames(aiConfig?.providers ?? []);
  const favoriteModels = useMemo<FavoriteModelEntry[]>(() => {
    const providers = aiConfig?.providers ?? [];
    const modelPool = isCattyWorkbench
      ? providers.filter((p) => !!p.defaultModel).map((p) => ({
        modelId: String(p.defaultModel),
        label: String(p.defaultModel),
        vendor: p.name,
        backend: { kind: 'provider' as const, providerId: p.id },
      }))
      : externalModelPresets.map((preset) => ({
        modelId: preset.id,
        label: preset.name || preset.id,
        vendor: workbenchAgentId,
        backend: { kind: 'agent' as const, agentId: workbenchAgentId },
      }));
    return resolveFavoriteModels({
      pinned: workbenchFavoritePinned,
      modelPool,
      catalogNames: workbenchProviderNames,
      providerNames: new Map(providers.map((p) => [p.id, p.name])),
    });
  }, [
    workbenchFavoritePinned, isCattyWorkbench, aiConfig?.providers,
    externalModelPresets, workbenchAgentId, workbenchProviderNames,
  ]);

  const modelLabel = useMemo(() => {
    if (!isCattyWorkbench) {
      return selectedModelId || workbenchExternalAgent?.name || 'Auto';
    }
    const providerName = cattyAgentProvider?.name;
    if (cattyAgentModelId && providerName) return `${providerName} · ${cattyAgentModelId}`;
    return cattyAgentModelId || providerName || 'Auto';
  }, [isCattyWorkbench, selectedModelId, workbenchExternalAgent?.name, cattyAgentProvider?.name, cattyAgentModelId]);

  const handleProviderModelSelect = useCallback((providerId: string, modelId: string, contextWindow?: number) => {
    if (!aiConfig) return;
    // Catty agent uses its per-agent override; external CLI agents read the
    // global active model at send time. Write both so the picker is effective
    // regardless of which agent the workbench conversation is bound to.
    aiConfig.setAgentProvider('catty', providerId);
    aiConfig.setAgentModel('catty', modelId);
    aiConfig.setActiveProviderId(providerId);
    aiConfig.setActiveModelId(modelId);
    const sanitized = sanitizeContextWindow(contextWindow);
    if (sanitized == null) return;
    const provider = aiConfig.providers.find((item) => item.id === providerId);
    if (!provider) return;
    if (provider.modelContextWindows?.[modelId] === sanitized) return;
    aiConfig.updateProvider(providerId, {
      modelContextWindows: {
        ...(provider.modelContextWindows ?? {}),
        [modelId]: sanitized,
      },
    });
  }, [aiConfig]);

  const handleExternalModelSelect = useCallback((modelId: string) => {
    if (!aiConfig) return;
    // External CLI agents resolve their model from both their own map and the
    // global active model (see AIChatSidePanel send path) — write both.
    aiConfig.setAgentModel(workbenchAgentId, modelId);
    aiConfig.setActiveModelId(modelId);
  }, [aiConfig, workbenchAgentId]);

  const handleConnectServer = useCallback((host: Host) => {
    const sessionId = onConnectHost(host);
    if (typeof sessionId === 'string' && sessionId) {
      rememberAiWorkbenchConnectionDossier(sessionId, { kind: 'server', hostId: host.id });
      setAiWorkbenchConnection({ kind: 'server', hostId: host.id, sessionId });
      // hidden session 没有 TerminalPane，必须由 app 层显式发起 SSH，
      // 否则主进程侧没有 conn，列目录=Session not found。
      onEnsureHiddenSshSession?.(sessionId, host);
    }
  }, [onConnectHost, onEnsureHiddenSshSession]);

  const handleConnectLocal = useCallback((path: string) => {
    const sessionId = onCreateLocalTerminal(undefined, { localStartDir: path, hidden: true, activate: false });
    if (typeof sessionId === 'string' && sessionId) {
      rememberAiWorkbenchConnectionDossier(sessionId, { kind: 'local', path });
      setAiWorkbenchConnection({ kind: 'local', path, sessionId });
    }
  }, [onCreateLocalTerminal]);

  const handleDisconnect = useCallback(() => {
    // 复用用户可见窗口时只解除工作台绑定，绝不关闭用户当前的终端标签（2026-12-29）。
    if (connection) {
      const boundSession = sessions.find((s) => s.id === connection.sessionId);
      const isWorkbenchOwnedHidden = connection.kind === 'local' || boundSession?.hiddenFromTabs === true;
      if (isWorkbenchOwnedHidden || !boundSession) onCloseSession?.(connection.sessionId);
    }
    revokeLocalShell();
    setAiWorkbenchConnection(null);
  }, [connection, onCloseSession, sessions]);

  // 🗂️ 连接服务器后，从远程目录选择器挑一个文件夹作为 AI 工作目录。
  // 只更新当前 server 连接的 workDir（保留 sessionId / chatScopeId）；右侧
  // 面板的 useEffect 监听 workDir 变化会同步浏览路径。dossier 也记下 workDir，
  // 重连后能恢复。
  const handleSelectWorkDir = useCallback(
    (dir: string) => {
      const current = connection;
      if (!current || current.kind !== 'server' || !dir) return;
      setAiWorkbenchConnection({ ...current, workDir: dir });
      rememberAiWorkbenchConnectionDossier(current.sessionId, {
        kind: 'server',
        hostId: current.hostId,
        workDir: dir,
      });
    },
    [connection],
  );

  // Session context for the lead agent's one-shot proposal turn.
  const proposalTerminalSessions = useMemo(() => {
    const session = sessions.find((candidate) => candidate.id === connection?.sessionId);
    if (!session) return [];
    const host = hosts.find((candidate) => candidate.id === session.hostId);
    return [buildAITerminalSessionInfo(
      session,
      host,
      detectLocalOs(navigator.userAgent || navigator.platform),
      { allHosts: hosts, portForwardingRules },
    )];
  }, [sessions, hosts, connection?.sessionId, portForwardingRules]);

  // 🧠 Ask the configured lead agent for its executor / execution-mode proposal.
  // Everything runs headlessly; the confirm card renders immediately in a
  // loading state, then fills in the proposal (or the deterministic fallback).
  const requestSquadProposal = useCallback((state: ModeConfirmState) => {
    const seq = ++proposalSeqRef.current;
    const ids = squadAgentOptions.map((option) => option.id);
    // 只把用户任务文本（不含 📎 内嵌正文）交给编队提案，避免 32k 正文拖慢 / 撑爆提案调用。
    const proposalTask = splitWorkspaceContextText(state.text).task || state.text;
    const fallback = localSquadProposal(proposalTask, ids, state.mode);
    const finish = (proposal: SquadProposal) => {
      if (proposalSeqRef.current !== seq) return;
      setModeConfirm((prev) => (prev ? { ...prev, proposal, proposalLoading: false } : prev));
    };
    const config = readHostCollabConfig();
    const host = (aiConfig?.externalAgents ?? []).find((agent) =>
      agent.id === config.hostAgentId && agent.enabled !== false && agent.available !== false);
    if (!host || ids.length === 0) {
      finish(fallback);
      return;
    }
    void (async () => {
      try {
        // 主持模型跟随该 Agent 的全局模型配置（2026-12-09），不再单独存一份。
        const modelId = aiConfig?.agentModelMap?.[host.id] || '';
        const raw = await runSupervisorBrainViaSdkAgent(
          host,
          modelId,
          SQUAD_PROPOSAL_SYSTEM,
          buildSquadProposalPrompt({ task: proposalTask, agents: squadAgentOptions, mode: state.mode }),
          undefined,
          undefined,
          { terminalSessions: proposalTerminalSessions, permissionMode: aiConfig?.globalPermissionMode as AIPermissionMode },
          { timeoutMs: 45_000 },
        );
        finish(parseSquadProposal(raw, ids) ?? fallback);
      } catch {
        finish(fallback);
      }
    })();
  }, [aiConfig, squadAgentOptions, proposalTerminalSessions]);

  const dispatchSend = useCallback((
    text: string,
    target: AiAssistantMode,
    agentId?: string,
    collabConfigOverride?: HostCollabConfig,
  ) => {
    // @agent 指定内置 Catty：协作模式只驱动外部 CLI（Catty 不是外部执行方），
    // 不能把 Catty 塞进协作编队；用户显式 @Catty 时按单代理直发 Catty 执行，
    // 绝不静默忽略 @ 指定（2026-12-22 用户报多模式下 @agent 不生效）。
    const effectiveTarget: AiAssistantMode = target === 'collab' && agentId === 'catty' ? 'auto' : target;
    if (effectiveTarget === 'collab') {
      // 协作模式：欢迎页发送不进普通聊天，改为激活聊天视图并把任务
      // 转交给协作控制台的输入框（window 事件桥，轻量无状态）。
      // The console only mounts once the panel is in collab mode, and its
      // listener is attached on mount — so switch mode FIRST (a sync render),
      // then dispatch on the next frame. Dispatching before the switch used to
      // drop the task silently: the console was not mounted yet, the bridge
      // event reached nobody, and the user had to type the task again.
      //
      // @外部 agent（2026-12-22）：指定该 agent 做主持，并保证它在执行者池里；
      // 否则协作编队会按旧配置把任务派给别的 agent，等于 @ 没写。
      let configForRun = collabConfigOverride;
      if (agentId) {
        const base = configForRun ?? readHostCollabConfig();
        configForRun = {
          ...base,
          hostAgentId: agentId,
          executorAgentIds: base.executorAgentIds.includes(agentId)
            ? base.executorAgentIds
            : [...base.executorAgentIds, agentId],
          autoSquad: false,
        };
        writeHostCollabConfig(configForRun);
      }
      setMode('collab');
      setSendRequest(null);
      setSendingFromWelcome(false);
      const dispatchCollabTask = () => {
        try {
          window.dispatchEvent(new CustomEvent('netcatty:collab-task', {
            detail: { text, ...(configForRun ? { config: configForRun, autoRun: true } : {}) },
          }));
        } catch {
          /* ignore */
        }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(dispatchCollabTask);
      else window.setTimeout(dispatchCollabTask, 0);
      return;
    }
    if (effectiveTarget !== mode) setMode(effectiveTarget);
    setSendRequest({ text, nonce: Date.now(), agentId, mode: effectiveTarget });
    setSendingFromWelcome(true);
  }, [mode, setMode, favoriteModels]);

  // A handoff mode (自主 / 协作) must not be re-routed to smart by the side
  // panel's smart-route confirm. The workbench already showed its own
  // ModeConfirmCard and the user explicitly confirmed the mode there.


  // 语义模式判定是异步的：判定期间锁住发送，防止连点触发多次 headless turn。
  const modeResolvingRef = useRef(false);

  const handleSend = useCallback(async (text: string) => {
    // 2026-12-25：包含 @收藏模型 的任务交给监督控制台执行分段协作 —— 它与
    // IDE 侧栏共用同一套 `parseSupervisorModelSegments` + 串行队列，避免
    // 工作台/IDE 两个入口对同一个 @模型给出不同结果。
    // 只解析用户任务部分，📎 内嵌正文里的 "@" 不参与。
    const { task: rawBody, context: rawContext } = splitWorkspaceContextText(text);
    if (favoriteModels.some((m) => rawBody.includes(`@${m.token}`))) {
      // 切到监督模式（setMode 会广播 netcatty:assistant-mode，让侧面板同步
      // 挂载 SupervisorSidePanel），再把原文交给面板的 composer，由面板自己
      // setDraft + handleComposerSend 启动分段协作。不要走 dispatchSend：
      // 那条通道会把文本直接塞进面板 composer DOM，而 SupervisorSidePanel
      // 读的是 React state draft，DOM 填入不会被看见，回复气泡就只会是
      // 一个空占位（“回复完之后内容消失”）。
      setMode('supervisor');
      setSendingFromWelcome(true);
      requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('netcatty:supervisor-start-text', {
          detail: { text },
        }));
      });
      return;
    }
    // @agent 设计执行方（2026-12-22 用户）：所有模式统一解析并从任务文本剥除。
    // 之前只在 监管/智能 分支解析，手动 自主/协作 分支把 @Catty 原样塞进任务、
    // agentId 也不传，导致「@agent 不生效」。
    // 只解析用户写的任务部分：📎 上下文块（可能内嵌文件正文）不参与 @agent 解析，
    // 否则正文里的 "@xxx" 会被误判成 mention 并从正文里剥掉。
    const { task: bodyText, context: contextSuffix } = splitWorkspaceContextText(text);
    const mention = parseAgentMention(bodyText, agentOptions);
    const mentionAgentId = mention?.agentId;
    const routingText = mention ? mention.cleanedText : bodyText;
    const taskText = contextSuffix ? `${routingText}${contextSuffix}` : routingText;
    if (!routingText) return;
    // 监管 (auto) mode: simple single-turn tasks go straight out — no exec-plan
    // confirm card. An @mention still designates the executor.
    if (mode === 'auto') {
      dispatchSend(taskText, 'auto', mentionAgentId);
      return;
    }
    // 智能模式 (2026-12-09 用户要求)：单任务不再强制弹「执行方案确认卡」。
    // - 路由到监管（auto）/ 监督（supervisor）→ 直接执行；
    // - 只有路由到协作（collab，需要多 agent 分配）才弹卡确认。
    // 手动选了自主 / 协作模式时仍弹卡（下面的 else 分支）。
    //
    // 模式判定（2026-12-10 用户要求）：交给主代理大模型按【语义意图】判断，
    // 不再用长度 / 分句数 / 关键词规则拍板。判定期间锁发送，失败兜底 auto。
    if (mode === 'smart') {
      if (modeResolvingRef.current) return;
      let routedMode: SemanticMode;
      modeResolvingRef.current = true;
      setSendingFromWelcome(true);
      try {
        const modeHostParams = {
          externalAgents: aiConfig?.externalAgents,
          agentModelMap: aiConfig?.agentModelMap,
          hostAgentId: readHostCollabConfig().hostAgentId,
        };
        const decision = await requestSemanticMode({
          task: routingText,
          host: resolveHostAgentForMode(modeHostParams),
          hosts: resolveSemanticModeHosts(modeHostParams),
          permissionMode: aiConfig?.globalPermissionMode as AIPermissionMode | undefined,
        });
        routedMode = decision.mode;
      } catch {
        // 理论上 requestSemanticMode 内部已吞掉所有异常；这里是最后一道保险。
        const fallback = classifyTaskMode(routingText).mode;
        routedMode = fallback === 'supervisor' || fallback === 'collab' ? fallback : 'auto';
      } finally {
        modeResolvingRef.current = false;
        setSendingFromWelcome(false);
      }
      if (routedMode === 'auto') {
        dispatchSend(taskText, 'auto', mentionAgentId);
        return;
      }
      if (routedMode === 'supervisor') {
        // Same executor hand-off as the confirm card: remember the @mention so
        // the supervisor console runs it with that agent.
        if (mentionAgentId) handleAgentSelect(mentionAgentId);
        dispatchSend(taskText, 'supervisor', mentionAgentId);
        return;
      }
      // collab: confirm mode / agents / allocation first.
      const next: ModeConfirmState = {
        text: taskText,
        mode: routedMode,
        source: 'smart',
        ...(mentionAgentId ? { agentId: mentionAgentId } : {}),
      };
      setModeConfirm({ ...next, proposal: null, proposalLoading: true });
      requestSquadProposal(next);
    } else {
      // 手动模式（自主 / 协作）：同样剥除 @agent 并携带 agentId，确认卡照常弹。
      setModeConfirm({
        text: taskText,
        mode,
        source: 'manual',
        ...(mentionAgentId ? { agentId: mentionAgentId } : {}),
      });
    }
  }, [mode, agentOptions, requestSquadProposal, dispatchSend, handleAgentSelect, aiConfig]);

  const handleModeConfirmRun = useCallback((target: AiAssistantMode) => {
    const text = modeConfirm?.text ?? '';
    const agentId = modeConfirm?.agentId;
    const proposal = modeConfirm?.proposal;
    proposalSeqRef.current += 1; // invalidate any in-flight proposal
    setModeConfirm(null);
    if (agentId) handleAgentSelect(agentId);
    let collabOverride: HostCollabConfig | undefined;
    if (target === 'collab' && modeConfirm?.source === 'smart' && agentId !== 'catty') {
      const base = readHostCollabConfig();
      // The collab runner drives external CLIs only; Catty is the built-in chat
      // agent and cannot be a headless executor.
      const externalIds = squadAgentOptions.filter((option) => !option.builtin).map((option) => option.id);
      const proposed = (proposal?.executorAgentIds ?? []).filter((id) => externalIds.includes(id));
      collabOverride = {
        ...base,
        hostAgentId: externalIds.includes(base.hostAgentId)
          ? base.hostAgentId
          : (agentId && externalIds.includes(agentId) ? agentId : base.hostAgentId),
        executorAgentIds: proposed.length ? proposed : externalIds,
        parallel: proposal ? proposal.parallel : base.parallel,
        // The lead agent already proposed the exact lineup — distribute over
        // that pool instead of re-picking from all enabled agents.
        autoSquad: false,
      };
      writeHostCollabConfig(collabOverride);
    }
    if (text) dispatchSend(text, target, agentId, collabOverride);
  }, [modeConfirm, dispatchSend, handleAgentSelect, squadAgentOptions]);

  const handleNewChat = useCallback(() => {
    if (!aiConfig || !connection) return;
    // 新建对话一律回到智能模式（用户 2026-12-08 要求）。
    setMode('smart');
    aiConfig.showDraftView(scopeKey);
    setSendRequest(null);
    setModeConfirm(null);
    setSendingFromWelcome(false);
  }, [aiConfig, connection, scopeKey, setMode]);

  // ---- Left rail state -------------------------------------------------
  const [railSearch, setRailSearch] = useState('');
  const [sessionMeta, setSessionMeta] = useState<Record<string, AiWorkbenchSessionMeta>>(() => readAiWorkbenchSessionMeta());
  // Persist the displayed conversation's bound workDir so its history folder
  // never drifts when the terminal later cd's elsewhere. Match by AI session id
  // (activeAiSession), NOT scope.targetId — reconnects replace PTY ids and break
  // targetId==chatScopeId equality on older conversations. Debounced so rapid
  // session switching never writes the previous connection's dir onto a new chat.
  const activeConnWorkDir = connection
    ? (connection.kind === 'server' ? (connection.workDir || '').trim() : (connection.path || '').trim())
    : '';
  useEffect(() => {
    if (!activeAiSession || !activeConnWorkDir || activeConnWorkDir === '~') return;
    const targetId = activeAiSession.id;
    const dirToSave = activeConnWorkDir;
    const timer = setTimeout(() => {
      setSessionMeta((prev) => {
        if (prev[targetId]?.manualWorkDir || prev[targetId]?.workDir === dirToSave) return prev;
        const next = { ...prev, [targetId]: { ...prev[targetId], workDir: dirToSave } };
        writeAiWorkbenchSessionMeta(next);
        return next;
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [activeAiSession?.id, activeConnWorkDir]);
  const [marketplaceOpen, setMarketplaceOpen] = useState(false);
  // 🌐 内置网页浏览浮层（当前 URL；null = 关闭）。入口在右侧「工作文件夹」面板。
  const [webViewer, setWebViewer] = useState<string | null>(null);
  const [webViewerNavSeq, setWebViewerNavSeq] = useState(0);

  // 2026-12-29 用户要求：对话框里的 http(s) 链接直接在工作台右侧侧边栏打开。
  // 链接点击在捕获阶段调用 preventDefault 标记已处理；非工作台区域不拦截，由路由回退外开。
  useEffect(() => {
    const onOpenInSidebar = (event: Event) => {
      const detail = (event as CustomEvent<{ url?: string; insideWorkbench?: boolean }>).detail;
      const url = detail?.url ?? '';
      if (!url || !/^https?:\/\//i.test(url) || !detail?.insideWorkbench) return;
      event.preventDefault();
      setAiWorkbenchPanelCollapsed(false);
      setWebViewer(url);
      setWebViewerNavSeq((seq) => seq + 1);
    };
    window.addEventListener(OPEN_WEB_IN_SIDEBAR_EVENT, onOpenInSidebar);
    return () => window.removeEventListener(OPEN_WEB_IN_SIDEBAR_EVENT, onOpenInSidebar);
  }, []);
  // 2026-12-07: preview tabs now live in a global store so the workbench folder
  // panel can render them inline (no fixed overlay covering the composer).
  const previewState = useSyncExternalStore(
    subscribeOfficePreview,
    getOfficePreviewSnapshot,
    getOfficePreviewSnapshot,
  );

  // 📊 In-panel Office preview: ask the AI side panel to open the file inline
  // (docx/xlsx/csv/pdf/text). Falls back to the system app otherwise.
  const dispatchOfficePreview = useCallback((localPath: string, fileName: string) => {
    if (officePreviewKindOf(fileName) === 'unsupported') return false;
    const detail = { path: localPath, name: fileName };
    const w = window as unknown as {
      __netcattyOfficePreviewReady?: boolean;
      __netcattyOfficePreviewPending?: { path: string; name: string } | null;
    };
    // The AI side panel may be hidden/unmounted: queue the request, ask the
    // (always-mounted) terminal layer to open the panel, then notify listeners
    // for the already-mounted case. The panel consumes the pending item on mount.
    w.__netcattyOfficePreviewPending = detail;
    window.dispatchEvent(new CustomEvent('netcatty:open-ai-panel'));
    window.dispatchEvent(new CustomEvent('netcatty:office-preview', { detail }));
    if (w.__netcattyOfficePreviewReady) w.__netcattyOfficePreviewPending = null;
    return true;
  }, []);

  // 📄 打开文件：本地 — 可预览类型在右侧边栏内嵌打开，其余用系统默认程序；远程经 SFTP 下载到临时目录再打开。
  const handleOpenLocalPath = useCallback(async (fullPath: string, name?: string) => {
    const fileName = name || fullPath.split(/[\\/]/).pop() || fullPath;
    if (dispatchOfficePreview(fullPath, fileName)) return;
    const bridge = (window as unknown as { netcatty?: { openPath?: (path: string) => Promise<{ success?: boolean; error?: string }> } }).netcatty;
    if (!bridge?.openPath) {
      toast.error(t('aiWorkbench.docOpenUnavailable'));
      return;
    }
    try {
      // preload resolves to { success, error } from netcatty:openPath.
      const result = await bridge.openPath(fullPath);
      if (result?.error) toast.error(t('aiWorkbench.docOpenFailed', { error: result.error }));
    } catch (err) {
      toast.error(t('aiWorkbench.docOpenFailed', { error: String(err) }));
    }
  }, [t, dispatchOfficePreview]);

  const handleOpenRemoteFile = useCallback(async (fullPath: string, name: string) => {
    if (!connection || connection.kind !== 'server') return;
    const bridge = (window as unknown as {
      netcatty?: {
        openSftpForSession?: (sessionId: string) => Promise<string>;
        downloadSftpToTempWithProgress?: (sftpId: string, remotePath: string, fileName: string, encoding: string, transferId: string) => Promise<{ localPath: string; cancelled?: boolean }>;
        closeSftp?: (sftpId: string) => Promise<void>;
        openPath?: (path: string) => Promise<{ success?: boolean; error?: string }>;
      };
    }).netcatty;
    if (!bridge?.openSftpForSession || !bridge?.downloadSftpToTempWithProgress || !bridge?.openPath) {
      toast.error(t('aiWorkbench.docOpenUnavailable'));
      return;
    }
    let sftpId: string | null = null;
    try {
      toast.info(t('aiWorkbench.downloadingFile', { name }));
      sftpId = await bridge.openSftpForSession(connection.sessionId);
      const result = await bridge.downloadSftpToTempWithProgress(
        sftpId,
        fullPath,
        name,
        'binary',
        `workbench-open-${Date.now().toString(36)}`,
      );
      if (!result?.localPath) {
        toast.error(t('aiWorkbench.docOpenFailed', { error: name }));
        return;
      }
      // 📊 Previewable types open inline in the AI side panel.
      if (dispatchOfficePreview(result.localPath, name)) return;
      const openResult = await bridge.openPath(result.localPath);
      if (openResult?.error) toast.error(t('aiWorkbench.docOpenFailed', { error: openResult.error }));
    } catch (err) {
      toast.error(t('aiWorkbench.docOpenFailed', { error: String(err) }));
    } finally {
      if (sftpId) {
        try { await bridge.closeSftp?.(sftpId); } catch { /* best-effort */ }
      }
    }
  }, [connection, t, dispatchOfficePreview]);
  const [skills, setSkills] = useState<UserSkillOption[]>([]);
  const [externalSkills, setExternalSkills] = useState<WorkbenchExternalSkill[]>([]);
  const [skillsVersion, setSkillsVersion] = useState(0);

  const refreshSkills = useCallback(() => setSkillsVersion((version) => version + 1), []);

  useEffect(() => {
    let cancelled = false;
    getFolderBridge()?.aiUserSkillsGetStatus?.()
      .then((status) => {
        if (cancelled) return;
        const options = (status?.ok && Array.isArray(status.skills) ? status.skills : [])
          .filter((skill) => skill.status === 'ready' && skill.slug)
          .map((skill) => ({ id: skill.id, slug: skill.slug, name: skill.name, description: skill.description }));
        setSkills(options);
        setExternalSkills(Array.isArray(status?.externalSkills) ? status.externalSkills : []);
      })
      .catch(() => { if (!cancelled) { setSkills([]); setExternalSkills([]); } });
    return () => { cancelled = true; };
  }, [skillsVersion]);

  const toggleSessionMeta = useCallback((sessionId: string, field: 'pinned' | 'favorite') => {
    setSessionMeta((prev) => {
      const current = prev[sessionId] ?? {};
      const next = { ...prev, [sessionId]: { ...current, [field]: !current[field] } };
      writeAiWorkbenchSessionMeta(next);
      return next;
    });
  }, []);

  const handleMoveSessionFolder = useCallback((sessionId: string, workDir: string) => {
    const dir = workDir.trim();
    if (!dir) return;
    setSessionMeta((prev) => {
      const next = { ...prev, [sessionId]: { ...prev[sessionId], workDir: dir, manualWorkDir: true } };
      writeAiWorkbenchSessionMeta(next);
      return next;
    });
  }, []);

  const getSessionFolderCandidates = useCallback((sessionId: string): string[] => {
    const ai = aiSessions.find((s) => s.id === sessionId);
    const targetId = ai?.scope?.targetId || '';
    const dossierHostId = readAiWorkbenchConnectionDossiers()[targetId]?.hostId
      ?? sessions.find((s) => s.id === targetId)?.hostId
      ?? ai?.scope?.hostIds?.[0];
    const dirs = new Set<string>();
    for (const d of Object.values(readAiWorkbenchConnectionDossiers())) {
      if (d.kind === 'server' && d.workDir && (!dossierHostId || d.hostId === dossierHostId)) dirs.add(d.workDir);
    }
    for (const s of sessions) {
      if (dossierHostId && s.hostId === dossierHostId && s.lastCwd) dirs.add(s.lastCwd);
    }
    const cur = getAiWorkbenchState().connection;
    const curDir = cur?.kind === 'server' && cur.workDir ? cur.workDir : '';
    const sorted = [...dirs].sort();
    if (curDir) return [curDir, ...sorted.filter((d) => d !== curDir)];
    return sorted;
  }, [aiSessions, sessions]);

  // History as a three-level tree: server (group-name) → workspace (project
  // folder name) → session. Sessions whose terminal is gone stay greyed out.
  const historyServers = useMemo<HistoryServerNode[]>(() => buildHistoryTree({
    aiSessions: aiSessions as AISession[],
    sessions,
    hosts,
    sessionMeta,
    dossiers: readAiWorkbenchConnectionDossiers(),
    chatAnchor: connection?.chatScopeId ?? connection?.sessionId ?? '',
    liveSessionId: connection?.sessionId,
    activeWorkDir: activeConnWorkDir || undefined,
    activeAiSessionId: activeAiSessionId ?? undefined,
    localLabel: t('aiWorkbench.historyGroupLocal'),
    lostLabel: t('aiWorkbench.historyGroupLost'),
    query: railSearch,
  }), [aiSessions, sessions, hosts, sessionMeta, activeConnWorkDir, activeAiSessionId, connection?.sessionId, connection?.chatScopeId, railSearch, t]);

  const handleOpenHistorySession = useCallback((sessionId: string) => {
    if (!aiConfig) return;
    if (sessionId === '__new__') {
      handleNewChat();
      return;
    }
    const session = aiSessions.find((candidate) => candidate.id === sessionId);
    if (!session || session.scope?.type !== 'terminal' || !session.scope.targetId) return;
    const tid = session.scope.targetId;
    const term = sessions.find((candidate) => candidate.id === tid);
    const anchor = connection?.chatScopeId ?? connection?.sessionId;
    const liveCurrent = connection
      ? sessions.find((candidate) => candidate.id === connection.sessionId)
      : undefined;
    // Rebind the workbench connection when the chat lives on another
    // server/local folder, so its terminal becomes the active context.
    if (term && tid !== connection?.sessionId) {
      const host = hosts.find((candidate) => candidate.id === term.hostId);
      const isLocal = term.hostId === 'local' || Boolean(term.localShellName) || host?.protocol === 'local';
      if (isLocal) {
        setAiWorkbenchConnection({ kind: 'local', path: term.localStartDir || '~', sessionId: tid });
      } else if (host) {
        const dossierWorkDir = readAiWorkbenchConnectionDossiers()[tid]?.workDir;
        setAiWorkbenchConnection({ kind: 'server', hostId: term.hostId, sessionId: tid, workDir: dossierWorkDir });
      } else {
        return;
      }
    } else if (!term && !(tid === anchor && liveCurrent)) {
      // Lost terminal — including the stale "current" connection whose PTY is
      // gone. Try to reconnect from the persisted dossier, the session's host
      // fingerprints, then fall back to a hint. A fresh PTY gets a new id;
      // chatScopeId keeps the old tid so this conversation (and its history
      // group) stays anchored and continueable.
        const dossiers = readAiWorkbenchConnectionDossiers();
        let recipe: Omit<AiWorkbenchConnectionDossier, 'updatedAt'> | undefined = dossiers[tid];
        if (!recipe) {
          const hostIds = session.scope.hostIds;
          const matchedHost = Array.isArray(hostIds)
            ? hosts.find((candidate) => hostIds.includes(candidate.id))
            : undefined;
          if (matchedHost) recipe = { kind: 'server', hostId: matchedHost.id };
        }
        if (!recipe) {
          toast.info(t('aiWorkbench.historyReconnectHint'));
          return;
        }
        if (recipe.kind === 'local' && recipe.path) {
          const newId = onCreateLocalTerminal(undefined, { localStartDir: recipe.path, hidden: true, activate: false });
          if (typeof newId !== 'string' || !newId) {
            toast.error(t('aiWorkbench.historyReconnectFailed'));
            return;
          }
          rememberAiWorkbenchConnectionDossier(newId, { kind: 'local', path: recipe.path });
          setAiWorkbenchConnection({ kind: 'local', path: recipe.path, sessionId: newId, chatScopeId: tid });
        } else if (recipe.kind === 'server' && recipe.hostId) {
          const host = hosts.find((candidate) => candidate.id === recipe!.hostId);
          if (!host) {
            toast.info(t('aiWorkbench.historyReconnectHint'));
            return;
          }
          const newId = onConnectHost(host);
          if (typeof newId !== 'string' || !newId) {
            toast.error(t('aiWorkbench.historyReconnectFailed'));
            return;
          }
          rememberAiWorkbenchConnectionDossier(newId, { kind: 'server', hostId: host.id, workDir: recipe.workDir });
          setAiWorkbenchConnection({ kind: 'server', hostId: host.id, sessionId: newId, workDir: recipe.workDir, chatScopeId: tid });
        } else {
          toast.info(t('aiWorkbench.historyReconnectHint'));
          return;
        }
        toast.success(t('aiWorkbench.historyReconnected'));
    }
    aiConfig.setActiveSessionId(`terminal:${tid}`, sessionId);
    aiConfig.showSessionView(`terminal:${tid}`, sessionId);
    setSendRequest(null);
    setSendingFromWelcome(false);
  }, [aiConfig, aiSessions, sessions, hosts, connection?.sessionId, connection?.chatScopeId, handleNewChat, onConnectHost, onCreateLocalTerminal, t]);

  const handleRenameHistorySession = useCallback((sessionId: string, title: string) => {
    if (!aiConfig) return;
    aiConfig.updateSessionTitle(sessionId, title);
  }, [aiConfig]);

  const handleDeleteHistorySession = useCallback((sessionId: string) => {
    if (!aiConfig || !connection) return;
    const anchor = connection.chatScopeId ?? connection.sessionId;
    const scopeKeyForDelete = `terminal:${anchor}`;
    aiConfig.deleteSession(sessionId, scopeKeyForDelete);
    setSessionMeta((prev) => {
      if (!prev[sessionId]) return prev;
      const next = { ...prev };
      delete next[sessionId];
      writeAiWorkbenchSessionMeta(next);
      return next;
    });
    if (activeAiSessionId === sessionId) {
      aiConfig.showDraftView(scopeKeyForDelete);
      setSendRequest(null);
      setSendingFromWelcome(false);
    }
    toast.success(t('aiWorkbench.historyDeleted'));
  }, [aiConfig, connection, activeAiSessionId, t]);

  const installedSlugs = useMemo(() => new Set(skills.map((skill) => skill.slug)), [skills]);

  const handleMarketInstall = useCallback(async (skill: WorkbenchMarketSkill): Promise<boolean> => {
    const bridge = getFolderBridge();
    if (!bridge?.aiUserSkillsInstall) return false;
    try {
      const result = await bridge.aiUserSkillsInstall(skill.name, skill.description, skill.content);
      if (result?.ok) {
        refreshSkills();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [refreshSkills]);

  const handleSkillDelete = useCallback(async (slug: string): Promise<boolean> => {
    const bridge = getFolderBridge();
    if (!bridge?.aiUserSkillsDelete) return false;
    try {
      const result = await bridge.aiUserSkillsDelete(slug);
      if (result?.ok) {
        refreshSkills();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [refreshSkills]);

  const handleExternalSkillDelete = useCallback(async (id: string): Promise<boolean> => {
    const bridge = getFolderBridge();
    if (!bridge?.aiUserSkillsDeleteExternal) return false;
    try {
      const result = await bridge.aiUserSkillsDeleteExternal(id);
      if (result?.ok) {
        refreshSkills();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [refreshSkills]);

  const handleGithubSkillInstall = useCallback(async (repo: string): Promise<{ ok: boolean; slug?: string; statusCode?: number }> => {    const bridge = getFolderBridge();
    if (!bridge?.aiUserSkillsGithubFetch || !bridge?.aiUserSkillsInstall) {
      return { ok: false };
    }
    try {
      const fetched = await bridge.aiUserSkillsGithubFetch(repo);
      if (!fetched?.ok || !fetched.content) {
        return { ok: false, statusCode: fetched?.statusCode };
      }
      const installed = await bridge.aiUserSkillsInstall(fetched.name || fetched.repo, fetched.description || '', fetched.content);
      if (installed?.ok) {
        refreshSkills();
        return { ok: true, slug: fetched.slug };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }, [refreshSkills]);

  if (!aiConfig) return null;

  return (
    <div data-ai-workbench-page="true" className="absolute inset-0 z-20 flex bg-background">
      <WorkbenchLeftRail
        t={t}
        collapsed={railCollapsed}
        onToggleCollapsed={() => setAiWorkbenchRailCollapsed(!railCollapsed)}
        servers={historyServers}
        activeSessionId={activeAiSessionId}
        search={railSearch}
        onSearchChange={setRailSearch}
        onOpenSession={handleOpenHistorySession}
        onTogglePin={(sessionId) => toggleSessionMeta(sessionId, 'pinned')}
        onToggleFavorite={(sessionId) => toggleSessionMeta(sessionId, 'favorite')}
        onDeleteSession={handleDeleteHistorySession}
        onRenameSession={handleRenameHistorySession}
        onMoveSessionFolder={handleMoveSessionFolder}
        getFolderCandidates={getSessionFolderCandidates}
        onOpenMarketplace={() => setMarketplaceOpen(true)}
      />

      <div className="relative flex min-w-0 flex-1 flex-col">
        {connection && boundSession && (
          <WorkbenchChat
            key={connection.chatScopeId || connection.sessionId}
            session={boundSession}
            host={boundHost}
            hosts={hosts}
            portForwardingRules={portForwardingRules}
            isVisible={activeTabId === 'ai-workbench'}
            externalSendRequest={sendRequest}
            assistantModeOverride={sendRequest ? sendRequest.mode : mode}
            onAssistantModeChangeOverride={setMode}
            chatScopeTargetId={connection.chatScopeId}
            extraTerminalSessions={localShellTerminalSessions}
            workspaceFolder={workspaceFolder}
          />
        )}

        {!chatActive && !sendingFromWelcome && (
          <WorkbenchWelcome
            t={t}
            connectedLabel={connectedLabel}
            isConnected={Boolean(connection && boundSession)}
            mode={mode}
            onModeChange={setMode}
            permissionMode={aiConfig.globalPermissionMode}
            onPermissionChange={aiConfig.setGlobalPermissionMode}
            onOpenFolderPanel={() => setAiWorkbenchPanelCollapsed(false)}
            hosts={hosts}
            sessions={sessions}
            connection={connection}
            onConnectServer={handleConnectServer}
            onConnectLocal={handleConnectLocal}
            onDisconnect={handleDisconnect}
            localShellEnabled={Boolean(localShellSession)}
            onToggleLocalShell={toggleLocalShell}
            onSelectWorkDir={handleSelectWorkDir}
            workspaceFolder={workspaceFolder}
            onSend={handleSend}
            modelLabel={modelLabel}
            modelProviders={modelProviders}
            modelPresets={modelPresets}
            modelPrefsScope={workbenchAgentId}
            selectedProviderId={isCattyWorkbench ? cattyAgentProvider?.id : undefined}
            selectedModelId={selectedModelId}
            onProviderModelSelect={handleProviderModelSelect}
            onModelSelect={handleExternalModelSelect}
            currentAgentId={workbenchAgentId}
            agentLabel={agentLabel}
            agentOptions={agentOptions}
            externalAgents={aiConfig?.externalAgents ?? []}
            onAgentSelect={handleAgentSelect}
            providers={aiConfig?.providers ?? []}
            activeModelId={aiConfig?.activeModelId}
            isCattyWorkbench={isCattyWorkbench}
          />
        )}
      </div>

      <WorkbenchFolderPanel
        t={t}
        hosts={hosts}
        sessions={sessions}
        collapsed={panelCollapsed}
        onToggleCollapsed={() => setAiWorkbenchPanelCollapsed(!panelCollapsed)}
        panelWidth={panelWidth}
        panelResizing={isPanelResizing}
        onPanelResizeStart={handlePanelResizeStart}
        onPanelResizeReset={handlePanelResizeReset}
        connection={connection}
        onBrowseWeb={() => setWebViewer(DEFAULT_WEBVIEWER_URL)}
        webViewer={webViewer}
        webViewerNavSeq={webViewerNavSeq}
        onCloseWebViewer={() => setWebViewer(null)}
        previewTabs={previewState.tabs}
        previewActivePath={previewState.activePath}
        onSelectPreview={activateOfficePreview}
        onClosePreview={closeOfficePreviewTab}
        onCloseAllPreviews={closeAllOfficePreviews}
        onOpenLocalPath={handleOpenLocalPath}
        onOpenRemoteFile={handleOpenRemoteFile}
        onAddFileToChat={handleAddFileToChat}
      />

      {marketplaceOpen && (
        <WorkbenchMarketplace
          t={t}
          installedSlugs={installedSlugs}
          externalSkills={externalSkills}
          onInstall={handleMarketInstall}
          onDeleteSkill={handleSkillDelete}
          onDeleteExternalSkill={handleExternalSkillDelete}
          onGithubInstall={handleGithubSkillInstall}
          onClose={() => setMarketplaceOpen(false)}
        />
      )}

      {modeConfirm && (
        <ModeConfirmCard
          t={t}
          text={modeConfirm.text}
          proposedMode={modeConfirm.mode}
          source={modeConfirm.source}
          specifiedAgentId={modeConfirm.agentId}
          agentOptions={agentOptions}
          collabConfig={collabConfigForConfirm}
          proposal={modeConfirm.proposal}
          proposalLoading={modeConfirm.proposalLoading}
          onConfirm={handleModeConfirmRun}
          onCancel={() => setModeConfirm(null)}
        />
      )}

    </div>
  );
};

export const AiWorkbenchPage: React.FC<AiWorkbenchPageProps> = (props) => (
  <AIStateProvider>
    <WorkbenchInner {...props} />
  </AIStateProvider>
);

export default AiWorkbenchPage;
