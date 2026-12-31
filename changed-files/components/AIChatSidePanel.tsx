

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useI18n } from '../application/i18n/I18nProvider';
import { useWindowControls } from '../application/state/useWindowControls';
import type {
  AIDraft,
  AIPanelView,
  AgentModelPreset,
  AISession,
  AISessionScope,
  UploadedFile,
  DiscoveredAgent,
  ExternalAgentConfig,
} from '../infrastructure/ai/types';
import type { VaultNote } from '../domain/models';
import type { ExecutorContext } from '../infrastructure/ai/cattyAgent/executor';
import {
  filterAgentModelPresetsForCliVersion,
  getAgentModelPresets,
  getDynamicAgentModels,
  resolveAgentCliVersion,
  resolveAgentModelSelection,
} from '../infrastructure/ai/types';
import { getExternalAgentSdkBackend, getManualAgentCommand, matchesManagedAgentConfig } from '../infrastructure/ai/managedAgents';
import { useDynamicAgentModelsVersion } from '../infrastructure/ai/externalModelCatalog';
import { classifyTaskMode, parseAgentMention, planTaskPhases, type SmartPhase } from '../application/ai/taskRouter';
import {
  requestSemanticMode,
  resolveHostAgentForMode,
  resolveSemanticModeHosts,
  type SemanticMode,
} from '../application/ai/semanticModeRouter';
import type { AIPermissionMode } from '../infrastructure/ai/types';
import { ModeConfirmCard } from './ai/ModeConfirmCard';
import { readHostCollabConfig, writeHostCollabConfig, type HostCollabConfig } from '../infrastructure/ai/hostCollab';
import { toast } from './ui/toast';
import { useAgentDiscovery } from '../application/state/useAgentDiscovery';
import {
  getReadyUserSkillOptions,
  getNextSelectedUserSkillSlugsMap,
  type UserSkillOption,
} from './ai/userSkillsState';
import { subscribeUserSkillsStatusChanged } from './ai/userSkillsStatusEvents';
import {
  applyDraftEntrySelection,
  applyHistorySessionSelection,
  resolveDisplayedPanelView,
  resolveDisplayedSession,
  shouldForceDraftViewSync,
} from './ai/aiPanelViewState';
import {
  endSendForKey,
  tryBeginSendForKey,
} from './ai/draftSendGate';
import { draftsByScopeEqualIgnoringComposerText, selectDraftForAgentSwitch } from '../application/state/aiDraftState';
import { sanitizeContextWindow } from '../infrastructure/ai/contextCompaction';
import {
  buildPromptWithTerminalSelectionAttachments,
  isInlineTextAttachment,
} from '../application/state/terminalSelectionAttachment';
import { createVaultNoteAttachment, isVaultNoteAttachment, vaultNoteReferencesFit } from '../application/state/vaultNoteAttachment';
import {
  readAIPanelFontScale,
  stepAIPanelFontScale,
  writeAIPanelFontScale,
} from '../application/state/aiPanelFontScale';
import {
  readAIPanelLineDensity,
  toggleAIPanelLineDensity,
  writeAIPanelLineDensity,
  type AIPanelLineDensity,
} from '../application/state/aiPanelLineDensity';
import {
  AI_CHAT_FONT_SIZES,
  AI_TEXT_LINE_HEIGHTS,
  applyAiTypographyCssVars,
  readAiChatFontSize,
  readAiTextLineHeight,
  writeAiChatFontSize,
  writeAiTextLineHeight,
} from '../application/state/aiPanelTypography';
import { useCodexConfigModel } from '../application/state/useCodexConfigModel';
import {
  useAIChatStreaming,
  getNetcattyBridge,
  isAIChatSessionStreaming,
  type DefaultTargetSessionHint,
} from '../application/state/useAIChatStreaming';
import { getScopedHistorySessions } from './ai/scopedHistorySessions';
import { resolveInheritedAIActiveSessionId } from '../domain/aiWorkspaceScopeInherit';
import { aiSessionIdSetEqual, exactScopeAISessionsEqual } from '../domain/aiSessionsForScope';
import { buildExternalAgentHistoryMessagesForBridge } from './ai/externalAgentHistory';
import { canSendWithAgent, canJoinSquad, findEnabledExternalAgent } from './ai/agentSendEligibility';
import { splitWorkspaceContextText } from './ai/workspaceFileUtils';
import {
  listWorkspaceFilesForMention,
  buildWorkspaceFileContextMessage,
  type WorkspaceFileBridge,
  type WorkspaceFileMention,
  type WorkspaceFileTarget,
} from '../application/ai/workspaceFileContext';
import { useAgentDetection } from '../application/state/agentDetectionStore';
import {
  getIdeWorkspace,
  ideWorkspaceTarget,
  subscribeIdeWorkspace,
  type IdeWorkspace,
} from '../application/state/ideWorkspaceStore';
import { IdeWorkspacePicker } from './ai/IdeWorkspacePicker';
import { registerGrantPersister } from '../infrastructure/ai/shared/approvalGate';
import { stopAgentTurn } from '../infrastructure/ai/harness/agentStop';
import { getAgentRuntime } from '../infrastructure/ai/harness/globalAgentRuntime';
import { useAIPermissionGrantsState } from '../application/state/useAIPermissionGrantsState';
import { useMonitorBridge } from '../application/state/useMonitorBridge';
import { useConversationExport } from './ai/hooks/useConversationExport';
import { useAgentContextUsage } from '../application/state/useAgentCompactionUi';
import type { AIChatSidePanelProps } from './AIChatSidePanel.types';
import {
  buildCursorListModelsAgentEnv,
  buildSdkRuntimeModelCacheKey,
  sdkRuntimeModelCache,
  generateId,
  agentModelPresetsShallowEqual,
  mergeFallbackThinkingLevels,
  normalizeStoredAgentModelSelection,
  normalizeSdkRuntimeModelPresets,
  shouldAdoptSdkCurrentModel,
  shouldLoadSdkRuntimeModels,
  shouldUseStoredAgentModel,
  type SdkRuntimeModelCatalog,
} from './AIChatSidePanelHelpers';
import { AIChatPanelContent } from './AIChatPanelContent';
import { SupervisorSidePanel } from './ai/SupervisorSidePanel';
import { useProviderModelNames } from './ai/useProviderModelNames';
import { CollabSidePanel } from './ai/CollabSidePanel';
import { composeAgentModelSelection, splitModelEffort } from '../infrastructure/ai/agentEffortPrefs';
import { SupervisorRunHistoryDrawer } from './ai/SupervisorRunHistoryDrawer';
import {
  readAiAssistantMode,
  readSupervisorBrainModelChoice,
  readSupervisorTaskModelChoice,
  writeAiAssistantMode,
  writeSupervisorBrainModelChoice,
  writeSupervisorTaskModelChoice,
  type AiAssistantMode,
  type SupervisorBrainModelChoice,
  type SupervisorModelPoolEntry,
  type SupervisorTaskModelChoice,
} from '../application/state/supervisorLayoutPrefs';
import { supervisorActions, supervisorSessionStore, useSupervisorSession } from '../application/state/supervisorSessionStore';
import { TERMINAL_SIDE_PANEL_INNER_HEADER_CLASS } from './terminalLayer/terminalSidePanelChrome';
import {
  getAIPanelProfilerProps,
  profileAIPanelCalculation,
} from './ai/aiPanelDiagnostics';
import { scheduleWhenAiComposerIdle, warmAiMarkdownRenderer } from './ai/aiMarkdownWarmup';

type UserSkillsStatusResult = { ok: boolean; skills?: Array<{
  id: string;
  slug: string;
  name: string;
  description: string;
  status: 'ready' | 'warning';
}> } | null;
type UserSkillsStatusLoadResult = UserSkillsStatusResult | undefined;
type SdkRuntimeModelTarget = {
  agentId: string;
  cacheKey: string;
  sdkBackend: string;
  agentEnv?: Record<string, string>;
  agentCommand?: string;
  codexRuntime?: 'sdk' | 'app-server';
};
type SteerWarning = {
  reason: 'not-steerable' | 'busy' | 'inactive' | 'unsupported' | 'cancelled' | 'failed';
  turnKind?: 'review' | 'compact';
};

const USER_SKILLS_STATUS_CACHE_TTL_MS = 60_000;
let userSkillsStatusCache: {
  version: number;
  result: UserSkillsStatusResult;
  updatedAt: number;
} | null = null;
let userSkillsStatusPromise: {
  version: number;
  promise: Promise<UserSkillsStatusLoadResult>;
} | null = null;
let userSkillsStatusCacheVersion = 0;

function invalidateUserSkillsStatusCache() {
  userSkillsStatusCacheVersion += 1;
  userSkillsStatusCache = null;
  userSkillsStatusPromise = null;
}

if (typeof window !== 'undefined') {
  subscribeUserSkillsStatusChanged(invalidateUserSkillsStatusCache);
}

function loadUserSkillsStatus(
  bridge: ReturnType<typeof getNetcattyBridge>,
): Promise<UserSkillsStatusLoadResult> {
  const requestVersion = userSkillsStatusCacheVersion;
  if (!bridge?.aiUserSkillsGetStatus) {
    userSkillsStatusCache = { version: requestVersion, result: null, updatedAt: Date.now() };
    return Promise.resolve(null);
  }

  if (
    userSkillsStatusCache
    && userSkillsStatusCache.version === requestVersion
    && Date.now() - userSkillsStatusCache.updatedAt < USER_SKILLS_STATUS_CACHE_TTL_MS
  ) {
    return Promise.resolve(userSkillsStatusCache.result);
  }

  if (!userSkillsStatusPromise || userSkillsStatusPromise.version !== requestVersion) {
    const promise = bridge.aiUserSkillsGetStatus()
      .then((result) => {
        if (userSkillsStatusCacheVersion !== requestVersion) return undefined;
        userSkillsStatusCache = { version: requestVersion, result, updatedAt: Date.now() };
        return result;
      })
      .catch(() => {
        if (userSkillsStatusCacheVersion !== requestVersion) return undefined;
        userSkillsStatusCache = { version: requestVersion, result: null, updatedAt: Date.now() };
        return null;
      })
      .finally(() => {
        if (userSkillsStatusPromise?.version === requestVersion) {
          userSkillsStatusPromise = null;
        }
      });
    userSkillsStatusPromise = { version: requestVersion, promise };
  }

  return userSkillsStatusPromise.promise;
}

export function hasAIChatSidePanelRetainedContent(props: Pick<
  AIChatSidePanelProps,
  'activeSessionIdMap' | 'draftsByScope' | 'sessions' | 'scopeTargetId' | 'scopeType'
>): boolean {
  const scopeKey = `${props.scopeType}:${props.scopeTargetId ?? ''}`;
  const sessionId = props.activeSessionIdMap[scopeKey] ?? null;
  const activeSession = sessionId
    ? props.sessions.find((session) => session.id === sessionId)
    : null;
  if (activeSession && activeSession.messages.length > 0) {
    return true;
  }
  const draft = props.draftsByScope[scopeKey] ?? null;
  return Boolean(
    draft
    && (
      draft.text.trim().length > 0
      || draft.attachments.length > 0
      || draft.selectedUserSkillSlugs.length > 0
    ),
  );
}

export function shouldKeepAIChatSidePanelMounted(props: AIChatSidePanelProps): boolean {
  if (props.isVisible ?? true) {
    return true;
  }
  const scopeKey = `${props.scopeType}:${props.scopeTargetId ?? ''}`;
  const sessionId = props.activeSessionIdMap[scopeKey] ?? null;
  if (hasAIChatSidePanelRetainedContent(props)) {
    return true;
  }
  return isAIChatSessionStreaming(sessionId);
}

function shouldDelayAIChatSidePanelActivation(_props: AIChatSidePanelProps): boolean {
  // Empty-panel activation delay used to land in the expand → first-type window.
  return false;
}

function schedulePanelActivation(callback: () => void): () => void {
  let timeoutId: number | null = null;
  if (typeof requestAnimationFrame === 'function') {
    const rafId = requestAnimationFrame(() => {
      timeoutId = window.setTimeout(callback, 0);
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }

  timeoutId = window.setTimeout(callback, 0);
  return () => {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  };
}

const AIChatSidePanelPreparing = React.memo(function AIChatSidePanelPreparing() {
  const { t } = useI18n();
  return (
    <div className="flex h-full flex-col bg-background" data-section="ai-chat-panel-preparing">
      <div className={`${TERMINAL_SIDE_PANEL_INNER_HEADER_CLASS} border-b border-border/50 px-2 flex items-center`}>
        <div className="h-6 w-32 rounded-md bg-muted/45" />
      </div>
      <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" />
          {t('ai.chat.preparing')}
        </div>
      </div>
    </div>
  );
});

const AIChatSidePanelActive: React.FC<AIChatSidePanelProps> = ({
  sessions,
  activeSessionIdMap,
  draftsByScope,
  panelViewByScope,
  setActiveSessionId: setActiveSessionIdForScope,
  ensureDraftForScope,
  updateDraft,
  showDraftView,
  showSessionView,
  clearDraftForScope,
  addDraftFiles,
  removeDraftFile,
  createSession,
  createBranchSession,
  deleteSession,
  updateSessionTitle,
  updateSessionExternalSessionId,
  addMessageToSession,
  updateLastMessage,
  updateMessageById,
  truncateMessagesFrom,
  persistContextCompaction,
  providers,
  activeProviderId,
  activeModelId,
  defaultAgentId,
  toolIntegrationMode,
  externalAgents,
  setExternalAgents,
  agentModelMap,
  setAgentModel,
  agentProviderMap,
  setAgentProvider,
  agentThinkingMap,
  setAgentThinking,
  updateProvider,
  globalPermissionMode,
  setGlobalPermissionMode,
  commandBlocklist,
  commandTimeout,
  responseIdleTimeout,
  maxIterations = 20,
  webSearchConfig,
  quickMessages = [],
  scopeType,
  scopeTargetId,
  scopeHostIds,
  scopeLabel,
  focusedSessionId,
  terminalSessions = [],
  resolveExecutorContext,
  isVisible = true,
  notes = [],
  hosts = [],
  snippets = [],
  workspaceFolder,
  onOpenVaultNote,
  onOpenVaultHost,
  onOpenVaultSnippet,
  onOpenVaultSection,
  externalSendRequest,
  assistantModeOverride,
  onAssistantModeChangeOverride,
  workbenchSquadBar,
}) => {
  const { t } = useI18n();
  // 🗂️ IDE 模式工作区（2026-12-24）：终端侧栏没有工作台那样的工作文件夹，
  // 所以 @文件 永远是空的。这里读 IDE 面板自己的工作区绑定（本地目录或
  // 终端会话的远端目录），由用户通过输入框下方的「工作区」chip 设置。
  const [ideWorkspace, setIdeWorkspace] = useState<IdeWorkspace>(() => getIdeWorkspace());
  useEffect(() => subscribeIdeWorkspace(() => setIdeWorkspace(getIdeWorkspace())), []);
  // 工作台自带工作文件夹时以它为准；IDE 模式才用面板自己的绑定。
  const effectiveWorkspaceFolder = useMemo(() => {
    if (workspaceFolder) return workspaceFolder;
    return ideWorkspaceTarget(ideWorkspace);
  }, [workspaceFolder, ideWorkspace]);
  // Only detected + enabled agents may be offered in any mode (switcher,
  // @mention, smart-mode confirm card). Full-catalog placeholders stay in
  // Settings where the user can enable them (2026-12-07).
  const { detectedIds } = useAgentDetection();
  const scopeKey = `${scopeType}:${scopeTargetId ?? ''}`;

  const [showHistory, setShowHistory] = useState(false);
  // 直接对话 ⇄ 自主模式 (persisted): in 自主模式 the user talks to the
  // Supervisor Agent, which in turn drives this session's task Agent.
  // Embedding surfaces (AI workbench) can override the mode locally.
  const [assistantMode, setAssistantMode] = useState<AiAssistantMode>(() => assistantModeOverride ?? readAiAssistantMode());
  // 🧠 智能模式：路由结果确认卡与一次性续发放行标记。
  const [smartConfirm, setSmartConfirm] = useState<{ text: string; mode: AiAssistantMode; phases?: SmartPhase[]; agentId?: string } | null>(null);
  /** One-shot agent designated with @mention for the next send. */
  const mentionAgentRef = useRef<string | null>(null);
  // Set right before a rich console (supervisor) starts: switches the panel to
  // a draft owned by the @mentioned agent so the run targets that agent.
  const prepareAgentSelectionRef = useRef<((agentId: string) => void) | null>(null);
  const smartBypassRef = useRef(false);
  // 语义模式判定是异步的：判定期间锁住发送，防止连点 / 回车触发多次 headless turn。
  const modeResolvingRef = useRef(false);
  // 🌐 内置网页浏览浮层（右栏工具按钮打开）。
  // Shared supervisor run state — needed to guard "new chat" in 自主模式.
  const supervisorRunState = useSupervisorSession();
  const [supervisorChatRevision, setSupervisorChatRevision] = useState(0);
  const [isResettingSupervisorChat, setIsResettingSupervisorChat] = useState(false);
  const [supervisorModel, setSupervisorModel] = useState<SupervisorBrainModelChoice | null>(
    () => readSupervisorBrainModelChoice(),
  );
  // Independent task-Agent model for supervised runs (null = the agent's own
  // autonomous-mode selection). Lets the brain run on a strong model while the
  // executor runs on a cheaper one.
  const [supervisorTaskModel, setSupervisorTaskModel] = useState<SupervisorTaskModelChoice | null>(
    () => readSupervisorTaskModelChoice(),
  );

  const handleAssistantModeChange = useCallback((mode: AiAssistantMode) => {
    setAssistantMode(mode);
    if (onAssistantModeChangeOverride) {
      onAssistantModeChangeOverride(mode);
    } else {
      writeAiAssistantMode(mode);
    }
    // Sync the AI workbench mode strip (shares the same assistant mode).
    try {
      window.dispatchEvent(new CustomEvent('netcatty:assistant-mode', { detail: { mode } }));
    } catch {
      /* ignore */
    }
  }, [onAssistantModeChangeOverride]);

  // The external-send effect runs on `nonce` only, so it must reach the latest
  // mode switcher through a ref instead of capturing this render's closure.
  const handleAssistantModeChangeRef = useRef(handleAssistantModeChange);
  handleAssistantModeChangeRef.current = handleAssistantModeChange;

  // Follow assistant-mode changes made elsewhere (e.g. the AI workbench strip).
  useEffect(() => {
    const onMode = (event: Event) => {
      const mode = (event as CustomEvent<{ mode?: AiAssistantMode }>).detail?.mode;
      if (mode === 'auto' || mode === 'supervisor' || mode === 'collab' || mode === 'smart') setAssistantMode(mode);
    };
    window.addEventListener('netcatty:assistant-mode', onMode);
    return () => window.removeEventListener('netcatty:assistant-mode', onMode);
  }, []);

  // Workbench-style hosts submit through the external send channel instead of
  // reaching into the composer DOM. `setInputValue` writes currentDraftRef
  // synchronously, so handleSend immediately sees the text.
  // In 自主模式 the visible console is the SupervisorSidePanel with its own
  // composer — route the text there (fill goal + click send) so the message
  // is not silently written into an invisible session.
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  const externalSendNonceRef = useRef(0);
  useEffect(() => {
    if (!externalSendRequest) return;
    if (externalSendRequest.nonce === externalSendNonceRef.current) return;
    externalSendNonceRef.current = externalSendRequest.nonce;
    const text = externalSendRequest.text;
    // The workbench already showed its own mode card and the user confirmed a
    // specific mode there: take THAT mode. `assistantMode` here is this panel's
    // local mirror, synced through a window event, so a send dispatched in the
    // same tick still sees the previous mode — and would either open a second
    // smart confirm card or route to the wrong console.
    const requestedMode = externalSendRequest.mode;
    if (requestedMode && requestedMode !== assistantMode) {
      handleAssistantModeChangeRef.current?.(requestedMode);
    }
    const effectiveMode = requestedMode ?? assistantMode;
    // @mention designation from the workbench wins over the session's agent.
    if (externalSendRequest.agentId) mentionAgentRef.current = externalSendRequest.agentId;
    if (!text.trim()) return;
    if (effectiveMode === 'supervisor') {
      // @agent in 自主/监督 mode: the supervisor drives a target session, so
      // first park the panel on a draft owned by the mentioned agent.
      if (externalSendRequest.agentId) prepareAgentSelectionRef.current?.(externalSendRequest.agentId);
      // The supervisor console mounts after the mode switch commits, so poll
      // briefly instead of querying the DOM in the same tick (a miss used to
      // fall through to a plain chat send and silently swallow the task).
      let attempts = 0;
      const fillSupervisorComposer = () => {
        const root = panelRootRef.current;
        const input = root?.querySelector<HTMLTextAreaElement>('[data-supervisor-composer-input]');
        const sendButton = root?.querySelector<HTMLButtonElement>('[data-supervisor-composer-send]');
        if (input && sendButton) {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          window.setTimeout(() => sendButton.click(), 80);
          return;
        }
        attempts += 1;
        if (attempts < 25) window.setTimeout(fillSupervisorComposer, 120);
      };
      window.setTimeout(fillSupervisorComposer, 120);
      return;
    }
    // The workbench already ran its own ModeConfirmCard before dispatching
    // here — skip this panel's smart confirmation gate so the message is sent
    // immediately instead of asking the user to confirm a second time.
    smartBypassRef.current = true;
    setInputValue(text);
    void handleSend();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSendRequest?.nonce]);

  const handleSupervisorModelChange = useCallback((choice: SupervisorBrainModelChoice | null) => {
    setSupervisorModel(choice);
    writeSupervisorBrainModelChoice(choice);
  }, []);

  const handleSupervisorTaskModelChange = useCallback((choice: SupervisorTaskModelChoice | null) => {
    setSupervisorTaskModel(choice);
    writeSupervisorTaskModelChoice(choice);
  }, []);
  const [isSending, setIsSending] = useState(false);
  const [runtimeAgentModelPresets, setRuntimeAgentModelPresets] = useState<Record<string, { cacheKey: string; models: AgentModelPreset[] }>>({});
  const [runtimeModelWarnings, setRuntimeModelWarnings] = useState<Record<string, { cacheKey: string; message: string }>>({});
  const [steerWarnings, setSteerWarnings] = useState<Record<string, SteerWarning>>({});
  const [steeringSessionId, setSteeringSessionId] = useState<string | null>(null);
  const [userSkillOptions, setUserSkillOptions] = useState<UserSkillOption[]>([]);
  const [userSkillsStatusVersion, setUserSkillsStatusVersion] = useState(0);
  const { openSettingsWindow } = useWindowControls();
  const terminalSessionsRef = useRef(terminalSessions);
  terminalSessionsRef.current = terminalSessions;
  const resolveExecutorContextRef = useRef(resolveExecutorContext);
  resolveExecutorContextRef.current = resolveExecutorContext;

  const {
    streamingSessionIds,
    setStreamingForScope,
    abortControllersRef,
    sendToCattyAgent,
    sendToExternalAgent,
    steerExternalAgent,
    reportStreamError,
    activeCompaction,
  } = useAIChatStreaming({
    maxIterations,
    addMessageToSession,
    updateLastMessage,
    updateMessageById,
    persistContextCompaction,
  });

  const setActiveSessionId = useCallback((id: string | null) => {
    setActiveSessionIdForScope(scopeKey, id);
  }, [scopeKey, setActiveSessionIdForScope]);

  const activeTerminalSessionIds = useMemo(() => {
    const sessionIds = new Set<string>();
    const entries = Object.entries(activeSessionIdMap) as Array<[string, string | null]>;
    for (const [sessionScopeKey, sessionId] of entries) {
      if (!sessionScopeKey.startsWith('terminal:') || !sessionId) continue;
      if (sessionScopeKey === scopeKey) continue;
      sessionIds.add(sessionId);
    }
    return sessionIds;
  }, [activeSessionIdMap, scopeKey]);

  const workspaceMemberTerminalIds = useMemo(() => {
    if (scopeType !== 'workspace') return undefined;
    return new Set(
      terminalSessions
        .map((session) => session.sessionId)
        .filter((sessionId): sessionId is string => Boolean(sessionId)),
    );
  }, [scopeType, terminalSessions]);

  // Use live sessions for history + view resolution. Deferring the list used to
  // lag one paint behind createSession, so normalizePanelView treated the new
  // chat as missing and the draft-sync effect forced showDraftView — which
  // parked the just-sent session into history under StrictMode.
  const historySessions = useMemo(
    () => profileAIPanelCalculation(
      'AIChatSidePanel.historySessions',
      () => getScopedHistorySessions(
        sessions,
        scopeType,
        scopeTargetId,
        scopeHostIds,
        activeTerminalSessionIds,
        workspaceMemberTerminalIds,
        activeSessionIdMap,
      ),
    ),
    [sessions, scopeType, scopeTargetId, scopeHostIds, activeTerminalSessionIds, workspaceMemberTerminalIds, activeSessionIdMap],
  );

  const explicitPanelView = panelViewByScope[scopeKey];
  const currentDraft = draftsByScope[scopeKey] ?? null;
  const pendingComposerTextRef = useRef<string | null>(null);
  // Remembers text written by a non-composer path (workbench confirm, smart
  // rerun) so the DOM reconciliation below cannot replace it with a stale
  // composer value before React flushes the new draft into the textarea.
  const programmaticDraftRef = useRef<{ text: string; at: number } | null>(null);
  const visibleHistorySessionIds = useMemo(
    () => new Set(historySessions.map((session) => session.id)),
    [historySessions],
  );
  const persistedSessionId = resolveInheritedAIActiveSessionId({
    scopeType,
    scopeTargetId,
    activeSessionIdMap,
    memberTerminalIds: terminalSessions.map((session) => session.sessionId).filter(Boolean),
    preferredTerminalId: focusedSessionId,
    visibleSessionIds: visibleHistorySessionIds,
  });
  const normalizedPanelView = useMemo<AIPanelView>(
    () => resolveDisplayedPanelView(
      explicitPanelView,
      currentDraft != null,
      historySessions,
      persistedSessionId,
      scopeType,
      // Scoped history lags `createSession` by a render. Consult the global
      // store so the explicit session view survives that gap; otherwise the
      // panel demoted to draft, cleared the active session, and reopened the
      // welcome composer for a message that had already been sent.
      (sessionId) => sessions.some((session) => session.id === sessionId),
    ),
    [explicitPanelView, currentDraft, historySessions, persistedSessionId, scopeType, sessions],
  );
  const activeSession = useMemo(
    () => resolveDisplayedSession(
      normalizedPanelView,
      historySessions,
      (sessionId) => sessions.find((session) => session.id === sessionId) ?? null,
    ),
    [normalizedPanelView, historySessions, sessions],
  );
  const activeSessionId = normalizedPanelView.mode === 'session' ? normalizedPanelView.sessionId : null;
  const isStreaming = activeSessionId ? streamingSessionIds.has(activeSessionId) : false;
  const isSteering = activeSessionId != null && steeringSessionId === activeSessionId;
  const currentAgentId = activeSession?.agentId ?? currentDraft?.agentId ?? defaultAgentId;

  const observedContextUsage = useAgentContextUsage(activeSessionId);
  const inputValue = pendingComposerTextRef.current ?? currentDraft?.text ?? '';
  const files = currentDraft?.attachments ?? [];
  const panelViewRef = useRef(normalizedPanelView);
  panelViewRef.current = normalizedPanelView;
  // Scope gate for remote phone sends: only claim commands whose target
  // session belongs to this tab's scope (see useMonitorBridge deferred router).
  const visibleHistorySessionIdsRef = useRef(visibleHistorySessionIds);
  visibleHistorySessionIdsRef.current = visibleHistorySessionIds;
  const permissionModeRef = useRef(globalPermissionMode);
  permissionModeRef.current = globalPermissionMode;
  const sendEpochRef = useRef(0);
  useEffect(() => () => {
    sendEpochRef.current += 1;
  }, [scopeKey]);
  const currentDraftRef = useRef(currentDraft);
  if (pendingComposerTextRef.current != null) {
    const pending = pendingComposerTextRef.current;
    if (currentDraft && currentDraft.text === pending) {
      pendingComposerTextRef.current = null;
      currentDraftRef.current = currentDraft;
    } else if (currentDraftRef.current?.text === pending) {
      if (currentDraft && currentDraftRef.current) {
        currentDraftRef.current.attachments = currentDraft.attachments;
        currentDraftRef.current.selectedUserSkillSlugs = currentDraft.selectedUserSkillSlugs;
        currentDraftRef.current.agentId = currentDraft.agentId;
      }
    } else {
      const base = currentDraft ?? currentDraftRef.current ?? {
        text: '',
        agentId: currentAgentId,
        attachments: [],
        selectedUserSkillSlugs: [],
        updatedAt: Date.now(),
      };
      currentDraftRef.current = { ...base, text: pending };
    }
  } else {
    currentDraftRef.current = currentDraft;
  }
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;

  const defaultTargetSession = useMemo<DefaultTargetSessionHint | undefined>(() => {
    const connectedSessions = terminalSessions.filter((session) => session.connected !== false);

    if (scopeType === 'terminal' && scopeTargetId) {
      const target = terminalSessions.find((session) => session.sessionId === scopeTargetId);
      if (target) {
        return {
          ...target,
          source: 'scope-target',
        };
      }
    }

    if (connectedSessions.length === 1) {
      return {
        ...connectedSessions[0],
        source: 'only-connected-in-scope',
      };
    }

    return undefined;
  }, [terminalSessions, scopeType, scopeTargetId]);

  useEffect(() => {
    if (!isVisible) return;
    const bridge = getNetcattyBridge();
    if (!bridge?.aiMcpUpdateSessions) return;

    return scheduleWhenAiComposerIdle(() => {
      void bridge.aiMcpUpdateSessions(terminalSessions, activeSessionId ?? undefined);
    }, { initialDelayMs: 250 });
  }, [isVisible, terminalSessions, activeSessionId]);

  useEffect(() => {
    if (!isVisible) return;
    // Predicate must match normalizePanelView's list (scoped history), not the
    // global store — out-of-scope sessions must still demote to draft.
    if (!shouldForceDraftViewSync(
      explicitPanelView,
      normalizedPanelView,
      (sessionId) => historySessions.some((session) => session.id === sessionId),
    )) {
      return;
    }
    showDraftView(scopeKey);
  }, [isVisible, normalizedPanelView, explicitPanelView, scopeKey, historySessions, showDraftView]);

  useEffect(() => {
    if (!activeSession) return;

    if (isVisible && activeSessionIdMap[scopeKey] !== activeSession.id) {
      setActiveSessionId(activeSession.id);
    }
  }, [
    activeSession,
    activeSessionIdMap,
    scopeKey,
    isVisible,
    setActiveSessionId,
  ]);

  useEffect(() => {
    if (!isVisible) return;
    if (normalizedPanelView.mode !== 'draft') return;
    // Keep ownership while an explicit session is still displayable in this
    // scope (normalize has not demoted it). Out-of-scope / missing ids clear.
    if (
      explicitPanelView?.mode === 'session'
      && historySessions.some((session) => session.id === explicitPanelView.sessionId)
    ) {
      return;
    }
    if (persistedSessionId == null) return;
    setActiveSessionId(null);
  }, [
    isVisible,
    normalizedPanelView.mode,
    explicitPanelView,
    historySessions,
    persistedSessionId,
    setActiveSessionId,
  ]);

  // Ctrl+= / Ctrl+- / Ctrl+0 scale this panel's fonts (View menu routes here
  // while the panel is visible; other windows keep whole-window zoom).
  const [aiPanelFontScale, setAIPanelFontScale] = useState(readAIPanelFontScale);
  useEffect(() => {
    const bridge = getNetcattyBridge();
    if (!bridge?.setAIPanelZoomVisible || !bridge?.onAIPanelZoom) return;
    bridge.setAIPanelZoomVisible(isVisible);
    if (!isVisible) return;
    const unsubscribe = bridge.onAIPanelZoom((action) => {
      setAIPanelFontScale((current) => {
        const next = stepAIPanelFontScale(current, action);
        writeAIPanelFontScale(next);
        return next;
      });
    });
    return () => {
      unsubscribe();
      bridge.setAIPanelZoomVisible?.(false);
    };
  }, [isVisible]);

  // Compact / normal line density for chat message bodies (header toggle).
  const [aiPanelLineDensity, setAIPanelLineDensity] = useState<AIPanelLineDensity>(readAIPanelLineDensity);
  const handleToggleAIPanelLineDensity = useCallback(() => {
    setAIPanelLineDensity((current) => {
      const next = toggleAIPanelLineDensity(current);
      writeAIPanelLineDensity(next);
      return next;
    });
  }, []);

  // Typography prefs (2026-12-11): chat message font size + line height shared
  // by all three workbench columns. CSS vars live on <html> so the left rail
  // and folder tree (outside this panel) pick them up too.
  const [aiChatFontSize, setAiChatFontSize] = useState(readAiChatFontSize);
  const [aiTextLineHeight, setAiTextLineHeight] = useState(readAiTextLineHeight);
  useEffect(() => {
    applyAiTypographyCssVars(aiChatFontSize, aiTextLineHeight);
  }, [aiChatFontSize, aiTextLineHeight]);
  const handleAiChatFontSizeChange = useCallback((size: number) => {
    setAiChatFontSize(writeAiChatFontSize(size));
  }, []);
  const handleAiTextLineHeightChange = useCallback((value: number) => {
    setAiTextLineHeight(writeAiTextLineHeight(value));
  }, []);

  const ensureScopeDraft = useCallback((agentId: string) => {
    ensureDraftForScope(scopeKey, agentId);
  }, [ensureDraftForScope, scopeKey]);

  const updateScopeDraft = useCallback((
    fallbackAgentId: string,
    updater: (draft: AIDraft) => AIDraft,
  ) => {
    updateDraft(scopeKey, fallbackAgentId, updater);
  }, [scopeKey, updateDraft]);

  const showScopeDraftView = useCallback(() => {
    showDraftView(scopeKey);
  }, [scopeKey, showDraftView]);

  const showScopeSessionView = useCallback((sessionId: string) => {
    showSessionView(scopeKey, sessionId);
  }, [scopeKey, showSessionView]);

  const discardPendingComposerText = useCallback(() => {
    pendingComposerTextRef.current = null;
  }, []);

  const clearScopeDraft = useCallback((options?: { keepPendingText?: boolean }) => {
    if (!options?.keepPendingText) discardPendingComposerText();
    clearDraftForScope(scopeKey);
  }, [clearDraftForScope, discardPendingComposerText, scopeKey]);

  // Supervised runs can start from a fresh draft: create the session exactly
  // like the first composer send does, so typing a goal is enough to launch.
  // An explicit agentId (@agent mention, 2026-12-22) targets that agent even
  // when the active session belongs to a different one.
  const ensureSupervisorSession = useCallback((agentId?: string): AISession | null => {
    if (activeSession && (!agentId || activeSession.agentId === agentId)) return activeSession;
    const targetAgentId = agentId || currentAgentId;
    const scope: AISessionScope = { type: scopeType, targetId: scopeTargetId, hostIds: scopeHostIds };
    const created = createSession(scope, targetAgentId);
    clearScopeDraft();
    showScopeSessionView(created.id);
    setActiveSessionId(created.id);
    return created;
  }, [activeSession, scopeType, scopeTargetId, scopeHostIds, createSession, currentAgentId, clearScopeDraft, showScopeSessionView, setActiveSessionId]);

  const enterScopeDraftMode = useCallback((agentId: string, preserveSessionView = false) => {
    applyDraftEntrySelection({
      ensureDraft: () => ensureScopeDraft(agentId),
      showDraftView: showScopeDraftView,
      preserveSessionView,
    });
  }, [ensureScopeDraft, showScopeDraftView]);

  const flushDraftText = useCallback(() => {
    const pending = pendingComposerTextRef.current;
    if (pending == null) return;
    if (panelViewRef.current.mode !== 'draft') {
      enterScopeDraftMode(currentAgentId, panelViewRef.current.mode === 'session');
    }
    updateScopeDraft(currentAgentId, (current) => (
      current.text === pending ? current : { ...current, text: pending }
    ));
  }, [currentAgentId, enterScopeDraftMode, updateScopeDraft]);

  /**
   * The chat composer owns an uncontrolled textarea and only pushes text up on
   * blur/Enter/submit. A send triggered by a path that does not commit first
   * (Enter → form submit while the composer was focused, or a programmatic
   * submit) can therefore arrive with a stale draft. Detect the mismatch and
   * adopt the DOM text as the pending composer text before dispatch, otherwise
   * `clearScopeDraft` erases the just-sent words and the session never sees them.
   *
   * Runs synchronously inside `handleSend`, so `flushDraftText` below picks the
   * value up on the same tick.
   */
  const reconcilePendingComposerText = useCallback((draftText: string | undefined) => {
    if (typeof document === 'undefined') return;
    // Scope to this panel's own composer: a second AI panel or a parked copy
    // can hold the same data attribute, and the first match is not necessarily
    // the one that triggered this send.
    const root = panelRootRef.current;
    const composer = (root ?? document).querySelector<HTMLTextAreaElement>('[data-ai-chat-composer]');
    if (!composer) return;
    const draftTextValue = draftText ?? '';
    const composerValue = composer.value ?? '';
    if (composerValue === draftTextValue) return;
    // The composer is empty while the draft still holds text: the user cleared
    // it, or the panel re-mounted between keystroke and send. Draft wins — an
    // empty composer must not wipe a real draft.
    if (!composerValue.trim() && draftTextValue.trim()) return;
    // A programmatic dispatch (workbench confirm, smart rerun) wrote the
    // authoritative text into the draft on this tick. Until that draft reaches
    // the composer, its DOM value is stale, and adopting it would send the
    // previous message instead of the one the user just confirmed.
    const programmatic = programmaticDraftRef.current;
    if (
      programmatic
      && draftTextValue === programmatic.text
      && Date.now() - programmatic.at < 10_000
    ) {
      return;
    }
    // Any other mismatch: the composer holds text the draft has not committed
    // yet. This is the workbench dispatch path — the draft scope is entered right
    // before sending, so the mounted composer shows the value while the
    // persisted draft is still empty. Trusting the draft made `handleSend` read
    // "" and bail out of the empty-text guard, which is exactly the
    // "confirm 之后还得再点一次发送" bug.
    pendingComposerTextRef.current = composerValue;
    currentDraftRef.current = currentDraftRef.current
      ? { ...currentDraftRef.current, text: composerValue, updatedAt: Date.now() }
      : currentDraftRef.current;
  }, []);

  const setInputValue = useCallback((value: string) => {
    const base = currentDraftRef.current ?? {
      text: '',
      agentId: currentAgentId,
      attachments: [],
      selectedUserSkillSlugs: [],
      updatedAt: Date.now(),
    };
    pendingComposerTextRef.current = value;
    programmaticDraftRef.current = { text: value, at: Date.now() };
    currentDraftRef.current = { ...base, text: value, updatedAt: Date.now() };
    // ⚠️ pendingComposerTextRef 是 ref，只有「面板隐藏 / 切会话 / 换 scope」
    // 时 flushDraftText 才会把它回填进 draft 并触发重渲染。面板正可见时
    // （消息区「添加到对话」、引号按钮这类原地插入）光写 ref 不会渲染，
    // 用户点了按钮看起来「没反应」。这里同步写一次 draft 状态，保证同一拍内
    // 重渲染把文本塞进 composer；inputValue 读的是 pending ref，两者同值不冲突。
    updateScopeDraft(currentAgentId, (current) => (
      current.text === value ? current : { ...current, text: value, updatedAt: Date.now() }
    ));
  }, [currentAgentId, updateScopeDraft]);

  // 2026-12-28（用户反馈「缺少添加到对话/引用功能」的真根因之一）：
  // 外层 React.memo 的 props 比较器为省性能忽略 draftsByScope 的文本差异，
  // 光调 setInputValue 写草稿不会触发本组件重渲染，非受控 textarea 拿不到新值。
  // 引用/添加消息时额外 bump 一个本地 state 强制重渲染（不挂在打字 onChange 路径上）。
  // 2026-12-28（用户指定，参考 ChatGPT 引用卡片）：引用不直接写进 textarea 文本，
  // 而是作为独立 chip 卡片显示在输入框上方，可单独移除；发送时拼进上下文块随消息发出。
  const [quotedSnippets, setQuotedSnippets] = useState<Array<{ id: string; text: string }>>([]);
  const quotedSnippetsRef = useRef(quotedSnippets);
  quotedSnippetsRef.current = quotedSnippets;
  useEffect(() => {
    setQuotedSnippets([]);
  }, [scopeKey]);
  const addQuotedSnippet = useCallback((quotedText: string) => {
    const clean = (quotedText || '').trim();
    if (!clean) return;
    setQuotedSnippets((prev) => [
      ...prev,
      { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text: clean },
    ]);
  }, []);
  const removeQuotedSnippet = useCallback((id: string) => {
    setQuotedSnippets((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // 📎 @文件 mention（2026-12-22）：工作区文件列表 + 本轮要解析的 @token。
  // 侧栏（编辑器模式）与工作台欢迎页共用同一套读取/内嵌逻辑。列表随工作文件夹
  // 变化时拉一次（最多 200 项），不随每次输入抖动。
  const [workspaceFilesForMention, setWorkspaceFilesForMention] = useState<Array<{ token: string; path: string }>>([]);
  const fileMentionsRef = useRef<WorkspaceFileMention[]>([]);
  useEffect(() => {
    let cancelled = false;
    const bridge = getNetcattyBridge() as unknown as WorkspaceFileBridge | undefined;
    void listWorkspaceFilesForMention(bridge, effectiveWorkspaceFolder ?? undefined).then((files) => {
      if (!cancelled) setWorkspaceFilesForMention(files);
    });
    return () => { cancelled = true; };
  }, [effectiveWorkspaceFolder?.rootPath, effectiveWorkspaceFolder?.sessionId, effectiveWorkspaceFolder?.isRemote]);

  const handleMentionWorkspaceFile = useCallback((file: WorkspaceFileMention) => {
    fileMentionsRef.current = [
      ...fileMentionsRef.current.filter((f) => f.path !== file.path),
      file,
    ];
    // Don't strip the token from the composer text (the user sees it inline);
    // buildWorkspaceFileContextMessage appends the content after the task text.
    const current = currentDraftRef.current?.text ?? '';
    // 敲 @ 触发折叠菜单后选文件时，末尾可能还留着触发用的裸 "@"；
    // 与 agent/host 的 insertInlineMentionToken 一致，只替换未完成的 @query，
    // 否则会出现 "@Kimi @ @build_ppt_v2.py" 这样的多余 "@"（2026-12-23 用户截图）。
    const trailingQuery = /(^|\s)@([^\s@]*)$/.exec(current);
    const base = trailingQuery
      ? current.slice(0, current.length - trailingQuery[2].length - 1)
      : current;
    if (current.endsWith(`@${file.token} `)) return;
    const next = `${base}${base && !base.endsWith(' ') ? ' ' : ''}@${file.token} `;
    setInputValue(next);
  }, [setInputValue]);

  // 工作区文件右键「添加到对话」（2026-12-22）：在已打开会话中插入 @token 并登记正文内嵌。
  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; name?: string; target?: string }>).detail;
      if (detail?.target !== 'chat' || !detail.path || !detail.name) return;
      handleMentionWorkspaceFile({ token: detail.name, path: detail.path });
      setWorkspaceFilesForMention((prev) => (
        prev.some((file) => file.path === detail.path)
          ? prev
          : [...prev, { token: detail.name!, path: detail.path! }]
      ));
    };
    window.addEventListener('netcatty:add-workspace-file-to-chat', onAdd);
    return () => window.removeEventListener('netcatty:add-workspace-file-to-chat', onAdd);
  }, [handleMentionWorkspaceFile]);

  // SFTP 文件树右键「添加到对话」（2026-12-26）：文件可以来自 AI 工作区之外、
  // 且连接可能是另一个终端会话，所以把该文件的读取目标一起带进 mention。
  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<{
        path?: string;
        name?: string;
        isLocal?: boolean;
        sessionId?: string;
      }>).detail;
      if (!isVisible || !detail?.path || !detail.name) return;
      const parent = detail.path.replace(/[\\/]+$/, '');
      const sep = detail.path.includes('\\') && !detail.path.includes('/') ? '\\' : '/';
      const idx = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\'));
      const dir = idx > 0 ? parent.slice(0, idx) : (detail.isLocal ? parent : '/');
      const target: WorkspaceFileTarget = detail.isLocal
        ? { rootPath: dir, isRemote: false }
        : { rootPath: dir, isRemote: true, sessionId: detail.sessionId };
      handleMentionWorkspaceFile({ token: detail.name, path: detail.path, target });
      setWorkspaceFilesForMention((prev) => (
        prev.some((file) => file.path === detail.path)
          ? prev
          : [...prev, { token: detail.name!, path: detail.path! }]
      ));
    };
    window.addEventListener('netcatty:add-file-to-ai-chat', onAdd);
    return () => window.removeEventListener('netcatty:add-file-to-ai-chat', onAdd);
  }, [handleMentionWorkspaceFile, isVisible]);

  // @mention → 下一次发送/监督运行使用的 agent（2026-12-22）：把面板切到该
  // agent 的草稿，后续 createSession / SupervisorSidePanel 的 taskAgentId 都取
  // 这里选中的 agent，@Catty / @codex 才能在自主模式真正生效。
  const prepareAgentSelection = useCallback((agentId: string) => {
    if (!agentId) return;
    showScopeDraftView();
    ensureScopeDraft(agentId);
    updateScopeDraft(agentId, (draft) => ({
      ...selectDraftForAgentSwitch(draft, agentId, Boolean(activeSessionRef.current?.messages.length)),
    }));
    setShowHistory(false);
  }, [ensureScopeDraft, showScopeDraftView, updateScopeDraft]);
  prepareAgentSelectionRef.current = prepareAgentSelection;

  const addFiles = useCallback(async (inputFiles: File[]) => {
    enterScopeDraftMode(currentAgentId, panelViewRef.current.mode === 'session');
    await addDraftFiles(scopeKey, currentAgentId, inputFiles);
  }, [addDraftFiles, currentAgentId, enterScopeDraftMode, scopeKey]);

  const removeFile = useCallback((fileId: string) => {
    removeDraftFile(scopeKey, currentAgentId, fileId);
  }, [removeDraftFile, scopeKey, currentAgentId]);

  // 🗂️ IDE 模式的工作区选择器（2026-12-24）：终端侧栏没有工作台那样的工作
  // 文件夹，@文件 一直是空的。这里让用户选一个本地目录，或绑定某个已连接
  // 终端会话的远端工作目录。
  const ideWorkspaceRemoteOptions = useMemo(() => {
    if (workspaceFolder) return [];
    return terminalSessions
      .filter((session) => session.connected)
      .map((session) => ({
        sessionId: session.sessionId,
        label: session.label || session.hostname || session.sessionId,
      }));
  }, [terminalSessions, workspaceFolder]);

  const pickIdeLocalDirectory = useCallback(async (): Promise<string | null> => {
    const bridge = getNetcattyBridge() as unknown as {
      pickLocalDirectory?: () => Promise<{ canceled?: boolean; filePaths?: string[] }>;
    } | undefined;
    if (!bridge?.pickLocalDirectory) return null;
    try {
      const result = await bridge.pickLocalDirectory();
      if (result?.canceled) return null;
      return result?.filePaths?.[0] ?? null;
    } catch (err) {
      console.warn('[AI] local directory picker failed:', err);
      return null;
    }
  }, []);

  const listIdeRemoteDir = useCallback(async (sessionId: string, dirPath: string) => {
    const bridge = getNetcattyBridge() as unknown as {
      listAutocompleteRemoteDir?: (
        sessionId: string,
        path: string,
        foldersOnly: boolean,
        filterPrefix?: string,
        limit?: number,
      ) => Promise<{ success: boolean; entries?: Array<{ name: string; type?: string }> }>;
    } | undefined;
    if (!bridge?.listAutocompleteRemoteDir) return [];
    const result = await bridge.listAutocompleteRemoteDir(sessionId, dirPath, true, '', 200);
    if (!result?.success) throw new Error('list remote dir failed');
    return (result.entries ?? [])
      .filter((entry) => entry.type === 'dir' || entry.type === 'directory')
      .map((entry) => ({ name: entry.name, type: entry.type ?? 'dir' }));
  }, []);

  const ideWorkspacePicker = useMemo(() => {
    // The workbench already owns a working folder — no second picker there.
    if (workspaceFolder) return undefined;
    return (
      <IdeWorkspacePicker
        t={t}
        remoteOptions={ideWorkspaceRemoteOptions}
        onPickLocalDirectory={pickIdeLocalDirectory}
        onListRemoteDir={listIdeRemoteDir}
      />
    );
  }, [workspaceFolder, ideWorkspaceRemoteOptions, pickIdeLocalDirectory, listIdeRemoteDir, t]);

  // External turns keep the tools from launch; changed settings cannot enable note reads mid-turn.
  const canMentionNotes = currentAgentId === 'catty' || (toolIntegrationMode === 'mcp' && !isStreaming);
  const validateNoteMentions = useCallback((attachments: UploadedFile[]) => {
    if (!canMentionNotes && attachments.some(isVaultNoteAttachment)) {
      toast.warning(t('ai.chat.mentionNoteUnavailable'));
      return false;
    }
    if (!vaultNoteReferencesFit(attachments)) {
      toast.warning(t('ai.chat.mentionNoteTooMany'));
      return false;
    }
    return true;
  }, [canMentionNotes, t]);

  /** Mention Note: attach a Vault → Notes entry as inline context for the next send. */
  const mentionNote = useCallback((note: VaultNote) => {
    if (!canMentionNotes) return;
    const upload = createVaultNoteAttachment({ id: note.id, title: note.title.trim() || t('ai.chat.untitledNote') });
    if (!upload) {
      toast.error(t('ai.chat.mentionNoteInvalid', {
        title: String(note.title || '').trim() || t('ai.chat.untitledNote'),
      }));
      return;
    }
    const existing = currentDraftRef.current?.attachments ?? [];
    if (!validateNoteMentions([...existing.filter((file) => file.vaultNoteId !== upload.vaultNoteId), upload])) return;
    enterScopeDraftMode(currentAgentId, panelViewRef.current.mode === 'session');
    updateDraft(scopeKey, currentAgentId, (current) => ({
      ...current,
      attachments: [
        ...current.attachments.filter((file) => file.vaultNoteId !== upload.vaultNoteId),
        upload,
      ],
    }));
  }, [canMentionNotes, validateNoteMentions, updateDraft, currentAgentId, enterScopeDraftMode, scopeKey, t]);

  useEffect(() => {
    if (isVisible) return undefined;
    flushDraftText();
    return undefined;
  }, [flushDraftText, isVisible]);

  useEffect(() => () => {
    flushDraftText();
  }, [flushDraftText, scopeKey]);

  useEffect(() => {
    flushDraftText();
  }, [activeSessionId, flushDraftText]);

  useEffect(() => {
    if (!isVisible) return;

    let cancelled = false;
    const applyUserSkillsStatus = (result: { ok: boolean; skills?: Array<{
      id: string;
      slug: string;
      name: string;
      description: string;
      status: 'ready' | 'warning';
    }> } | null | undefined) => {
      const nextOptions = getReadyUserSkillOptions(result);
      setUserSkillOptions(nextOptions);

      const draft = currentDraftRef.current;
      if (!draft) {
        return;
      }

      const nextSelectedUserSkillSlugs =
        getNextSelectedUserSkillSlugsMap(
          { [scopeKey]: draft.selectedUserSkillSlugs },
          result,
        )[scopeKey] ?? [];

      const selectedUserSkillsChanged =
        nextSelectedUserSkillSlugs.length !== draft.selectedUserSkillSlugs.length
        || nextSelectedUserSkillSlugs.some((slug, index) => slug !== draft.selectedUserSkillSlugs[index]);

      if (!selectedUserSkillsChanged) {
        return;
      }

      updateScopeDraft(draft.agentId, (currentScopeDraft) => ({
        ...currentScopeDraft,
        selectedUserSkillSlugs: nextSelectedUserSkillSlugs,
      }));
    };

    const bridge = getNetcattyBridge();
    const cancelIdle = scheduleWhenAiComposerIdle(() => {
      void loadUserSkillsStatus(bridge)
        .then((result) => {
          if (cancelled) return;
          if (result === undefined) return;
          applyUserSkillsStatus(result);
        })
        .catch(() => {});
    });

    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [isVisible, scopeKey, toolIntegrationMode, updateScopeDraft, userSkillsStatusVersion]);

  useEffect(() => {
    const handleUserSkillsChanged = () => {
      setUserSkillsStatusVersion((version) => version + 1);
    };
    return subscribeUserSkillsStatusChanged(handleUserSkillsChanged);
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    const bridge = getNetcattyBridge();
    if (!bridge?.aiSyncProviders || providers.length === 0) return;
    void bridge.aiSyncProviders(providers);
  }, [isVisible, providers]);

  useEffect(() => {
    if (!isVisible) return;
    const bridge = getNetcattyBridge();
    if (!bridge?.aiSyncWebSearch) return;
    void bridge.aiSyncWebSearch(webSearchConfig?.apiHost || null, webSearchConfig?.apiKey || null);
  }, [isVisible, webSearchConfig?.apiHost, webSearchConfig?.apiKey, webSearchConfig?.enabled]);

  const {
    discoveredAgents,
    isDiscovering,
    rediscover,
    enableAgent,
  } = useAgentDiscovery(externalAgents, setExternalAgents, {
    enabled: isVisible,
    schedule: scheduleWhenAiComposerIdle,
  });

  const handleEnableDiscoveredAgent = useCallback(
    (agent: DiscoveredAgent) => {
      const config = enableAgent(agent);
      setExternalAgents?.((prev) => [...prev, config]);
    },
    [enableAgent, setExternalAgents],
  );

  const messages = activeSession?.messages ?? [];
  const selectedUserSkillSlugs = useMemo(
    () => currentDraft?.selectedUserSkillSlugs ?? [],
    [currentDraft],
  );
  const selectedUserSkills = useMemo(
    () =>
      selectedUserSkillSlugs.map((slug) => {
        const option = userSkillOptions.find((skill) => skill.slug === slug);
        return option ?? { id: slug, slug, name: slug, description: '' };
      }),
    [selectedUserSkillSlugs, userSkillOptions],
  );

  const { handleExport } = useConversationExport(activeSession);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === activeProviderId),
    [providers, activeProviderId],
  );

  const cattyAgentProvider = useMemo(() => {
    const overrideId = agentProviderMap['catty'];
    if (overrideId) {
      const p = providers.find((cfg) => cfg.id === overrideId);
      if (p) return p;
    }
    return activeProvider;
  }, [agentProviderMap, providers, activeProvider]);

  const cattyAgentModelId = useMemo(() => {
    const trim = (s: string | undefined | null): string => (s ?? '').trim();
    const overrideId = agentProviderMap['catty'];
    const overrideProvider = overrideId
      ? providers.find((cfg) => cfg.id === overrideId)
      : undefined;
    if (overrideProvider) {
      return trim(agentModelMap['catty']) || trim(overrideProvider.defaultModel);
    }
    return trim(cattyAgentProvider?.defaultModel) || trim(activeModelId);
  }, [agentModelMap, agentProviderMap, providers, cattyAgentProvider, activeModelId]);

  const effectiveActiveProvider = currentAgentId === 'catty' ? cattyAgentProvider : activeProvider;
  const effectiveActiveModelId = currentAgentId === 'catty' ? cattyAgentModelId : activeModelId;

  const cattyConfiguredProviders = useMemo(
    () => (currentAgentId === 'catty' ? providers : []),
    [currentAgentId, providers],
  );

  // Hide the ring until a real context_snapshot arrives. A synthetic 0% fallback
  // misleads users when reopening long sessions (looks empty until the next turn).
  const contextUsage = currentAgentId === 'catty' ? observedContextUsage : null;

  // Catty-only manual compact. External agents own their own compaction.
  // No minimum message count: short sessions may still run /compact (even if
  // there is little to summarize).
  const canCompact = currentAgentId === 'catty'
    && Boolean(activeSessionId)
    && !isStreaming
    && Boolean(effectiveActiveProvider)
    && Boolean(effectiveActiveModelId.trim());

  const providersRef = useRef(providers);
  providersRef.current = providers;

  const handleAgentProviderModelSelect = useCallback(
    (providerId: string, modelId: string, contextWindow?: number) => {
      setAgentProvider(currentAgentId, providerId);
      setAgentModel(currentAgentId, modelId);
      const sanitized = sanitizeContextWindow(contextWindow);
      if (!updateProvider || sanitized == null) return;
      const provider = providersRef.current.find((item) => item.id === providerId);
      if (!provider) return;
      if (provider.modelContextWindows?.[modelId] === sanitized) return;
      updateProvider(providerId, {
        modelContextWindows: {
          ...(provider.modelContextWindows ?? {}),
          [modelId]: sanitized,
        },
      });
    },
    [currentAgentId, setAgentProvider, setAgentModel, updateProvider],
  );

  const providerDisplayName = effectiveActiveProvider?.name ?? '';
  const modelDisplayName = effectiveActiveModelId || effectiveActiveProvider?.defaultModel || '';

  const currentAgentConfig = useMemo(
    () => currentAgentId !== 'catty' ? externalAgents.find(a => a.id === currentAgentId) : undefined,
    [currentAgentId, externalAgents],
  );
  const isCodexManagedAgent = useMemo(
    () => currentAgentConfig ? matchesManagedAgentConfig(currentAgentConfig, 'codex') : false,
    [currentAgentConfig],
  );

  const { model: codexConfigModel, loadModel: loadCodexConfigModel } = useCodexConfigModel(
    currentAgentConfig, isVisible,
  );

  const agentModelMapRef = useRef(agentModelMap);
  agentModelMapRef.current = agentModelMap;

  const buildExternalAgentRuntimeModelTarget = useCallback((agent: ExternalAgentConfig | undefined): SdkRuntimeModelTarget | null => {
    if (!agent) return null;
    const sdkBackend = getExternalAgentSdkBackend(agent);
    if (!sdkBackend) return null;
    // Cursor: re-inject auth mode for list-models (same as run-turn). Persisted
    // agent.env strips NETCATTY_CURSOR_*; without this, main defaults to api-key
    // and the UI falls back to curated CURSOR_MODEL_PRESETS (#2562).
    const agentEnv = sdkBackend === 'cursor'
      ? buildCursorListModelsAgentEnv(agent)
      : agent.env;
    return {
      agentId: agent.id,
      cacheKey: buildSdkRuntimeModelCacheKey({ ...agent, env: agentEnv }),
      sdkBackend,
      agentEnv,
      agentCommand: getManualAgentCommand(agent),
      codexRuntime: sdkBackend === 'codex' ? (agent.codexRuntime ?? 'sdk') : undefined,
    };
  }, []);

  const externalAgentsRef = useRef(externalAgents);
  externalAgentsRef.current = externalAgents;

  const applySdkRuntimeModelCatalog = useCallback((
    target: SdkRuntimeModelTarget,
    catalog: SdkRuntimeModelCatalog,
    options: { adoptCurrentModel?: boolean } = {},
  ) => {
    const agent = externalAgentsRef.current.find((item) => item.id === target.agentId);
    if (buildExternalAgentRuntimeModelTarget(agent)?.cacheKey !== target.cacheKey) return;
    const agentId = target.agentId;
    const runtimePresets = mergeFallbackThinkingLevels(
      normalizeSdkRuntimeModelPresets(catalog.models, catalog.currentModelId),
      getAgentModelPresets(agent?.command, getExternalAgentSdkBackend(agent)),
    );
    const storedModelId = agentModelMapRef.current[agentId];
    if (runtimePresets.length === 0) {
      setRuntimeAgentModelPresets((prev) => {
        if (!(agentId in prev)) return prev;
        const { [agentId]: _removed, ...rest } = prev;
        return rest;
      });
    } else {
      setRuntimeAgentModelPresets((prev) => (
        prev[agentId]?.cacheKey === target.cacheKey
          && agentModelPresetsShallowEqual(prev[agentId].models, runtimePresets)
          ? prev
          : { ...prev, [agentId]: { cacheKey: target.cacheKey, models: runtimePresets } }
      ));
    }

    const normalizedStoredModelId = normalizeStoredAgentModelSelection(
      storedModelId,
      runtimePresets,
    );
    // Model storage keeps pure ids; effort is stored independently.
    const pureModelId = normalizedStoredModelId
      ? splitModelEffort(normalizedStoredModelId).modelId
      : '';
    if (pureModelId && pureModelId !== (storedModelId ? splitModelEffort(storedModelId).modelId : '')) {
      setAgentModel(agentId, pureModelId);
      return;
    }

    if (
      options.adoptCurrentModel
      && catalog.currentModelId
      && shouldAdoptSdkCurrentModel(catalog.currentModelId, storedModelId, runtimePresets)
    ) {
      setAgentModel(agentId, catalog.currentModelId);
    }
  }, [setAgentModel, buildExternalAgentRuntimeModelTarget]);

  const loadSdkRuntimeModelCatalog = useCallback((
    target: SdkRuntimeModelTarget,
    options: { force?: boolean; logErrors?: boolean } = {},
  ): Promise<SdkRuntimeModelCatalog | null> => {
    const bridge = getNetcattyBridge();
    if (!bridge?.aiSdkAgentListModels) return Promise.resolve(null);

    return sdkRuntimeModelCache.refresh(
      target.cacheKey,
      async () => {
        const result = await bridge.aiSdkAgentListModels!(
          target.sdkBackend,
          undefined,
          undefined,
          `models_${target.agentId}`,
          target.agentEnv,
          target.agentCommand,
          target.codexRuntime,
        );
        if (!result?.ok || !Array.isArray(result.models)) {
          throw new Error(result?.error || 'Failed to load SDK agent models');
        }
        setRuntimeModelWarnings((current) => {
          const agent = externalAgentsRef.current.find((item) => item.id === target.agentId);
          if (buildExternalAgentRuntimeModelTarget(agent)?.cacheKey !== target.cacheKey) return current;
          const next = { ...current };
          if (result.warning) {
            next[target.agentId] = {
              cacheKey: target.cacheKey,
              message: t('ai.chat.modelCatalogWarning'),
            };
            console.warn('[AIChatSidePanel] SDK model catalog unavailable:', result.warning);
          } else {
            delete next[target.agentId];
          }
          return next;
        });
        return {
          currentModelId: result.currentModelId ?? null,
          models: result.models,
        };
      },
      { force: options.force },
    ).catch((err) => {
      setRuntimeModelWarnings((current) => {
        const agent = externalAgentsRef.current.find((item) => item.id === target.agentId);
        if (buildExternalAgentRuntimeModelTarget(agent)?.cacheKey !== target.cacheKey) return current;
        return {
          ...current,
          [target.agentId]: { cacheKey: target.cacheKey, message: t('ai.chat.modelCatalogWarning') },
        };
      });
      if (options.logErrors !== false) {
        console.warn('[AIChatSidePanel] Failed to load SDK agent models:', err);
      }
      return null;
    });
  }, [t, buildExternalAgentRuntimeModelTarget]);

  useEffect(() => {
    if (!isVisible) return;
    if (!currentAgentConfig) return;
    if (!shouldLoadSdkRuntimeModels(currentAgentConfig) && !isCodexManagedAgent) return;

    const target = buildExternalAgentRuntimeModelTarget(currentAgentConfig);
    if (!target) return;

    const cached = sdkRuntimeModelCache.read(target.cacheKey);
    if (cached) {
      applySdkRuntimeModelCatalog(target, cached);
    }

    // Respect renderer TTL / in-flight coalescing for all SDK agents including
    // OpenCode. Forced refresh used to re-spawn opencode on every effect re-run
    // even when the user never selected OpenCode (#2184). Manual refresh still
    // passes force via the model selector path. Defer the network refresh so
    // expand → first type does not wait on CLI model listing.
    //
    // A transient failure (codex app-server cold start vs the 10s list timeout
    // right after app boot, CLI upgrading underneath us) must not leave the
    // panel on curated presets for the whole session — the user only sees the
    // live catalog again after switching agent or reopening the tab. Retry a
    // capped number of times with growing initial delays instead.
    let cancelled = false;
    let cancelWait: (() => void) | null = null;
    const attemptCatalogLoad = (attemptIndex: number) => {
      cancelWait = scheduleWhenAiComposerIdle(() => {
        void loadSdkRuntimeModelCatalog(target).then((catalog) => {
          if (cancelled) return;
          // Main degrades failures to {ok:true, models:[], warning} (keeps the
          // renderer on curated presets), so an EMPTY catalog is the failure
          // signal here — not just null. Retry both, otherwise the capped
          // backoff never fires on the exact case it was written for.
          if (!catalog || catalog.models.length === 0) {
            if (attemptIndex < 3) attemptCatalogLoad(attemptIndex + 1);
            return;
          }
          applySdkRuntimeModelCatalog(target, catalog, { adoptCurrentModel: true });
        });
      }, attemptIndex > 0 ? { initialDelayMs: 10_000 * attemptIndex } : undefined);
    };
    attemptCatalogLoad(0);

    return () => {
      cancelled = true;
      cancelWait?.();
    };
  }, [
    isVisible,
    currentAgentConfig,
    isCodexManagedAgent,
    buildExternalAgentRuntimeModelTarget,
    loadSdkRuntimeModelCatalog,
    applySdkRuntimeModelCatalog,
  ]);

  const isCodexAppServer = isCodexManagedAgent && currentAgentConfig?.codexRuntime === 'app-server';
  const canSteerCurrentTurn = Boolean(activeSessionId && isStreaming && isCodexAppServer);
  const hasCodexCustomConfig = Boolean(codexConfigModel) && isCodexManagedAgent;

  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const agentModelPresets = useMemo(() => {
    const target = buildExternalAgentRuntimeModelTarget(currentAgentConfig);
    const runtimeEntry = runtimeAgentModelPresets[currentAgentId];
    const runtimePresets = runtimeEntry && target && runtimeEntry.cacheKey === target.cacheKey
      ? runtimeEntry.models
      : undefined;
    if (hasCodexCustomConfig && codexConfigModel) {
      // Keep the CLI-configured model pinned on top, but still offer every
      // model the local gateway (magpie etc.) exposes instead of one entry.
      const backend = String(getExternalAgentSdkBackend(currentAgentConfig) || '').toLowerCase();
      const gatewayModels = getDynamicAgentModels(backend === 'claude' ? 'claude' : 'codex');
      return [
        { id: codexConfigModel, name: codexConfigModel },
        ...gatewayModels.filter((preset) => preset.id !== codexConfigModel),
      ];
    }
    if (runtimePresets) return runtimePresets;
    const presets = getAgentModelPresets(
      currentAgentConfig?.command,
      getExternalAgentSdkBackend(currentAgentConfig),
    );
    // BYO Codex CLI: hide GPT-5.6 when CLI < 0.144.0 (stored probe or discovery).
    const cliVersion = resolveAgentCliVersion(currentAgentConfig, discoveredAgents);
    return filterAgentModelPresetsForCliVersion(presets, cliVersion);
  }, [
    currentAgentConfig,
    currentAgentId,
    runtimeAgentModelPresets,
    buildExternalAgentRuntimeModelTarget,
    hasCodexCustomConfig,
    codexConfigModel,
    discoveredAgents,
    dynamicModelsVersion,
  ]);

  const selectedAgentModel = useMemo(() => {
    const stored = agentModelMap[currentAgentId];
    if (shouldUseStoredAgentModel(stored, agentModelPresets, currentAgentConfig)) {
      return normalizeStoredAgentModelSelection(stored, agentModelPresets) ?? stored;
    }
    if (agentModelPresets.length > 0) {
      // Cursor CLI login defaults to `auto` (subscription quota routing).
      if (currentAgentConfig?.cursorAuthMode === 'cli-login') {
        const autoPreset = agentModelPresets.find((preset) => preset.id === 'auto');
        if (autoPreset) return resolveAgentModelSelection(autoPreset);
      }
      // Use catalog defaultThinkingLevel — do not pick last array entry
      // (that made GPT-5.6 Sol default to ultra).
      return resolveAgentModelSelection(agentModelPresets[0]);
    }
    return undefined;
  }, [currentAgentConfig, currentAgentId, agentModelMap, agentModelPresets]);

  const inputAgentId = activeSession?.agentId ?? currentDraft?.agentId ?? currentAgentId;
  // 确认卡（执行前确认）期间不算「正在发送」：此时回车/点按钮应继续走确认
  // 流程而不是被 isSending 守卫静默吞掉（2026-12-08 用户要求回车直接发送）。
  const canSendCurrentAgent = useMemo(
    () => (!isSending || Boolean(smartConfirm)) && canSendWithAgent(inputAgentId, externalAgents),
    [inputAgentId, externalAgents, isSending, smartConfirm],
  );

  // Shared supervisor/task model pool: every entry names its vendor and
  // carries the backend that can actually execute it (external CLI agent or
  // Provider API), so the supervisor console needs no provider dropdown.
  const supervisorModelPool = useMemo<SupervisorModelPoolEntry[]>(() => {
    if (currentAgentId !== 'catty') {
      const agent = externalAgents.find((item) => item.id === currentAgentId);
      const vendor = agent?.name || currentAgentId;
      return agentModelPresets.map((preset) => ({
        modelId: preset.id,
        label: preset.name || preset.id,
        vendor,
        // `auto/*` / `group/*` are gateway routing groups, not fixed suppliers.
        // Flag them so the console never presents "routing group" as a vendor.
        routing: /^(auto|group)\//i.test(preset.id),
        backend: { kind: 'agent' as const, agentId: currentAgentId },
      }));
    }
    return cattyConfiguredProviders
      .filter((provider) => !!provider.defaultModel)
      .map((provider) => ({
        modelId: String(provider.defaultModel),
        label: String(provider.defaultModel),
        vendor: provider.name,
        backend: { kind: 'provider' as const, providerId: provider.id },
      }));
  }, [currentAgentId, externalAgents, agentModelPresets, cattyConfiguredProviders]);

  // 2026-12-24: the @收藏模型 list must name a model exactly like the model
  // picker row ("国外-免费"), not a token guessed from the model id
  // ("@Claude"). The picker reads the provider catalog, so the mention list
  // reads the same catalog.
  const providerModelNames = useProviderModelNames(providers);
  const favoriteModelNames = useMemo(() => ({
    models: providerModelNames,
    providers: new Map((providers ?? []).map((provider) => [provider.id, provider.name])),
  }), [providerModelNames, providers]);

  const handleAgentModelSelect = useCallback((modelId: string) => {
    setAgentModel(currentAgentId, modelId);
  }, [currentAgentId, setAgentModel]);

  const selectedCattyThinking = agentThinkingMap.catty;
  const handleCattyThinkingSelect = useCallback((level: string) => {
    setAgentThinking('catty', level);
  }, [setAgentThinking]);


  const handleNewChat = useCallback(async () => {
    // The supervisor console owns a separate transcript and local composer.
    // Wait for the reset before detaching the target; on failure leave the
    // current conversation intact and show an actionable error.
    if (isResettingSupervisorChat) return;
    if (assistantMode === 'supervisor') {
      const supervisorRunning = supervisorRunState.status === 'running' && !supervisorRunState.halted;
      if (supervisorRunning) {
        toast.warning(t('supervisor.side.newChatRunningBlocked'));
        return;
      }
      setIsResettingSupervisorChat(true);
      try {
        await supervisorActions.clear();
      } catch (err) {
        console.warn('[AIChatSidePanel] supervisor clear on new chat failed:', err);
        toast.error(t('supervisor.toast.failed'));
        return;
      } finally {
        setIsResettingSupervisorChat(false);
      }
      setActiveSessionId(null);
      // Remount only on an explicit new-chat action, not when the first send
      // creates a session (which must not discard an in-flight composer).
      setSupervisorChatRevision((revision) => revision + 1);
    }
    clearScopeDraft();
    updateScopeDraft(currentAgentId, () => ({
      text: '',
      agentId: currentAgentId,
      attachments: [],
      selectedUserSkillSlugs: [],
      updatedAt: Date.now(),
    }));
    showScopeDraftView();
    setShowHistory(false);
  }, [
    assistantMode,
    supervisorRunState.status,
    supervisorRunState.halted,
    isResettingSupervisorChat,
    clearScopeDraft,
    currentAgentId,
    showScopeDraftView,
    updateScopeDraft,
    setActiveSessionId,
    t,
  ]);

  const handleOpenSettings = useCallback(() => {
    void openSettingsWindow();
  }, [openSettingsWindow]);


  /** Ref to always access latest sessions (avoids stale closure in autoTitleSession). */
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  /** Auto-title a session from the first user message if untitled. */
  const autoTitleSession = useCallback((sessionId: string, text: string) => {
    const s = sessionsRef.current.find(x => x.id === sessionId);
    if (s && (!s.title || s.title === 'New Chat')) {
      updateSessionTitle(sessionId, text.length > 50 ? text.slice(0, 50) + '...' : text);
    }
  }, [updateSessionTitle]);

  const buildExecutorContextForScope = useCallback((scope: {
    type: 'terminal' | 'workspace';
    targetId?: string;
    label?: string;
  }): ExecutorContext => {
    const resolved = resolveExecutorContextRef.current?.(scope);
    if (resolved) return resolved;
    return {
      sessions: terminalSessionsRef.current,
      workspaceId: scope.type === 'workspace' ? scope.targetId : undefined,
      workspaceName: scope.type === 'workspace' ? scope.label : undefined,
    };
  }, []);

  const addSelectedUserSkill = useCallback((slug: string) => {
    const normalizedSlug = String(slug || '').trim().toLowerCase();
    if (!normalizedSlug) return;
    enterScopeDraftMode(currentAgentId, panelViewRef.current.mode === 'session');
    updateScopeDraft(currentAgentId, (draft) => {
      if (draft.selectedUserSkillSlugs.includes(normalizedSlug)) {
        return draft;
      }
      return {
        ...draft,
        selectedUserSkillSlugs: [...draft.selectedUserSkillSlugs, normalizedSlug],
      };
    });
  }, [currentAgentId, enterScopeDraftMode, updateScopeDraft]);

  const removeSelectedUserSkill = useCallback((slug: string) => {
    const normalizedSlug = String(slug || '').trim().toLowerCase();
    if (!normalizedSlug) return;
    enterScopeDraftMode(currentAgentId, panelViewRef.current.mode === 'session');
    updateScopeDraft(currentAgentId, (draft) => {
      const nextSelectedUserSkillSlugs = draft.selectedUserSkillSlugs.filter(
        (entry) => entry !== normalizedSlug,
      );
      if (nextSelectedUserSkillSlugs.length === draft.selectedUserSkillSlugs.length) {
        return draft;
      }
      return {
        ...draft,
        selectedUserSkillSlugs: nextSelectedUserSkillSlugs,
      };
    });
  }, [currentAgentId, enterScopeDraftMode, updateScopeDraft]);


  // @mention in smart mode: resolve the token against the detected + enabled
  // agents (built-in Catty + probed CLIs), same list as the workbench.
  const mentionAgentOptions = useMemo(() => [
    { id: 'catty', name: t('ai.defaultAgent.catty') },
    ...externalAgents
      .filter((agent) => canJoinSquad(agent.id, externalAgents, detectedIds))
      .map((agent) => ({ id: agent.id, name: agent.name || agent.id })),
  ], [externalAgents, detectedIds, t]);

  const handleSend = useCallback(async () => {
    const draft = currentDraftRef.current;
    const currentPanelView = panelViewRef.current;
    const currentSessionView = activeSessionRef.current;
    // Adopt text that is still sitting in the composer DOM but not yet in the
    // draft (Enter-submit races the blur commit); without this the send reads an
    // empty draft and bails out silently.
    reconcilePendingComposerText(draft?.text);
    const liveDraft = currentDraftRef.current ?? draft;
    if (!validateNoteMentions(liveDraft?.attachments ?? [])) return;
    let trimmed = liveDraft?.text.trim() ?? '';
    // 引用卡片作为 📎 上下文块附加到消息末尾（splitWorkspaceContextText 会把它归入
    // contextSuffix，不参与 @agent / 语义路由解析），发送后清空卡片。
    if (quotedSnippetsRef.current.length > 0) {
      const quoteLines = quotedSnippetsRef.current.map((q) => `> ${q.text.split('\n').join('\n> ')}`).join('\n');
      trimmed = `${trimmed}${trimmed ? '\n\n' : '\n\n'}📎 引用内容\n${quoteLines}`.trim();
      quotedSnippetsRef.current = [];
      setQuotedSnippets([]);
    }
    // 📎 @文件 mention：把本轮选中的工作区文件正文内嵌进消息，再走后续
    // @agent / 语义路由（它们用 splitWorkspaceContextText 排除 📎 块）。
    if (fileMentionsRef.current.length) {
      const bridge = getNetcattyBridge() as unknown as WorkspaceFileBridge | undefined;
      trimmed = await buildWorkspaceFileContextMessage({
        text: trimmed,
        fileMentions: fileMentionsRef.current,
        bridge,
        target: effectiveWorkspaceFolder ?? undefined,
        header: t('aiWorkbench.fileContextHeader'),
      });
      fileMentionsRef.current = [];
    }
    // @agent mention designates the executor in EVERY mode (2026-12-22): parse
    // once here, strip the token from the task text and remember the agent.
    // Previously only the smart branch did this, so 监管/自主/协作 ignored @agent.
    // 📎 上下文块（可能内嵌文件正文）不参与 @agent 解析与语义路由：正文里的
    // "@xxx" 不是用户指定 agent，也不能被从正文里剥掉；发送时再拼回正文。
    const { task: taskBody, context: contextSuffix } = splitWorkspaceContextText(trimmed);
    const inlineMention = taskBody ? parseAgentMention(taskBody, mentionAgentOptions) : null;
    if (inlineMention) {
      trimmed = `${inlineMention.cleanedText}${contextSuffix}`;
      mentionAgentRef.current = inlineMention.agentId;
    }
    const routingText = inlineMention ? inlineMention.cleanedText : taskBody;
    // 🧠 智能模式 (2026-12-09 用户要求)：单任务不再强制弹「执行方案确认卡」。
    // 路由到监管（单 agent 直答）→ 不弹卡，用路由后的文本继续走直发流程；
    // 路由到监督 → 转交监督控制台直接执行；只有路由到协作（多 agent、需要
    // 确认分配）才弹卡。手动选模式时仍走确认卡。
    //
    // 模式判定（2026-12-10 用户要求）：交给主代理大模型按【语义意图】判断，
    // 不再用长度 / 分句数 / 关键词规则拍板。判定期间锁发送，失败兜底 auto。
    if (assistantMode === 'smart' && trimmed && !smartBypassRef.current) {
      if (modeResolvingRef.current) return;
      const routedText = routingText;
      const mentionAgentId = mentionAgentRef.current;
      let routedMode: SemanticMode;
      modeResolvingRef.current = true;
      setIsSending(true);
      try {
        const modeHostParams = {
          externalAgents,
          agentModelMap,
          hostAgentId: readHostCollabConfig().hostAgentId,
        };
        const decision = await requestSemanticMode({
          task: routedText,
          host: resolveHostAgentForMode(modeHostParams),
          hosts: resolveSemanticModeHosts(modeHostParams),
          permissionMode: globalPermissionMode as AIPermissionMode | undefined,
        });
        routedMode = decision.mode;
      } catch {
        // 理论上 requestSemanticMode 内部已吞掉所有异常；这里是最后一道保险。
        const fallback = classifyTaskMode(routedText).mode;
        routedMode = fallback === 'supervisor' || fallback === 'collab' ? fallback : 'auto';
      } finally {
        modeResolvingRef.current = false;
        setIsSending(false);
      }
      if (routedMode === 'supervisor') {
        // @agent 指定：监督运行的目标 agent 由会话/draft 决定，先切到该
        // agent 的草稿，SupervisorSidePanel 才会用它的 taskAgentId 起跑。
        if (mentionAgentId) prepareAgentSelection(mentionAgentId);
        handleAssistantModeChange('supervisor');
        window.setTimeout(() => {
          const input = panelRootRef.current?.querySelector<HTMLTextAreaElement>('[data-supervisor-composer-input]');
          const sendButton = panelRootRef.current?.querySelector<HTMLButtonElement>('[data-supervisor-composer-send]');
          if (!input || !sendButton) return;
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, trimmed);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          window.setTimeout(() => sendButton.click(), 80);
        }, 400);
        return;
      }
      if (routedMode === 'collab') {
        setSmartConfirm({
          text: trimmed,
          mode: routedMode,
          phases: planTaskPhases(routedText),
          agentId: mentionAgentId ?? undefined,
        });
        return;
      }
      // auto: `trimmed` 已是剥除 @token 后并拼回上下文块的完整 payload，直接发。
    }
    smartBypassRef.current = false;
    const sendScopeKey = scopeKey;
    const attachments = (liveDraft?.attachments ?? []).map((file) => ({
      base64Data: file.base64Data,
      mediaType: file.mediaType,
      filename: file.filename,
      filePath: file.filePath,
      terminalSelection: file.terminalSelection,
      vaultNoteId: file.vaultNoteId,
      vaultNoteTitle: file.vaultNoteTitle,
      previewText: file.previewText,
      lineCount: file.lineCount,
    }));
    const hasInlineTextAttachments = attachments.some(isInlineTextAttachment);
    if ((!trimmed && !hasInlineTextAttachments) || isStreaming) return;
    // Note-only sends (empty text + a mentioned note) still need a usable
    // session title: fall back to the first mentioned note's title so these
    // conversations don't all show up as "Untitled" in history.
    const noteOnlyTitle = attachments.find(
      (attachment) => isVaultNoteAttachment(attachment) && attachment.vaultNoteTitle,
    )?.vaultNoteTitle ?? '';
    const titleText = trimmed || noteOnlyTitle.trim();
    // @agent（inline 或 workbench 透传）显式指定执行方：允许它与当前面板 agent
    // 不同，不能被下面「等待期间 agent 被切换」的防抖守卫误杀（2026-12-22）。
    const explicitAgentOverride = mentionAgentRef.current != null;
    const sendAgentId = mentionAgentRef.current
      ?? (currentSessionView?.agentId ?? liveDraft?.agentId ?? currentAgentId);
    mentionAgentRef.current = null;
    const agentConfig = sendAgentId !== 'catty' ? findEnabledExternalAgent(externalAgents, sendAgentId) : undefined;
    if (sendAgentId !== 'catty' && !agentConfig) return;
    // 模型按目标 agent 选择：@ 指定了别的 agent 时不能套用当前面板 agent 的模型。
    const selectedModelForSendAgent = (): string | undefined => {
      if (sendAgentId === currentAgentId) return selectedAgentModel;
      if (sendAgentId === 'catty') return undefined;
      const presets = getAgentModelPresets(
        agentConfig?.command,
        getExternalAgentSdkBackend(agentConfig),
      );
      const stored = agentModelMapRef.current[sendAgentId];
      if (stored) return normalizeStoredAgentModelSelection(stored, presets) ?? stored;
      return presets[0] ? resolveAgentModelSelection(presets[0]) : undefined;
    };

    const selectedSkillSlugs = liveDraft?.selectedUserSkillSlugs ?? [];
    const modelPrompt = buildPromptWithTerminalSelectionAttachments(trimmed, attachments);
    const modelAttachments = attachments.filter((attachment) => !isInlineTextAttachment(attachment));
    const isDraftMode = currentPanelView.mode === 'draft';

    flushDraftText();
    const submittedText = liveDraft?.text ?? '';
    const keepPendingAfterSend = () => {
      const pending = pendingComposerTextRef.current;
      return pending != null && pending !== submittedText;
    };
    const sendGateKey = currentSessionView?.id ?? `draft:${scopeKey}`;
    if (!tryBeginSendForKey(sendGateKey)) {
      return;
    }
    let sessionSendGateKey: string | null = null;
    const sendEpoch = sendEpochRef.current;
    const isSendStale = () => sendEpochRef.current !== sendEpoch;
    setIsSending(true);

    try {
      const sendBridge = getNetcattyBridge();
      if (sendBridge?.aiSyncProviders && providers.length > 0) {
        await sendBridge.aiSyncProviders(providers);
      }
      if (sendBridge?.aiSyncWebSearch) {
        await sendBridge.aiSyncWebSearch(webSearchConfig?.apiHost || null, webSearchConfig?.apiKey || null);
      }
      // A quick send must await the same config probe as the picker. Its model
      // also takes precedence over App Server's built-in model catalog.
      // 仅当发送方就是当前面板 agent 时探测的结果才适用（2026-12-22 @agent）。
      const sameAgent = sendAgentId === currentAgentId;
      const configModel = sameAgent ? await loadCodexConfigModel() : null;
      let sendSelectedAgentModel = sameAgent ? (configModel ?? selectedAgentModel) : selectedModelForSendAgent();
      if (sameAgent && !configModel && currentAgentConfig && shouldLoadSdkRuntimeModels(currentAgentConfig)) {
        const runtimeTarget = buildExternalAgentRuntimeModelTarget(currentAgentConfig);
        if (runtimeTarget) {
          const catalog = await loadSdkRuntimeModelCatalog(runtimeTarget);
          if (catalog) {
            applySdkRuntimeModelCatalog(runtimeTarget, catalog, { adoptCurrentModel: true });
            const runtimePresets = mergeFallbackThinkingLevels(
              normalizeSdkRuntimeModelPresets(catalog.models, catalog.currentModelId),
              getAgentModelPresets(
                currentAgentConfig.command,
                getExternalAgentSdkBackend(currentAgentConfig),
              ),
            );
            const storedModelId = agentModelMapRef.current[sendAgentId];
            if (
              catalog.currentModelId
              && shouldAdoptSdkCurrentModel(catalog.currentModelId, storedModelId, runtimePresets)
            ) {
              sendSelectedAgentModel = catalog.currentModelId;
            } else if (shouldUseStoredAgentModel(storedModelId, runtimePresets)) {
              sendSelectedAgentModel = normalizeStoredAgentModelSelection(
                storedModelId,
                runtimePresets,
              ) ?? storedModelId ?? sendSelectedAgentModel;
            } else if (runtimePresets[0]) {
              sendSelectedAgentModel = resolveAgentModelSelection(runtimePresets[0]);
            }
          }
        }
      }
      setIsSending(false);
      // Compose the driver-facing `<modelId>/<effort>` from the pure model id
      // and the independently stored effort (legacy suffix still honoured).
      if (sendAgentId !== 'catty' && sendSelectedAgentModel) {
        const sendPresets = getAgentModelPresets(
          agentConfig?.command,
          getExternalAgentSdkBackend(agentConfig),
        );
        sendSelectedAgentModel = composeAgentModelSelection({
          modelId: sendSelectedAgentModel,
          effort: agentThinkingMap?.[sendAgentId] || '',
          presets: sendPresets,
        });
      }
      const sendPermissionMode = permissionModeRef.current;
      if (isSendStale()) return;
      // In-flight agent switch guard: only applies to implicit sends. An explicit
      // @agent designation legitimately targets a different agent than the
      // panel's current one (2026-12-22).
      if (currentAgentId !== sendAgentId && !explicitAgentOverride) return;
      const liveView = panelViewRef.current;
      if (liveView.mode !== currentPanelView.mode) return;
      if (
        currentPanelView.mode === 'session'
        && liveView.mode === 'session'
        && liveView.sessionId !== currentPanelView.sessionId
      ) {
        return;
      }
      void warmAiMarkdownRenderer();
      let sessionId = currentSessionView?.id ?? null;
      let currentSession = currentSessionView ?? null;
      if (isDraftMode) {
        const scope: AISessionScope = { type: scopeType, targetId: scopeTargetId, hostIds: scopeHostIds };
        const createdSession = createSession(scope, sendAgentId);
        sessionId = createdSession.id;
        currentSession = createdSession;
        clearScopeDraft({ keepPendingText: keepPendingAfterSend() });
        showScopeSessionView(createdSession.id);
        setActiveSessionId(createdSession.id);
        sessionSendGateKey = sessionId;
        if (!tryBeginSendForKey(sessionSendGateKey)) {
          return;
        }
      }

      if (!sessionId) {
        return;
      }

      if (isAIChatSessionStreaming(sessionId)) {
        return;
      }
      const isExternalAgent = sendAgentId !== 'catty';

      const sendActiveProvider = isExternalAgent ? activeProvider : effectiveActiveProvider;
      const sendActiveModelId = isExternalAgent ? activeModelId : effectiveActiveModelId;

      if (!isExternalAgent && !sendActiveProvider) {
        addMessageToSession(sessionId, {
          id: generateId(), role: 'user', content: trimmed,
          ...(attachments.length > 0 ? { attachments } : {}),
          timestamp: Date.now(),
        });
        addMessageToSession(sessionId, { id: generateId(), role: 'assistant', content: t('ai.chat.noProvider'), timestamp: Date.now() });
        if (currentPanelView.mode === 'session') {
          clearScopeDraft({ keepPendingText: keepPendingAfterSend() });
          showScopeSessionView(sessionId);
        }
        return;
      }

      if (!isExternalAgent && !sendActiveModelId.trim()) {
        addMessageToSession(sessionId, {
          id: generateId(), role: 'user', content: trimmed,
          ...(attachments.length > 0 ? { attachments } : {}),
          timestamp: Date.now(),
        });
        addMessageToSession(sessionId, { id: generateId(), role: 'assistant', content: t('ai.chat.noProviderModel'), timestamp: Date.now() });
        if (currentPanelView.mode === 'session') {
          clearScopeDraft({ keepPendingText: keepPendingAfterSend() });
          showScopeSessionView(sessionId);
        }
        return;
      }
      addMessageToSession(sessionId, {
        id: generateId(), role: 'user', content: trimmed,
        ...(attachments.length > 0 ? { attachments } : {}),
        timestamp: Date.now(),
      });
      clearScopeDraft({ keepPendingText: keepPendingAfterSend() });
      showScopeSessionView(sessionId);
      setActiveSessionId(sessionId);
      setStreamingForScope(sessionId, true);

      const assistantMsgId = generateId();
      addMessageToSession(sessionId, {
        id: assistantMsgId, role: 'assistant', content: '', timestamp: Date.now(),
        model: isExternalAgent
          ? (sendSelectedAgentModel || agentConfig?.name || 'external')
          : (sendActiveModelId || sendActiveProvider?.defaultModel || ''),
        providerId: isExternalAgent ? undefined : sendActiveProvider?.providerId,
      });

      const abortController = new AbortController();
      abortControllersRef.current.set(sessionId, abortController);
      currentSession = currentSession ?? sessionsRef.current.find((session) => session.id === sessionId) ?? null;

      if (isExternalAgent) {
        if (!agentConfig) {
          updateMessageById(sessionId, assistantMsgId, msg => ({ ...msg, content: 'External agent not found. Please check settings.', executionStatus: 'failed' }));
          setStreamingForScope(sessionId, false);
          return;
        }
        try {
          const existingExternalSessionId = currentSession?.externalSessionId;
          await sendToExternalAgent(sessionId, assistantMsgId, modelPrompt, agentConfig, abortController, modelAttachments, {
            existingSessionId: existingExternalSessionId,
            updateExternalSessionId: updateSessionExternalSessionId,
            historyMessages: buildExternalAgentHistoryMessagesForBridge(currentSession?.messages ?? [], existingExternalSessionId),
            terminalSessions,
            defaultTargetSession,
            providers,
            selectedAgentModel: sendSelectedAgentModel,
            toolIntegrationMode,
            selectedUserSkillSlugs: selectedSkillSlugs,
            permissionMode: sendPermissionMode,
          });
        } catch (err) {
          reportStreamError(sessionId, abortController.signal, err);
        }
        updateLastMessage(sessionId, msg => msg.statusText ? { ...msg, statusText: '' } : msg);
        setStreamingForScope(sessionId, false);
        abortControllersRef.current.delete(sessionId);
        autoTitleSession(sessionId, titleText);
      } else {
        const toolScope = {
          type: scopeType,
          targetId: scopeTargetId,
          label: scopeLabel,
        } as const;
        await sendToCattyAgent(sessionId, sendScopeKey, modelPrompt, abortController, currentSession ?? undefined, assistantMsgId, {
          activeProvider: sendActiveProvider,
          activeModelId: sendActiveModelId,
          reasoningEffort: selectedCattyThinking,
          scopeType,
          scopeTargetId,
          scopeLabel,
          globalPermissionMode: sendPermissionMode,
          commandBlocklist,
          commandTimeout,
          responseIdleTimeout,
          terminalSessions,
          webSearchConfig,
          getExecutorContext: () => buildExecutorContextForScope(toolScope),
          autoTitleSession,
          selectedUserSkillSlugs: selectedSkillSlugs,
          titleText,
        }, modelAttachments.length > 0 ? modelAttachments : undefined);
      }
    } finally {
      setIsSending(false);
      endSendForKey(sendGateKey);
      if (sessionSendGateKey && sessionSendGateKey !== sendGateKey) {
        endSendForKey(sessionSendGateKey);
      }
    }
  }, [
    validateNoteMentions, loadCodexConfigModel,
    isStreaming, activeProvider, effectiveActiveProvider, effectiveActiveModelId, selectedCattyThinking, scopeKey, currentAgentId,
    activeModelId, externalAgents,
    createSession, addMessageToSession, updateMessageById, updateLastMessage,
    setStreamingForScope,
    sendToExternalAgent, sendToCattyAgent, reportStreamError, autoTitleSession, t,
    abortControllersRef, terminalSessions, defaultTargetSession, providers, selectedAgentModel, updateSessionExternalSessionId,
    scopeType, scopeTargetId, scopeHostIds, scopeLabel, commandBlocklist, commandTimeout, responseIdleTimeout, webSearchConfig, buildExecutorContextForScope,
    toolIntegrationMode,
    clearScopeDraft, showScopeSessionView, setActiveSessionId,
    flushDraftText, reconcilePendingComposerText, currentAgentConfig, buildExternalAgentRuntimeModelTarget,
    loadSdkRuntimeModelCatalog, applySdkRuntimeModelCatalog,
    mentionAgentOptions, assistantMode, prepareAgentSelection,
  ]);
  const handleSendRef = useRef(handleSend);
  handleSendRef.current = handleSend;

  // 🧠 智能模式确认后执行：切到目标模式，再按该模式的入口派发任务文本。
  // 多阶段计划（phases.length > 1）时逐阶段串行执行：supervisor 阶段等待
  // 监管 run 终态，collab 阶段等待 netcatty:collab-run-done；上一阶段的
  // 产出摘要拼进下一阶段 prompt 作为上下文衔接。
  const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  const waitForSupervisorTerminal = useCallback(async (startedBefore: number, timeoutMs = 60 * 60_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(2000);
      const snap = supervisorSessionStore.getSnapshot();
      const terminal = snap.status === 'completed'
        || snap.status === 'stopped'
        // 监督状态枚举没有 'error'（连续出错停机是 'error_loop'）——旧比较永远为 false，
        // 智能流水线要等到 'idle' 才继续，多等一轮轮询。
        || snap.status === 'error_loop'
        || snap.status === 'idle';
      if (terminal && snap.updatedAt !== null && snap.updatedAt > startedBefore) return snap;
      if (snap.finishedAt !== null && snap.finishedAt > startedBefore) return snap;
    }
    return null;
  }, []);
  const waitForCollabDone = useCallback(async (timeoutMs = 2 * 60 * 60_000) => {
    return new Promise<{ finalText?: string; error?: string } | null>((resolve) => {
      const timer = window.setTimeout(() => { window.removeEventListener('netcatty:collab-run-done', onDone); resolve(null); }, timeoutMs);
      const onDone = (event: Event) => {
        window.clearTimeout(timer);
        window.removeEventListener('netcatty:collab-run-done', onDone);
        const detail = (event as CustomEvent<{ finalText?: string; error?: string }>).detail || {};
        resolve(detail);
      };
      window.addEventListener('netcatty:collab-run-done', onDone);
    });
  }, []);
  const runSmartPipeline = useCallback(async (phases: SmartPhase[]) => {
    let carry = '';
    for (let index = 0; index < phases.length; index++) {
      const phase = phases[index];
      const phasePrompt = carry
        ? `${phase.goal}\n\n（上一阶段产出摘要，供衔接参考：\n${carry.slice(0, 2000)}）`
        : phase.goal;
      if (phase.mode === 'supervisor') {
        handleAssistantModeChange('supervisor');
        await sleep(500);
        const startedBefore = Date.now();
        const input = panelRootRef.current?.querySelector<HTMLTextAreaElement>('[data-supervisor-composer-input]');
        const sendButton = panelRootRef.current?.querySelector<HTMLButtonElement>('[data-supervisor-composer-send]');
        if (input && sendButton) {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, phasePrompt);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await sleep(80);
          sendButton.click();
          const snap = await waitForSupervisorTerminal(startedBefore);
          const lastRound = snap?.rounds?.length ? snap.rounds[snap.rounds.length - 1] : null;
          carry = lastRound?.text || lastRound?.digest || carry;
        }
        continue;
      }
      if (phase.mode === 'collab') {
        handleAssistantModeChange('collab');
        await sleep(500);
        const donePromise = waitForCollabDone();
        try { window.dispatchEvent(new CustomEvent('netcatty:collab-task', { detail: { text: phasePrompt, autoRun: true } })); } catch { /* ignore */ }
        const done = await donePromise;
        carry = done?.finalText || carry;
        continue;
      }
      // auto phase: plain chat send; completion is best-effort via isStreaming.
      handleAssistantModeChange('auto');
      smartBypassRef.current = true;
      setInputValue(phasePrompt);
      await sleep(400);
      void handleSendRef.current();
      await sleep(5000);
    }
  }, [handleAssistantModeChange, setInputValue, waitForSupervisorTerminal, waitForCollabDone]);
  const runSmartConfirm = useCallback((target: AiAssistantMode, phases?: SmartPhase[]) => {
    const text = smartConfirm?.text ?? '';
    const agentId = smartConfirm?.agentId;
    setSmartConfirm(null);
    if (!text) return;
    // 协作只驱动外部 CLI：@Catty（内置）在协作模式按单代理 Catty 直发（2026-12-22）。
    const finalTarget: AiAssistantMode = target === 'collab' && agentId === 'catty' ? 'auto' : target;
    if (phases && phases.length > 1) {
      void runSmartPipeline(phases);
      return;
    }
    if (finalTarget === 'smart' || finalTarget === 'auto') {
      if (agentId) {
        mentionAgentRef.current = agentId;
        prepareAgentSelection(agentId);
      }
      handleAssistantModeChange('auto');
      smartBypassRef.current = true;
      setInputValue(text);
      // 确认后立即发送：不再依赖定时器套定时器（用户在确认卡上按回车时，
      // 任何一层被 isSending/守卫吞掉都会表现为「回车没反应」）。
      window.setTimeout(() => {
        setIsSending(false);
        void handleSendRef.current();
      }, 350);
      return;
    }
    if (finalTarget === 'supervisor' && agentId) {
      // @agent 指定监督运行的执行方：先切到该 agent 的草稿再起监督。
      prepareAgentSelection(agentId);
    }
    handleAssistantModeChange(finalTarget);
    window.setTimeout(() => {
      if (finalTarget === 'collab') {
        let configForRun: HostCollabConfig | undefined;
        if (agentId && agentId !== 'catty') {
          const base = readHostCollabConfig();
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
        // CollabSidePanel listens on mount; dispatch after the mode remount.
        try {
          window.dispatchEvent(new CustomEvent('netcatty:collab-task', {
            detail: { text, ...(configForRun ? { config: configForRun, autoRun: true } : {}) },
          }));
        } catch { /* ignore */ }
        return;
      }
      let attempts = 0;
      const fillSupervisor = () => {
        const input = panelRootRef.current?.querySelector<HTMLTextAreaElement>('[data-supervisor-composer-input]');
        const sendButton = panelRootRef.current?.querySelector<HTMLButtonElement>('[data-supervisor-composer-send]');
        if (input && sendButton) {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          window.setTimeout(() => sendButton.click(), 80);
          return;
        }
        attempts += 1;
        if (attempts < 25) window.setTimeout(fillSupervisor, 120);
      };
      window.setTimeout(fillSupervisor, 120);
    }, 400);
  }, [smartConfirm, handleAssistantModeChange, setInputValue, runSmartPipeline, prepareAgentSelection]);

  const handleCompact = useCallback(async () => {
    const session = activeSessionRef.current;
    if (
      currentAgentId !== 'catty'
      || !session
      || isStreaming
      || isAIChatSessionStreaming(session.id)
      || !effectiveActiveProvider
      || !effectiveActiveModelId.trim()
    ) {
      return;
    }

    if (!tryBeginSendForKey(session.id)) return;

    const controller = new AbortController();
    abortControllersRef.current.set(session.id, controller);
    setStreamingForScope(session.id, true);
    try {
      await sendToCattyAgent(
        session.id,
        scopeKey,
        '',
        controller,
        session,
        '',
        {
          activeProvider: effectiveActiveProvider,
          activeModelId: effectiveActiveModelId,
          reasoningEffort: selectedCattyThinking,
          scopeType,
          scopeTargetId,
          scopeLabel,
          globalPermissionMode,
          commandBlocklist,
          commandTimeout,
          responseIdleTimeout,
          terminalSessions,
          webSearchConfig,
          getExecutorContext: () => buildExecutorContextForScope({
            type: scopeType,
            targetId: scopeTargetId,
            label: scopeLabel,
          }),
          autoTitleSession: () => {},
          selectedUserSkillSlugs: [],
          forceCompaction: true,
        },
      );
    } finally {
      setStreamingForScope(session.id, false);
      if (abortControllersRef.current.get(session.id) === controller) {
        abortControllersRef.current.delete(session.id);
      }
      endSendForKey(session.id);
    }
  }, [
    abortControllersRef,
    buildExecutorContextForScope,
    commandBlocklist,
    commandTimeout,
    responseIdleTimeout,
    currentAgentId,
    effectiveActiveModelId,
    effectiveActiveProvider,
    selectedCattyThinking,
    globalPermissionMode,
    isStreaming,
    scopeKey,
    scopeLabel,
    scopeTargetId,
    scopeType,
    sendToCattyAgent,
    setStreamingForScope,
    terminalSessions,
    webSearchConfig,
  ]);

  const handleSteer = useCallback(async () => {
    const sessionId = activeSessionRef.current?.id;
    const draft = currentDraftRef.current;
    if (!sessionId || !draft || steeringSessionId || !canSteerCurrentTurn) return;

    if (!validateNoteMentions(draft.attachments)) return;
    const trimmed = draft.text.trim();
    const attachments = draft.attachments.map((file) => ({
      base64Data: file.base64Data,
      mediaType: file.mediaType,
      filename: file.filename,
      filePath: file.filePath,
      terminalSelection: file.terminalSelection,
      vaultNoteId: file.vaultNoteId,
      vaultNoteTitle: file.vaultNoteTitle,
      previewText: file.previewText,
      lineCount: file.lineCount,
    }));
    const hasInlineTextAttachments = attachments.some(isInlineTextAttachment);
    if (!trimmed && !hasInlineTextAttachments) return;

    const userMessageId = generateId();
    const modelPrompt = buildPromptWithTerminalSelectionAttachments(trimmed, attachments);
    const modelAttachments = attachments.filter((attachment) => !isInlineTextAttachment(attachment));
    setSteerWarnings(current => {
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
    setSteeringSessionId(sessionId);
    try {
      const result = await steerExternalAgent({
        chatSessionId: sessionId,
        userMessageId,
        userText: trimmed,
        prompt: modelPrompt,
        attachments,
        attachedImages: modelAttachments,
      });
      if (result.status === 'accepted') {
        if (currentDraftRef.current === draft) clearScopeDraft();
        return;
      }
      if (result.status !== 'cancelled') {
        setSteerWarnings(current => ({
          ...current,
          [sessionId]: { reason: result.status, turnKind: result.turnKind },
        }));
      }
    } finally {
      setSteeringSessionId(current => current === sessionId ? null : current);
    }
  }, [
    validateNoteMentions, canSteerCurrentTurn, clearScopeDraft, steerExternalAgent, steeringSessionId]);

  const stopStreamingForSession = useCallback(async (sessionId: string) => {
    const controller = abortControllersRef.current.get(sessionId);
    setStreamingForScope(sessionId, false);
    updateLastMessage(sessionId, (msg) => ({
      ...msg,
      statusText: '',
      executionStatus: msg.executionStatus === 'running' ? 'cancelled' : msg.executionStatus,
    }));
    await stopAgentTurn({
      chatSessionId: sessionId,
      abortController: controller,
      bridge: getNetcattyBridge(),
      reason: 'user',
    });
    await getAgentRuntime().waitForActiveTurn(sessionId);
    if (controller && abortControllersRef.current.get(sessionId) === controller) {
      abortControllersRef.current.delete(sessionId);
    }
  }, [setStreamingForScope, updateLastMessage, abortControllersRef]);

  const { addGrant } = useAIPermissionGrantsState();

  useEffect(() => {
    return registerGrantPersister((rule) => { addGrant(rule); });
  }, [addGrant]);

  const handleStop = useCallback(() => {
    if (!activeSessionId) return;
    setSteeringSessionId(current => current === activeSessionId ? null : current);
    setSteerWarnings(current => {
      const next = { ...current };
      delete next[activeSessionId];
      return next;
    });
    stopStreamingForSession(activeSessionId);
  }, [activeSessionId, stopStreamingForSession]);

  // ── Phone monitoring bridge: dashboard remote control + live stream ──
  const handleMonitorRemoteSend = useCallback((payload: { sessionId: string | null; text: string }) => {
    const targetId = payload.sessionId;
    if (targetId) {
      // Stale snapshot id (session deleted on desktop): dropping is safer than
      // silently creating a new session the user did not pick.
      if (!sessionsRef.current.some((session) => session.id === targetId)) return;
      if (targetId !== activeSessionRef.current?.id) {
        showScopeSessionView(targetId);
        setActiveSessionId(targetId);
      }
    }
    setInputValue(payload.text);
    // Wait until the panel view actually lands on the target session before
    // sending. If it never settles (e.g. the view keeps getting demoted),
    // DO NOT fall through to handleSend: its draft branch would create a
    // brand-new session instead of continuing the phone-selected one. The
    // text simply stays in the composer, nothing is lost.
    const trySend = (attempt: number) => {
      const view = panelViewRef.current;
      const settled = !targetId || (view.mode === 'session' && view.sessionId === targetId && activeSessionRef.current?.id === targetId);
      if (settled) {
        void handleSendRef.current();
        return;
      }
      if (attempt >= 40) return;
      setTimeout(() => trySend(attempt + 1), 50);
    };
    setTimeout(() => trySend(0), 50);
  }, [setActiveSessionId, setInputValue, showScopeSessionView]);
  useMonitorBridge({
    sessions,
    streamingSessionIds,
    onRemoteSend: handleMonitorRemoteSend,
    shouldHandleRemoteSend: (cmd) => !cmd.sessionId || visibleHistorySessionIdsRef.current.has(cmd.sessionId),
    onRemoteStop: (sessionId) => {
      const id = sessionId ?? activeSessionRef.current?.id;
      if (id) void stopStreamingForSession(id);
    },
  });

  // ── Branch chat (Codex-style): a second sidebar inheriting the main chat ──
  const [branchSessionId, setBranchSessionId] = useState<string | null>(null);
  const [branchInput, setBranchInput] = useState('');
  const branchSessionIdRef = useRef<string | null>(null);
  branchSessionIdRef.current = branchSessionId;
  // 2026-11-23 用户要求：启用分支后不显示历史对话信息。分支会话仍完整继承
  // 截断点之前的历史（作为模型上下文），但显示层从分支点之后开始 —— 初始
  // 为空，只有分支里的新发言可见。切回主线不受影响。
  const branchForkCountRef = useRef(0);
  const branchSession = useMemo(
    () => (branchSessionId ? sessions.find((session) => session.id === branchSessionId) ?? null : null),
    [branchSessionId, sessions],
  );
  const branchMessages = branchSession && branchForkCountRef.current > 0
    ? branchSession.messages.slice(branchForkCountRef.current)
    : branchSession?.messages ?? [];
  const isBranchStreaming = branchSessionId ? streamingSessionIds.has(branchSessionId) : false;

  /**
   * Branch from one specific assistant turn: the branch inherits the main chat
   * memory up to and including that reply only. Later turns of the main chat
   * (even ones produced after this click) never leak into the branch, and any
   * older turn can still be branched at any time.
   */
  const handleBranchFromMessage = useCallback((messageId: string) => {
    const source = activeSessionRef.current;
    if (!source) return;
    const created = createBranchSession(source.id, { uptoMessageId: messageId });
    if (!created) return;
    const previous = branchSessionIdRef.current;
    if (previous && previous !== created.id) {
      void stopStreamingForSession(previous);
      deleteSession(previous);
    }
    setBranchInput('');
    // Hide inherited history from the branch display (context is kept for the
    // model — see branchForkCountRef above).
    branchForkCountRef.current = created.messages.length;
    setBranchSessionId(created.id);
  }, [createBranchSession, deleteSession, stopStreamingForSession]);

  /**
   * 「回退」某条用户消息（2026-12-10 用户要求）：删掉这条及其之后的所有消息
   * （含 AI 回复），并把这条文字回填输入框，相当于「从这里重来」。
   */
  const handleRewindMessage = useCallback((messageId: string, text: string) => {
    const session = activeSessionRef.current;
    if (!session) return;
    // 有正在进行的流式回复时先停掉，避免被截断的回复继续写回。
    if (isAIChatSessionStreaming(session.id)) void stopStreamingForSession(session.id);
    const removed = truncateMessagesFrom ? truncateMessagesFrom(session.id, messageId) : null;
    // 无论截断与否都把文字回填，方便用户直接编辑重发。
    setInputValue(removed ?? text);
  }, [truncateMessagesFrom, setInputValue, stopStreamingForSession]);

  const handleCloseBranch = useCallback(() => {
    branchForkCountRef.current = 0;
    setBranchSessionId(null);
  }, []);

  const handleStopBranch = useCallback(() => {
    const current = branchSessionIdRef.current;
    if (current) void stopStreamingForSession(current);
  }, [stopStreamingForSession]);

  const handleBranchSend = useCallback(async () => {
    const branchId = branchSessionIdRef.current;
    const session = branchId ? sessionsRef.current.find((s) => s.id === branchId) : undefined;
    const trimmed = branchInput.trim();
    if (!session || !trimmed || isAIChatSessionStreaming(session.id)) return;
    const sendAgentId = session.agentId;
    const agentConfig = sendAgentId !== 'catty' ? findEnabledExternalAgent(externalAgents, sendAgentId) : undefined;
    if (sendAgentId !== 'catty' && !agentConfig) return;
    const sendGateKey = session.id;
    if (!tryBeginSendForKey(sendGateKey)) return;
    try {
      const sendBridge = getNetcattyBridge();
      if (sendBridge?.aiSyncProviders && providers.length > 0) {
        await sendBridge.aiSyncProviders(providers);
      }
      if (sendBridge?.aiSyncWebSearch) {
        await sendBridge.aiSyncWebSearch(webSearchConfig?.apiHost || null, webSearchConfig?.apiKey || null);
      }
      const isExternalAgent = sendAgentId !== 'catty';
      const sendActiveProvider = isExternalAgent ? activeProvider : cattyAgentProvider;
      const sendActiveModelId = isExternalAgent ? activeModelId : cattyAgentModelId;
      if (!isExternalAgent && !sendActiveProvider) {
        addMessageToSession(session.id, { id: generateId(), role: 'user', content: trimmed, timestamp: Date.now() });
        addMessageToSession(session.id, { id: generateId(), role: 'assistant', content: t('ai.chat.noProvider'), timestamp: Date.now() });
        setBranchInput('');
        return;
      }
      if (!isExternalAgent && !sendActiveModelId.trim()) {
        addMessageToSession(session.id, { id: generateId(), role: 'user', content: trimmed, timestamp: Date.now() });
        addMessageToSession(session.id, { id: generateId(), role: 'assistant', content: t('ai.chat.noProviderModel'), timestamp: Date.now() });
        setBranchInput('');
        return;
      }
      addMessageToSession(session.id, { id: generateId(), role: 'user', content: trimmed, timestamp: Date.now() });
      setBranchInput('');
      setStreamingForScope(session.id, true);
      const assistantMsgId = generateId();
      addMessageToSession(session.id, {
        id: assistantMsgId, role: 'assistant', content: '', timestamp: Date.now(),
        model: isExternalAgent
          ? (selectedAgentModel || agentConfig?.name || 'external')
          : (sendActiveModelId || sendActiveProvider?.defaultModel || ''),
        providerId: isExternalAgent ? undefined : sendActiveProvider?.providerId,
      });
      const abortController = new AbortController();
      abortControllersRef.current.set(session.id, abortController);
      const liveSession = sessionsRef.current.find((s) => s.id === session.id);
      const branchPresets = isExternalAgent
        ? getAgentModelPresets(agentConfig?.command, getExternalAgentSdkBackend(agentConfig))
        : [];
      const branchSelectedAgentModel = isExternalAgent
        ? composeAgentModelSelection({
          modelId: selectedAgentModel,
          effort: agentThinkingMap?.[sendAgentId] || '',
          presets: branchPresets,
        })
        : undefined;
      if (isExternalAgent && agentConfig) {
        try {
          // Branches never resume the parent's CLI thread: a fresh thread with
          // a replayed-history context keeps the main thread safe to keep
          // streaming concurrently.
          await sendToExternalAgent(session.id, assistantMsgId, trimmed, agentConfig, abortController, [], {
            existingSessionId: undefined,
            updateExternalSessionId: updateSessionExternalSessionId,
            historyMessages: buildExternalAgentHistoryMessagesForBridge(liveSession?.messages ?? [], undefined),
            terminalSessions,
            defaultTargetSession,
            providers,
            selectedAgentModel: branchSelectedAgentModel,
            toolIntegrationMode,
            selectedUserSkillSlugs: [],
            permissionMode: permissionModeRef.current,
          });
        } catch (err) {
          reportStreamError(session.id, abortController.signal, err);
        }
        updateLastMessage(session.id, msg => msg.statusText ? { ...msg, statusText: '' } : msg);
        setStreamingForScope(session.id, false);
        abortControllersRef.current.delete(session.id);
      } else {
        await sendToCattyAgent(session.id, scopeKey, trimmed, abortController, liveSession, assistantMsgId, {
          activeProvider: sendActiveProvider,
          activeModelId: sendActiveModelId,
          reasoningEffort: selectedCattyThinking,
          scopeType,
          scopeTargetId,
          scopeLabel,
          globalPermissionMode: permissionModeRef.current,
          commandBlocklist,
          commandTimeout,
          responseIdleTimeout,
          terminalSessions,
          webSearchConfig,
          getExecutorContext: () => buildExecutorContextForScope({ type: scopeType, targetId: scopeTargetId, label: scopeLabel }),
          autoTitleSession,
          selectedUserSkillSlugs: [],
        });
        setStreamingForScope(session.id, false);
      }
    } finally {
      endSendForKey(sendGateKey);
    }
  }, [
    branchInput, externalAgents, providers, activeProvider, activeModelId, cattyAgentProvider, cattyAgentModelId,
    selectedAgentModel, selectedCattyThinking, toolIntegrationMode, terminalSessions, defaultTargetSession,
    webSearchConfig, commandBlocklist, commandTimeout, responseIdleTimeout, scopeKey, scopeType, scopeTargetId, scopeLabel,
    addMessageToSession, updateLastMessage, updateSessionExternalSessionId, setStreamingForScope,
    sendToExternalAgent, sendToCattyAgent, reportStreamError, autoTitleSession, t, buildExecutorContextForScope,
  ]);

  // Always provided so the second sidebar can render as soon as a branch opens.
  const branchChat = useMemo(() => ({
    session: branchSession,
    messages: branchMessages,
    isStreaming: isBranchStreaming,
    inputValue: branchInput,
    setInputValue: setBranchInput,
    onSend: handleBranchSend,
    onStop: handleStopBranch,
    onClose: handleCloseBranch,
    canSend: canSendCurrentAgent,
    agentName: branchSession?.agentId === 'catty' ? 'Catty Agent' : branchSession ? externalAgents.find(a => a.id === branchSession.agentId)?.name : undefined,
    modelName: branchSession?.agentId === 'catty'
      ? (cattyAgentModelId || cattyAgentProvider?.defaultModel || '')
      : (branchSession ? (selectedAgentModel || externalAgents.find(a => a.id === branchSession.agentId)?.name || '') : ''),
  }), [
    branchSession, branchMessages, isBranchStreaming, branchInput, handleBranchSend, handleStopBranch,
    handleCloseBranch, canSendCurrentAgent, externalAgents, cattyAgentModelId, cattyAgentProvider,
    selectedAgentModel,
  ]);

  useEffect(() => {
    if (!activeSessionId || isStreaming) return;
    setSteeringSessionId(current => current === activeSessionId ? null : current);
    setSteerWarnings(current => {
      if (!current[activeSessionId]) return current;
      const next = { ...current };
      delete next[activeSessionId];
      return next;
    });
  }, [activeSessionId, isStreaming]);

  const steerWarning = useMemo(() => {
    if (!activeSessionId) return undefined;
    const warning = steerWarnings[activeSessionId];
    if (!warning) return undefined;
    if (warning.reason === 'not-steerable' && warning.turnKind === 'review') {
      return t('ai.codex.steer.notSteerableReview');
    }
    if (warning.reason === 'not-steerable' && warning.turnKind === 'compact') {
      return t('ai.codex.steer.notSteerableCompact');
    }
    if (warning.reason === 'busy') return t('ai.codex.steer.busy');
    if (warning.reason === 'inactive') return t('ai.codex.steer.inactive');
    if (warning.reason === 'unsupported') return t('ai.codex.steer.unsupported');
    return t('ai.codex.steer.failed');
  }, [activeSessionId, steerWarnings, t]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      applyHistorySessionSelection(sessionId, {
        showSessionView: showScopeSessionView,
        setActiveSessionId,
        closeHistory: () => setShowHistory(false),
      });
    },
    [setActiveSessionId, showScopeSessionView],
  );

  const handleDeleteSession = useCallback(
    async (e: React.MouseEvent, sessionId: string) => {
      e.stopPropagation();
      const deletingActiveSession =
        activeSessionId === sessionId
        || persistedSessionId === sessionId
        || (
          explicitPanelView?.mode === 'session'
          && explicitPanelView.sessionId === sessionId
        );
      const deletingLastScopedSession =
        historySessions.length === 1 && historySessions[0]?.id === sessionId;
      const deletedSessionAgentId =
        historySessions.find((session) => session.id === sessionId)?.agentId
        ?? currentAgentId;

      if (abortControllersRef.current.has(sessionId) || streamingSessionIds.has(sessionId)) {
        await stopStreamingForSession(sessionId);
      }

      deleteSession(sessionId, scopeKey);

      if (deletingActiveSession || deletingLastScopedSession) {
        setShowHistory(false);
        ensureScopeDraft(deletedSessionAgentId);
      }
    },
    [
      activeSessionId,
      abortControllersRef,
      currentAgentId,
      deleteSession,
      ensureScopeDraft,
      explicitPanelView,
      historySessions,
      persistedSessionId,
      scopeKey,
      stopStreamingForSession,
      streamingSessionIds,
    ],
  );

  const handleAgentChange = useCallback((agentId: string) => {
    showScopeDraftView();
    ensureScopeDraft(agentId);
    updateScopeDraft(agentId, (draft) => ({
      ...selectDraftForAgentSwitch(
        draft,
        agentId,
        Boolean(activeSessionRef.current?.messages.length),
      ),
    }));
    setShowHistory(false);
  }, [ensureScopeDraft, showScopeDraftView, updateScopeDraft]);

  // Hidden retained panels keep the composer mounted (parent is `hidden` +
  // inert) so reopen does not remount ChatInput. Skip the message list.
  return (
    <React.Profiler {...getAIPanelProfilerProps('AIChatSidePanel.Active')}>
      <div
        ref={panelRootRef}
        className="relative h-full min-h-0"
        style={{ zoom: aiPanelFontScale !== 1 ? aiPanelFontScale : undefined }}
        data-ai-panel-zoom={aiPanelFontScale !== 1 ? String(aiPanelFontScale) : undefined}
        data-ai-panel-line={aiPanelLineDensity === 'compact' ? 'compact' : undefined}
        data-section={isVisible ? undefined : 'ai-chat-panel-retained'}
        aria-hidden={isVisible ? undefined : true}
        inert={isVisible ? undefined : true}
      >
      {smartConfirm && (
        <ModeConfirmCard
          t={t}
          text={smartConfirm.text}
          proposedMode={smartConfirm.mode}
          specifiedAgentId={smartConfirm.agentId}
          phases={smartConfirm.phases}
          source="smart"
          agentOptions={[
            { id: 'catty', name: t('ai.defaultAgent.catty'), builtin: true },
            ...externalAgents
              .filter((agent) => canJoinSquad(agent.id, externalAgents, detectedIds))
              .map((agent) => ({ id: agent.id, name: agent.name || agent.id, builtin: false })),
          ]}
          collabConfig={readHostCollabConfig()}
          onConfirm={runSmartConfirm}
          onCancel={() => setSmartConfirm(null)}
        />
      )}
      <AIChatPanelContent
        parked={!isVisible}
        sending={isSending || isResettingSupervisorChat}
        t={t}
        lineDensity={aiPanelLineDensity}
        onToggleLineDensity={handleToggleAIPanelLineDensity}
        chatFontSize={aiChatFontSize}
        chatFontSizes={AI_CHAT_FONT_SIZES}
        onChatFontSizeChange={handleAiChatFontSizeChange}
        textLineHeight={aiTextLineHeight}
        textLineHeights={AI_TEXT_LINE_HEIGHTS}
        onTextLineHeightChange={handleAiTextLineHeightChange}
        currentAgentId={currentAgentId}
        externalAgents={externalAgents}
        discoveredAgents={discoveredAgents}
        isDiscovering={isDiscovering}
        handleAgentChange={handleAgentChange}
        handleEnableDiscoveredAgent={handleEnableDiscoveredAgent}
        rediscover={rediscover}
        handleOpenSettings={handleOpenSettings}
        activeSession={activeSession}
        handleExport={handleExport}
        showHistory={showHistory}
        setShowHistory={setShowHistory}
        handleNewChat={handleNewChat}
        historySessions={historySessions}
        activeSessionId={activeSessionId}
        handleSelectSession={handleSelectSession}
        handleDeleteSession={handleDeleteSession}
        messages={messages}
        isStreaming={isStreaming}
        activeCompaction={
          activeCompaction?.sessionId === activeSessionId ? activeCompaction : null
        }
        contextUsage={contextUsage}
        canCompact={canCompact}
        inputValue={inputValue}
        setInputValue={setInputValue}
        onQuoteText={addQuotedSnippet}
        quotedSnippets={quotedSnippets}
        onRemoveQuotedSnippet={removeQuotedSnippet}
        handleSend={handleSend}
        handleCompact={handleCompact}
        handleSteer={handleSteer}
        handleStop={handleStop}
        canSteer={canSteerCurrentTurn}
        isSteering={isSteering}
        steerWarning={steerWarning}
        lockTurnConfiguration={Boolean(isSending || (isStreaming && isCodexAppServer))}
        canSendCurrentAgent={canSendCurrentAgent}
        providerDisplayName={providerDisplayName}
        modelDisplayName={modelDisplayName}
        modelCatalogWarning={runtimeModelWarnings[currentAgentId]
          && runtimeModelWarnings[currentAgentId].cacheKey === buildExternalAgentRuntimeModelTarget(currentAgentConfig)?.cacheKey
          ? runtimeModelWarnings[currentAgentId].message
          : undefined}
        agentModelPresets={agentModelPresets}
        selectedAgentModel={selectedAgentModel}
        handleAgentModelSelect={handleAgentModelSelect}
        cattyConfiguredProviders={cattyConfiguredProviders}
        effectiveActiveProvider={effectiveActiveProvider}
        effectiveActiveModelId={effectiveActiveModelId}
        handleAgentProviderModelSelect={handleAgentProviderModelSelect}
        selectedCattyThinking={selectedCattyThinking}
        handleCattyThinkingSelect={handleCattyThinkingSelect}
        files={files}
        addFiles={addFiles}
        removeFile={removeFile}
        onMentionNote={canMentionNotes ? mentionNote : undefined}
        workspaceFilesForMention={workspaceFilesForMention}
        onMentionWorkspaceFile={handleMentionWorkspaceFile}
        workspacePicker={ideWorkspacePicker}
        favoriteModelPool={supervisorModelPool}
        favoriteModelNames={favoriteModelNames}
        mentionAgents={mentionAgentOptions}
        terminalSessions={terminalSessions}
        selectedUserSkills={selectedUserSkills}
        userSkillOptions={userSkillOptions}
        quickMessages={quickMessages}
        addSelectedUserSkill={addSelectedUserSkill}
        removeSelectedUserSkill={removeSelectedUserSkill}
        globalPermissionMode={globalPermissionMode}
        setGlobalPermissionMode={setGlobalPermissionMode}
        notes={notes}
        hosts={hosts}
        onOpenVaultNote={onOpenVaultNote}
        onOpenVaultHost={onOpenVaultHost}
        onOpenVaultSection={onOpenVaultSection}
        branch={branchChat ?? undefined}
        onBranchFromMessage={handleBranchFromMessage}
        onRewindMessage={handleRewindMessage}
        assistantMode={assistantMode}
        workbenchSquadBar={workbenchSquadBar}
        onAssistantModeChange={handleAssistantModeChange}
        // 编辑器模式不需要 header 的 🌐 浏览网页入口（用户 2026-12-06）；网页入口保留在工作台欢迎页。
        supervisorPane={(
          <SupervisorSidePanel
            key={supervisorChatRevision}
            t={t}
            session={activeSession}
            supervisorModel={supervisorModel}
            onSupervisorModelChange={handleSupervisorModelChange}
            modelPool={supervisorModelPool}
            taskModel={supervisorTaskModel}
            onTaskModelChange={handleSupervisorTaskModelChange}
            taskModelFallback={modelDisplayName}
            taskAgentId={currentAgentId}
            onEnsureSession={ensureSupervisorSession}
            externalAgents={externalAgents}
            pickerScope={currentAgentId}
            hosts={hosts}
            notes={notes}
            favoriteModelNames={favoriteModelNames}
          />
        )}
        supervisorHistoryPane={(
          <SupervisorRunHistoryDrawer onClose={() => setShowHistory(false)} />
        )}
        collabPane={(
          <CollabSidePanel
            t={t}
            externalAgents={externalAgents}
            permissionMode={globalPermissionMode}
            terminalSessions={terminalSessions}
          />
        )}
      />
      </div>
    </React.Profiler>
  );
};


const AI_CHAT_SIDE_PANEL_AI_STATE_KEYS = [
  'sessions',
  'activeSessionIdMap',
  'draftsByScope',
  'panelViewByScope',
  'setActiveSessionId',
  'ensureDraftForScope',
  'updateDraft',
  'showDraftView',
  'showSessionView',
  'clearDraftForScope',
  'addDraftFiles',
  'removeDraftFile',
  'createSession',
  'createBranchSession',
  'deleteSession',
  'updateSessionTitle',
  'updateSessionExternalSessionId',
  'addMessageToSession',
  'updateLastMessage',
  'updateMessageById',
  'persistContextCompaction',
  'providers',
  'activeProviderId',
  'activeModelId',
  'defaultAgentId',
  'toolIntegrationMode',
  'externalAgents',
  'setExternalAgents',
  'agentModelMap',
  'setAgentModel',
  'agentProviderMap',
  'setAgentProvider',
  'agentThinkingMap',
  'setAgentThinking',
  'updateProvider',
  'globalPermissionMode',
  'setGlobalPermissionMode',
  'commandBlocklist',
  'commandTimeout',
  'responseIdleTimeout',
  'maxIterations',
  'webSearchConfig',
  'quickMessages',
  'workspaceFolder',
] as const satisfies readonly (keyof AIChatSidePanelProps)[];

export function aiChatSidePanelPropsAreEqual(
  prev: AIChatSidePanelProps,
  next: AIChatSidePanelProps,
): boolean {
  const prevKeep = shouldKeepAIChatSidePanelMounted(prev);
  const nextKeep = shouldKeepAIChatSidePanelMounted(next);
  if (!prevKeep && !nextKeep) {
    return true;
  }
  if (prevKeep !== nextKeep) {
    return false;
  }

  if (prev.scopeType !== next.scopeType) return false;
  if (prev.scopeTargetId !== next.scopeTargetId) return false;
  if (prev.scopeLabel !== next.scopeLabel) return false;
  if ((prev.focusedSessionId ?? '') !== (next.focusedSessionId ?? '')) return false;
  if ((prev.isVisible ?? true) !== (next.isVisible ?? true)) return false;
  if (prev.scopeHostIds !== next.scopeHostIds) return false;
  if (prev.terminalSessions !== next.terminalSessions) return false;
  if (prev.resolveExecutorContext !== next.resolveExecutorContext) return false;
  if (prev.notes !== next.notes) return false;
  if (prev.hosts !== next.hosts) return false;
  if (prev.snippets !== next.snippets) return false;
  if (prev.onOpenVaultNote !== next.onOpenVaultNote) return false;
  if (prev.onOpenVaultHost !== next.onOpenVaultHost) return false;
  if (prev.onOpenVaultSnippet !== next.onOpenVaultSnippet) return false;
  if (prev.onOpenVaultSection !== next.onOpenVaultSection) return false;
  if ((prev.externalSendRequest?.nonce ?? 0) !== (next.externalSendRequest?.nonce ?? 0)) return false;
  if (prev.assistantModeOverride !== next.assistantModeOverride) return false;
  if (prev.workbenchSquadBar !== next.workbenchSquadBar) return false;
  if (prev.onAssistantModeChangeOverride !== next.onAssistantModeChangeOverride) return false;

  const scopeKey = `${prev.scopeType}:${prev.scopeTargetId ?? ''}`;
  if (
    prev.sessions === next.sessions
    && draftsByScopeEqualIgnoringComposerText(prev.draftsByScope, next.draftsByScope, scopeKey)
  ) {
    let restEqual = true;
    for (const key of AI_CHAT_SIDE_PANEL_AI_STATE_KEYS) {
      if (key === 'sessions' || key === 'draftsByScope') continue;
      if (prev[key] !== next[key]) {
        restEqual = false;
        break;
      }
    }
    if (restEqual) return true;
  }

  // Sibling stream thrash: full sessions array identity always changes. Only
  // exact-scope session object refs matter for this panel's active chat —
  // plus the currently selected session, which may be a host-matched history
  // resume whose stored scope.targetId is an older terminal.
  // Fuzzy history still receives the full list; drawer open forces re-render
  // via isVisible / other prop paths when the user actually needs it.
  // Keep visibleSessionIds in sync with the live panel so inheritance that
  // skips non-history chats does not leave memo pinned to a different id.
  const resolveSelectedSessionId = (
    props: AIChatSidePanelProps,
  ): string | null => {
    const scopeKey = `${props.scopeType}:${props.scopeTargetId ?? ''}`;
    const memberTerminalIds = (props.terminalSessions ?? [])
      .map((session) => session.sessionId)
      .filter((sessionId): sessionId is string => Boolean(sessionId));
    const workspaceMemberTerminalIds = props.scopeType === 'workspace'
      ? new Set(memberTerminalIds)
      : undefined;
    const activeTerminalSessionIds = new Set<string>();
    for (const [sessionScopeKey, sessionId] of Object.entries(props.activeSessionIdMap) as Array<[string, string | null]>) {
      if (!sessionScopeKey.startsWith('terminal:') || !sessionId) continue;
      if (sessionScopeKey === scopeKey) continue;
      activeTerminalSessionIds.add(sessionId);
    }
    const visibleSessionIds = new Set(
      getScopedHistorySessions(
        props.sessions,
        props.scopeType,
        props.scopeTargetId,
        props.scopeHostIds,
        activeTerminalSessionIds,
        workspaceMemberTerminalIds,
        props.activeSessionIdMap,
      ).map((session) => session.id),
    );
    return resolveInheritedAIActiveSessionId({
      scopeType: props.scopeType,
      scopeTargetId: props.scopeTargetId,
      activeSessionIdMap: props.activeSessionIdMap,
      memberTerminalIds,
      preferredTerminalId: props.focusedSessionId,
      visibleSessionIds,
    });
  };
  const selectedSessionId = resolveSelectedSessionId(prev)
    ?? resolveSelectedSessionId(next);
  if (!exactScopeAISessionsEqual(
    prev.sessions,
    next.sessions,
    prev.scopeType,
    prev.scopeTargetId,
    selectedSessionId,
  )) {
    return false;
  }
  // History drawer / recent list need create/delete/title/updatedAt chrome.
  // Only when the panel is (or becomes) visible so hidden retained panels do
  // not re-render on every sibling stream that bumps updatedAt.
  const prevVisible = prev.isVisible ?? true;
  const nextVisible = next.isVisible ?? true;
  if ((prevVisible || nextVisible) && !aiSessionIdSetEqual(prev.sessions, next.sessions)) {
    return false;
  }

  for (const key of AI_CHAT_SIDE_PANEL_AI_STATE_KEYS) {
    if (key === 'sessions') continue;
    if (key === 'draftsByScope') {
      if (!draftsByScopeEqualIgnoringComposerText(prev.draftsByScope, next.draftsByScope, scopeKey)) {
        return false;
      }
      continue;
    }
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

const AIChatSidePanel = React.memo(function AIChatSidePanel(props: AIChatSidePanelProps) {
  const shouldKeepMounted = shouldKeepAIChatSidePanelMounted(props);
  const shouldDelayActivation = shouldKeepMounted && shouldDelayAIChatSidePanelActivation(props);
  const activationKey = `${props.scopeType}:${props.scopeTargetId ?? ''}`;
  const [activationReady, setActivationReady] = useState(!shouldDelayActivation);

  useEffect(() => {
    if (!shouldDelayActivation) {
      setActivationReady(true);
      return undefined;
    }

    setActivationReady(false);
    return schedulePanelActivation(() => setActivationReady(true));
  }, [activationKey, shouldDelayActivation]);

  if (!shouldKeepMounted) return null;
  if (shouldDelayActivation && !activationReady) {
    return <AIChatSidePanelPreparing />;
  }
  // Keep hidden panels alive only when they contain real work (messages, draft
  // content, or an active stream). Empty hidden panels can drop their heavy
  // input/agent-picker subtree and remount cheaply when shown again.
  return <AIChatSidePanelActive {...props} />;
}, aiChatSidePanelPropsAreEqual);
AIChatSidePanel.displayName = 'AIChatSidePanel';

export default AIChatSidePanel;
export { AIChatSidePanel };
export type { AIChatSidePanelProps };
