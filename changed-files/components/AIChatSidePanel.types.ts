import type {
  AIDraft,
  AIPanelView,
  AIPermissionMode,
  AIToolIntegrationMode,
  AISession,
  AISessionScope,
  ChatMessage,
  ExternalAgentConfig,
  ProviderConfig,
  WebSearchConfig,
} from '../infrastructure/ai/types';
import type { AIQuickMessage } from '../infrastructure/ai/quickMessages';
import type { ExecutorContext } from '../infrastructure/ai/cattyAgent/executor';
import type { AiAssistantMode } from '../application/state/supervisorLayoutPrefs';
import type { Host, Snippet, VaultNote } from '../types';

// -------------------------------------------------------------------
// Props
// -------------------------------------------------------------------

export interface AIChatSidePanelProps {
  // Session state (per-scope)
  sessions: AISession[];
  activeSessionIdMap: Record<string, string | null>;
  draftsByScope: Partial<Record<string, AIDraft>>;
  panelViewByScope: Partial<Record<string, AIPanelView>>;
  setActiveSessionId: (scopeKey: string, id: string | null) => void;
  ensureDraftForScope: (scopeKey: string, agentId: string) => void;
  updateDraft: (
    scopeKey: string,
    fallbackAgentId: string,
    updater: (draft: AIDraft) => AIDraft,
  ) => void;
  showDraftView: (scopeKey: string) => void;
  showSessionView: (scopeKey: string, sessionId: string) => void;
  clearDraftForScope: (scopeKey: string) => void;
  addDraftFiles: (scopeKey: string, fallbackAgentId: string, inputFiles: File[]) => Promise<void>;
  removeDraftFile: (scopeKey: string, fallbackAgentId: string, fileId: string) => void;
  createSession: (scope: AISessionScope, agentId?: string) => AISession;
  /** Branch chats: copy an existing session's history (optionally cut at `uptoMessageId`, inclusive) into a new session. */
  createBranchSession: (sourceSessionId: string, options?: { uptoMessageId?: string }) => AISession | null;
  deleteSession: (sessionId: string, scopeKey?: string) => void;
  updateSessionTitle: (sessionId: string, title: string) => void;
  updateSessionExternalSessionId: (sessionId: string, externalSessionId: string | undefined) => void;
  addMessageToSession: (sessionId: string, message: ChatMessage) => void;
  updateLastMessage: (
    sessionId: string,
    updater: (msg: ChatMessage) => ChatMessage,
  ) => void;
  updateMessageById: (
    sessionId: string,
    messageId: string,
    updater: (msg: ChatMessage) => ChatMessage,
  ) => void;
  truncateMessagesFrom?: (sessionId: string, messageId: string) => string | null;
  persistContextCompaction: (
    sessionId: string,
    compaction: import('../infrastructure/ai/types').AISessionContextCompaction,
  ) => void;
  // Provider config
  providers: ProviderConfig[];
  activeProviderId: string;
  activeModelId: string;

  // Agent info
  defaultAgentId: string;
  toolIntegrationMode: AIToolIntegrationMode;
  externalAgents: ExternalAgentConfig[];
  setExternalAgents?: (value: ExternalAgentConfig[] | ((prev: ExternalAgentConfig[]) => ExternalAgentConfig[])) => void;
  agentModelMap: Record<string, string>;
  setAgentModel: (agentId: string, modelId: string) => void;
  agentProviderMap: Record<string, string>;
  setAgentProvider: (agentId: string, providerId: string) => void;
  agentThinkingMap: Record<string, string>;
  setAgentThinking: (agentId: string, thinkingLevel: string) => void;
  updateProvider?: (id: string, updates: Partial<ProviderConfig>) => void;

  // Safety
  globalPermissionMode: AIPermissionMode;
  setGlobalPermissionMode?: (mode: AIPermissionMode) => void;
  commandBlocklist?: string[];
  commandTimeout?: number;
  responseIdleTimeout?: number;
  maxIterations?: number;

  // Web search
  webSearchConfig?: WebSearchConfig | null;

  // Quick messages (slash prompts)
  quickMessages?: AIQuickMessage[];

  // Context
  scopeType: 'terminal' | 'workspace';
  scopeTargetId?: string;
  scopeHostIds?: string[];
  scopeLabel?: string;
  /** Workspace focused pane; preferred when inheriting AI chat after merge. */
  focusedSessionId?: string;

  // Terminal session context (from parent)
  terminalSessions?: Array<{
    sessionId: string;
    hostId: string;
    hostname: string;
    label: string;
    os?: string;
    username?: string;
    protocol?: string;
    shellType?: string;
    deviceType?: string;
    connected: boolean;
  }>;
  resolveExecutorContext?: (scope: {
    type: 'terminal' | 'workspace';
    targetId?: string;
    label?: string;
  }) => ExecutorContext;

  // Visibility
  isVisible?: boolean;

  // Vault artifact navigation (from AI chat tool results)
  notes?: VaultNote[];
  /** Workspace folder for the @file mention picker (workbench surfaces only). */
  workspaceFolder?: { rootPath: string; isRemote: boolean; sessionId?: string };
  /** Workspace files currently offered in the @file mention picker. */
  workspaceFilesForMention?: Array<{ token: string; path: string }>;
  /** Callback when the user picks a workspace file from the @ mention menu. */
  onMentionWorkspaceFile?: (file: { token: string; path: string }) => void;
  /** Attach the file inline AND as a first-class attachment (chat mode). */
  hosts?: Host[];
  snippets?: Snippet[];
  onOpenVaultNote?: (noteId: string) => void;
  onOpenVaultHost?: (hostId: string) => void;
  onOpenVaultSnippet?: (snippetId: string) => void;
  onOpenVaultSection?: (section: 'notes' | 'hosts' | 'snippets') => void;

  // Workbench-style external drivers: a parent surface (e.g. AI workbench
  // welcome screen) can drive this panel without reaching into its DOM.
  /** Bump `nonce` with the text to programmatically send one message. */
  /**
   * `mode` is the mode the sending surface (AI workbench card) already had the
   * user confirm. It must win over this panel's local assistant-mode mirror,
   * which is synced by an event and lags a same-tick dispatch by one render.
   */
  externalSendRequest?: { text: string; nonce: number; agentId?: string; mode?: AiAssistantMode } | null;
  /** Override the persisted assistant mode (监管模式 / 自主模式) for this surface. */
  assistantModeOverride?: AiAssistantMode;
  /** Receives mode changes instead of writing the global persisted preference. */
  onAssistantModeChangeOverride?: (mode: AiAssistantMode) => void;
  /** 🧩 Workbench-only: render the current working combination (roles + models)
   *  summary strip directly below the composer toolbar. */
  workbenchSquadBar?: boolean;
}

// -------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------

// -------------------------------------------------------------------
// Component
// -------------------------------------------------------------------
