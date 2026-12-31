import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { localStorageAdapter, LOCAL_STORAGE_ADAPTER_CHANGED_EVENT } from '../../infrastructure/persistence/localStorageAdapter';
import {
  STORAGE_KEY_AI_PROVIDERS,
  STORAGE_KEY_AI_ACTIVE_PROVIDER,
  STORAGE_KEY_AI_ACTIVE_MODEL,
  STORAGE_KEY_AI_PERMISSION_MODE,
  STORAGE_KEY_AI_TOOL_INTEGRATION_MODE,
  STORAGE_KEY_AI_HOST_PERMISSIONS,
  STORAGE_KEY_AI_EXTERNAL_AGENTS,
  STORAGE_KEY_AI_DEFAULT_AGENT,
  STORAGE_KEY_AI_COMMAND_BLOCKLIST,
  STORAGE_KEY_AI_COMMAND_TIMEOUT,
  STORAGE_KEY_AI_RESPONSE_IDLE_TIMEOUT,
  STORAGE_KEY_AI_MAX_ITERATIONS,
  STORAGE_KEY_AI_SESSIONS,
  STORAGE_KEY_AI_ACTIVE_SESSION_MAP,
  STORAGE_KEY_AI_AGENT_MODEL_MAP,
  STORAGE_KEY_AI_AGENT_PROVIDER_MAP,
  STORAGE_KEY_AI_AGENT_THINKING_MAP,
  STORAGE_KEY_AI_WEB_SEARCH,
  STORAGE_KEY_AI_QUICK_MESSAGES,
} from '../../infrastructure/config/storageKeys';
import { mirrorAgentModelToHostCollab } from '../../infrastructure/ai/globalAgentModels';
import { mergeAgentCatalog, stripCatalogOnly } from '../../infrastructure/ai/agentCatalog';
import type { AIQuickMessage } from '../../infrastructure/ai/quickMessages';
import { sanitizeQuickMessages } from '../../infrastructure/ai/quickMessages';
import type {
  AIDraft,
  AISessionContextCompaction,
  AISession,
  AIPermissionMode,
  AIToolIntegrationMode,
  ProviderConfig,
  HostAIPermission,
  ExternalAgentConfig,
  ChatMessage,
  AISessionScope,
  WebSearchConfig,
} from '../../infrastructure/ai/types';
import {
  DEFAULT_COMMAND_TIMEOUT_SECONDS,
  DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS,
  normalizeCommandTimeoutSeconds,
  normalizeResponseIdleTimeoutSeconds,
} from '../../infrastructure/ai/types';
import {
  activateDraftView,
  clearScopeDraftState,
  draftsByScopeEqualIgnoringAllComposerText,
  ensureDraftForScopeState,
  pruneStaleSessionPanelViews,
  setDraftView,
  setSessionView,
  updateDraftForScope,
} from './aiDraftState';
import { convertFilesToUploads } from './useFileUpload';
import { removeProviderReferences } from './aiProviderCleanup';
import { publishAISessionsSnapshot } from './aiSessionsStore';
import {
  AI_STATE_CHANGED_DRAFTS_BY_SCOPE,
  AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE,
  bumpDraftMutationVersion,
  bumpDraftUploadGeneration,
  cleanupDeletedAIChatSessions,
  cleanupOrphanedAISessions,
  getAIBridge,
  getDraftUploadGeneration,
  latestAIActiveSessionMapSnapshot,
  latestAIDraftsByScopeSnapshot,
  latestAIPanelViewByScopeSnapshot,
  latestAISessionsSnapshot,
  writeSessionsForStorage,
  setLatestAIActiveSessionMapSnapshot,
  setLatestAIDraftsByScopeSnapshot,
  setLatestAIPanelViewByScopeSnapshot,
  setLatestAISessionsSnapshot,
  type DraftsByScope,
  type PanelViewByScope,
} from './aiStateSnapshots';
import { AI_STATE_CHANGED_EVENT, emitAIStateChanged } from './aiStateEvents';
import { readChatSyncEnabled } from './aiChatSyncSettings';
import {
  persistCommandBlocklistSetting,
  readCommandBlocklistSetting,
} from './commandBlocklistSettings';
import {
  handoffDissolvedWorkspaceAIScope,
  retargetWorkspaceActiveChatAfterMemberLoss,
  seedWorkspaceAIActiveSessionFromMembers,
} from '../../domain/workspaceAiScopeHandoff';

/**
 * Merge two views of the shared AI session list so that publishing one of them
 * into the global aiSessionsStore can never drop a freshly added message.
 *
 * Two useAIState() instances live side by side (editor sidebar + workbench tab)
 * and both publish into the same store. Their local `sessions` arrays drift for
 * a tick or two — a message written by one instance is invisible to the other
 * until the broadcast lands — and a queued setState updater may also replay with
 * an older prev, rewinding the module-level truth snapshot.
 *
 * Rules (deliberately asymmetric so deletions still win):
 *   - `local` is the base: its order and membership decide the result, so a
 *     session deleted here stays deleted.
 *   - For an id present in both, take the variant with more messages (the one
 *     that already contains the message being sent).
 *   - Sessions found only in `truth` are re-added at their truth position —
 *     typically a session created moments ago by the other instance that `local`
 *     has not rendered yet.
 */
function mergeSessionsByFreshness(
  local: AISession[],
  truth: AISession[] | null,
): AISession[] {
  if (!truth || truth.length === 0) return local;
  if (local === truth) return local;

  const truthById = new Map<string, AISession>();
  for (const session of truth) truthById.set(session.id, session);

  const localIds = new Set(local.map((session) => session.id));
  // Only sessions this instance has never seen may be pulled in from truth.
  // Anything this instance dropped on purpose (delete) must stay dropped.
  const resurrectable = new Set(
    truth
      .filter((session) => !localIds.has(session.id))
      .map((session) => session.id),
  );

  let changed = false;
  const merged = local.map((session) => {
    const other = truthById.get(session.id);
    if (other && other.messages.length > session.messages.length) {
      changed = true;
      return other;
    }
    return session;
  });

  for (const session of truth) {
    if (!resurrectable.has(session.id)) continue;
    changed = true;
    merged.push(session);
  }

  return changed ? merged : local;
}

function providerPatchIsNoop(
  current: ProviderConfig,
  updates: Partial<ProviderConfig>,
): boolean {
  for (const key of Object.keys(updates) as Array<keyof ProviderConfig>) {
    const nextValue = updates[key];
    const prevValue = current[key];
    if (nextValue === prevValue) continue;
    if (key === 'modelContextWindows') {
      const prevWindows = (prevValue ?? {}) as Record<string, number>;
      const nextWindows = (nextValue ?? {}) as Record<string, number>;
      const nextKeys = Object.keys(nextWindows);
      if (nextKeys.length !== Object.keys(prevWindows).length) return false;
      if (nextKeys.some((modelId) => prevWindows[modelId] !== nextWindows[modelId])) return false;
      continue;
    }
    return false;
  }
  return true;
}

export function useAIState() {
  // ── Provider Config ──
  const [providers, setProvidersRaw] = useState<ProviderConfig[]>(() =>
    localStorageAdapter.read<ProviderConfig[]>(STORAGE_KEY_AI_PROVIDERS) ?? []
  );
  const [activeProviderId, setActiveProviderIdRaw] = useState<string>(() =>
    localStorageAdapter.readString(STORAGE_KEY_AI_ACTIVE_PROVIDER) ?? ''
  );
  const [activeModelId, setActiveModelIdRaw] = useState<string>(() =>
    localStorageAdapter.readString(STORAGE_KEY_AI_ACTIVE_MODEL) ?? ''
  );

  // Keep main-process provider configs (API-key injection + host fetch allowlist)
  // synced regardless of whether the legacy AI sidebar is visible. Previously
  // aiSyncProviders only ran inside AIChatSidePanel when isVisible=true, so
  // workbench chat turns had empty allowlists and failed with
  // "URL host is not in the allowed list" (status 0).
  useEffect(() => {
    const bridge = (window as unknown as {
      netcatty?: { aiSyncProviders?: (list: ProviderConfig[]) => Promise<unknown> };
    }).netcatty;
    if (typeof bridge?.aiSyncProviders === 'function' && providers.length > 0) {
      void bridge.aiSyncProviders(providers).catch(() => {});
    }
  }, [providers]);

  // ── Permission Model ──
  const [globalPermissionMode, setGlobalPermissionModeRaw] = useState<AIPermissionMode>(() => {
    const stored = localStorageAdapter.readString(STORAGE_KEY_AI_PERMISSION_MODE);
    if (stored === 'observer' || stored === 'confirm' || stored === 'auto') return stored;
    return 'confirm';
  });
  const [toolIntegrationMode, setToolIntegrationModeRaw] = useState<AIToolIntegrationMode>(() => {
    const stored = localStorageAdapter.readString(STORAGE_KEY_AI_TOOL_INTEGRATION_MODE);
    return stored === 'skills' ? 'skills' : 'mcp';
  });
  const [hostPermissions, setHostPermissionsRaw] = useState<HostAIPermission[]>(() =>
    localStorageAdapter.read<HostAIPermission[]>(STORAGE_KEY_AI_HOST_PERMISSIONS) ?? []
  );

  // ── External Agents ──
  // Persisted list stays small (only configured / probed CLIs); the derived
  // list adds the full known-agent catalog so every work mode shows all agents
  // by default. Virtual entries are stripped before any write (see below).
  const [storedExternalAgents, setExternalAgentsRaw] = useState<ExternalAgentConfig[]>(() =>
    localStorageAdapter.read<ExternalAgentConfig[]>(STORAGE_KEY_AI_EXTERNAL_AGENTS) ?? []
  );
  const externalAgents = useMemo(
    () => mergeAgentCatalog(storedExternalAgents),
    [storedExternalAgents],
  );
  const [defaultAgentId, setDefaultAgentIdRaw] = useState<string>(() =>
    localStorageAdapter.readString(STORAGE_KEY_AI_DEFAULT_AGENT) ?? 'catty'
  );

  // ── Safety Settings ──
  const [commandBlocklist, setCommandBlocklistRaw] = useState<string[]>(readCommandBlocklistSetting);
  const [commandTimeout, setCommandTimeoutRaw] = useState<number>(() =>
    normalizeCommandTimeoutSeconds(
      localStorageAdapter.readNumber(STORAGE_KEY_AI_COMMAND_TIMEOUT) ?? DEFAULT_COMMAND_TIMEOUT_SECONDS,
    )
  );
  const [responseIdleTimeout, setResponseIdleTimeoutRaw] = useState<number>(() =>
    normalizeResponseIdleTimeoutSeconds(
      localStorageAdapter.readNumber(STORAGE_KEY_AI_RESPONSE_IDLE_TIMEOUT)
        ?? DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS,
    )
  );
  const [maxIterations, setMaxIterationsRaw] = useState<number>(() =>
    localStorageAdapter.readNumber(STORAGE_KEY_AI_MAX_ITERATIONS) ?? 20
  );

  // ── Sessions ──
  const [sessions, setSessionsRaw] = useState<AISession[]>(() =>
    latestAISessionsSnapshot
      ?? localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS)
      ?? []
  );
  // Ref that always holds the latest sessions for use inside debounced callbacks
  const sessionsRef = useRef(sessions);
  // Mirror committed state into the ref, but never *rewind* it.
  //
  // Every mutator (`createSession`, `addMessageToSession`, …) writes the ref
  // synchronously and then calls `setSessionsRaw`. This effect runs after the
  // commit, and with React's automatic batching it can still see the previous
  // `sessions` value when several updates land in the same tick — copying that
  // stale array back into the ref dropped the freshly created session, so the
  // following `addMessageToSession` mapped over a list without the new id and
  // silently discarded the user message (DOM showed it, storage never got it).
  //
  // Accept the committed value only when it is at least as complete as the ref:
  // more sessions, or the same sessions with more messages. Deletions still win
  // because they reduce membership *and* are applied through explicit mutators
  // that set the ref themselves.
  useEffect(() => {
    const current = sessionsRef.current;
    if (current === sessions) return;
    const messageCount = (list: AISession[]) =>
      list.reduce((total, session) => total + (session.messages?.length ?? 0), 0);
    const committedWins =
      sessions.length > current.length
      || (sessions.length === current.length && messageCount(sessions) >= messageCount(current));
    if (committedWins) sessionsRef.current = sessions;
  }, [sessions]);

  // Per-scope active session: keyed by `${scopeType}:${scopeTargetId}`
  const [activeSessionIdMap, setActiveSessionIdMapRaw] = useState<Record<string, string | null>>(() =>
    latestAIActiveSessionMapSnapshot
      ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
      ?? {}
  );
  // Latest map for imperative writers. Two useAIState() instances share the
  // stored map, so a writer must start from the freshest value (snapshot or
  // storage) — never from this instance's possibly stale render state, or it
  // silently drops keys the other instance just wrote.
  const activeSessionIdMapRef = useRef(activeSessionIdMap);
  activeSessionIdMapRef.current = activeSessionIdMap;
  // Per-scope draft/view state is intentionally memory-only so a relaunch
  // does not restore stale composer input or panel intent against new history.
  const [draftsByScope, setDraftsByScopeRaw] = useState<DraftsByScope>(() =>
    latestAIDraftsByScopeSnapshot ?? {}
  );
  // Stable readers for imperative writers (see setPanelViewByScope /
  // clearDraftForScope): they must see the freshest maps without taking a
  // dependency that would re-create their callbacks on every view change.
  const draftsByScopeRef = useRef(draftsByScope);
  draftsByScopeRef.current = draftsByScope;
  const [panelViewByScope, setPanelViewByScopeRaw] = useState<PanelViewByScope>(() =>
    latestAIPanelViewByScopeSnapshot ?? {}
  );
  const panelViewByScopeRef = useRef(panelViewByScope);
  panelViewByScopeRef.current = panelViewByScope;
  // Per-agent model selection: remembers last selected model per agent
  const [agentModelMap, setAgentModelMapRaw] = useState<Record<string, string>>(() =>
    localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_MODEL_MAP) ?? {}
  );
  const agentModelMapRef = useRef(agentModelMap);
  useEffect(() => {
    agentModelMapRef.current = agentModelMap;
  }, [agentModelMap]);
  // Per-agent provider override: remembers which provider config each agent
  // should bind to. Falls back to the global `activeProviderId` when an agent
  // has no entry. Used so that e.g. Catty Agent can stay on DeepSeek while
  // a Claude/Codex run continues on its existing provider.
  const [agentProviderMap, setAgentProviderMapRaw] = useState<Record<string, string>>(() =>
    localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_PROVIDER_MAP) ?? {}
  );
  // Mirror for non-functional reads inside removeProvider — needed to know
  // which agents were bound to the deleted provider so we can also drop
  // their saved model ids (those ids belonged to the now-missing provider).
  const agentProviderMapRef = useRef(agentProviderMap);
  useEffect(() => {
    agentProviderMapRef.current = agentProviderMap;
  }, [agentProviderMap]);
  const [agentThinkingMap, setAgentThinkingMapRaw] = useState<Record<string, string>>(() =>
    localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_THINKING_MAP) ?? {}
  );

  // ── Web Search Config ──
  const [webSearchConfig, setWebSearchConfigRaw] = useState<WebSearchConfig | null>(() =>
    localStorageAdapter.read<WebSearchConfig>(STORAGE_KEY_AI_WEB_SEARCH) ?? null
  );

  // ── Quick Messages (slash prompts) ──
  const [quickMessages, setQuickMessagesRaw] = useState<AIQuickMessage[]>(() =>
    sanitizeQuickMessages(localStorageAdapter.read<unknown>(STORAGE_KEY_AI_QUICK_MESSAGES)),
  );
  // Mirror so setQuickMessages can compute the next value without doing side
  // effects inside a setState updater.
  const quickMessagesRef = useRef(quickMessages);
  useEffect(() => {
    quickMessagesRef.current = quickMessages;
  }, [quickMessages]);

  useEffect(() => {
    // Do NOT mirror local sessions back into the module-level truth snapshot
    // here. Two useAIState() instances (editor sidebar + workbench tab) share
    // that snapshot; a stale instance re-rendering for an unrelated reason
    // would overwrite the fresh sessions another instance just committed,
    // then publish the stale value into aiSessionsStore. Every real mutation
    // writes the truth snapshot explicitly (createSession/addMessage/... and
    // the cross-instance sync handlers), so this effect only needs to seed the
    // snapshot once on first mount.
    if (latestAISessionsSnapshot === null) setLatestAISessionsSnapshot(sessions);
  }, [sessions]);

  useEffect(() => {
    setLatestAIActiveSessionMapSnapshot(activeSessionIdMap);
  }, [activeSessionIdMap]);

  useEffect(() => {
    setLatestAIDraftsByScopeSnapshot(draftsByScope);
  }, [draftsByScope]);

  useEffect(() => {
    setLatestAIPanelViewByScopeSnapshot(panelViewByScope);
  }, [panelViewByScope]);

  useEffect(() => {
    const validSessionIds = new Set<string>(sessions.map((session) => session.id));
    let changed = false;
    const nextActiveSessionIdMap: Record<string, string | null> = {};

    for (const [scopeKey, sessionId] of Object.entries(activeSessionIdMap) as Array<[string, string | null]>) {
      const nextSessionId = sessionId && validSessionIds.has(sessionId) ? sessionId : null;
      nextActiveSessionIdMap[scopeKey] = nextSessionId;
      if (nextSessionId !== sessionId) {
        changed = true;
      }
    }

    if (changed) {
      setLatestAIActiveSessionMapSnapshot(nextActiveSessionIdMap);
      localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, nextActiveSessionIdMap);
      setActiveSessionIdMapRaw(nextActiveSessionIdMap);
      emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
    }

    // Compute outside the updater: side effects (truth snapshot + broadcast)
    // must not run inside a setState updater, or React reports
    // "Cannot update a component while rendering a different component".
    const prunedPanelView = pruneStaleSessionPanelViews(panelViewByScope, validSessionIds);
    if (prunedPanelView !== panelViewByScope) {
      setLatestAIPanelViewByScopeSnapshot(prunedPanelView);
      setPanelViewByScopeRaw(prunedPanelView);
      emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
    }
  }, [sessions, activeSessionIdMap, panelViewByScope]);

  const setActiveSessionId = useCallback((scopeKey: string, id: string | null) => {
    // Compute the next map synchronously. Reading it out of the setState
    // updater raced React's batching: `nextActiveSessionIdMap` was still null
    // after the call, so this function returned before writing the map,
    // broadcasting, or updating the shared snapshot. The terminal scope's
    // active id therefore never reached storage and the workbench could not
    // follow a freshly created session.
    //
    // Read the freshest map instead of this instance's render state: the editor
    // sidebar and the workbench tab each own a useAIState() instance sharing
    // the same stored map, and merging onto a stale copy would drop the other
    // instance's keys.
    const prevActiveSessionIdMap = latestAIActiveSessionMapSnapshot
      ?? activeSessionIdMapRef.current
      ?? {};
    if (prevActiveSessionIdMap[scopeKey] === id) {
      // The in-memory map can already hold this value while storage lost it
      // (another instance's stale write, a draft reset, a reload). Re-persist
      // instead of returning, otherwise the selection is invisible to the other
      // surface and a fresh send looks like it did nothing.
      const persisted = localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP) ?? {};
      if (persisted[scopeKey] === id) return;
      const repaired = { ...persisted, [scopeKey]: id };
      localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, repaired);
      emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
      return;
    }

    const nextActiveSessionIdMap = { ...prevActiveSessionIdMap, [scopeKey]: id };
    activeSessionIdMapRef.current = nextActiveSessionIdMap;
    setActiveSessionIdMapRaw(nextActiveSessionIdMap);

    // `id === null` is the user opening the empty composer (新建对话): the
    // pointer must actually clear, so bypass the "null never overwrites a live
    // session" guard that protects against stale racing instances.
    setLatestAIActiveSessionMapSnapshot(nextActiveSessionIdMap, { allowClear: id === null });
    localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, nextActiveSessionIdMap);
    emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
  }, []);

  const setPanelViewByScope = useCallback((value: PanelViewByScope | ((prev: PanelViewByScope) => PanelViewByScope)) => {
    // Compute the next map synchronously from the current state instead of
    // reading it out of the setState updater. React may defer the updater
    // (automatic batching), so the previous "capture inside the updater, then
    // publish" version almost always saw `null` here and returned early —
    // `showScopeSessionView` therefore never reached the shared snapshot and
    // the workbench kept rendering the welcome view for a session that already
    // had the message in it ("确认执行后还得再点一次发送").
    //
    // Keep the identity stable (empty deps): callers such as `showSessionView`
    // and `handleSend` must not be rebuilt on every panel-view change, or
    // `handleSend`'s post-await state guards invalidate their own send.
    const prevPanelViewByScope = latestAIPanelViewByScopeSnapshot
      ?? panelViewByScopeRef.current
      ?? {};
    const nextPanelViewByScope = typeof value === 'function'
      ? value(prevPanelViewByScope)
      : value;

    if (nextPanelViewByScope === prevPanelViewByScope) return;

    panelViewByScopeRef.current = nextPanelViewByScope;
    setPanelViewByScopeRaw(nextPanelViewByScope);
    setLatestAIPanelViewByScopeSnapshot(nextPanelViewByScope);
    emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
  }, []);

  const setAgentModel = useCallback((agentId: string, modelId: string) => {
    setAgentModelMapRaw(prev => {
      if (prev[agentId] === modelId) return prev;
      const next = { ...prev, [agentId]: modelId };
      localStorageAdapter.write(STORAGE_KEY_AI_AGENT_MODEL_MAP, next);
      return next;
    });
    // Keep the collab-mode executorModels mirror in sync so a model picked in
    // the composer / AI side panel / settings also applies to every work mode.
    mirrorAgentModelToHostCollab(agentId, modelId);
  }, []);

  const setAgentProvider = useCallback((agentId: string, providerId: string) => {
    setAgentProviderMapRaw(prev => {
      // Empty string clears the per-agent override and lets the agent fall
      // back to the global `activeProviderId`.
      if (providerId) {
        if (prev[agentId] === providerId) return prev;
        const next = { ...prev, [agentId]: providerId };
        localStorageAdapter.write(STORAGE_KEY_AI_AGENT_PROVIDER_MAP, next);
        return next;
      }
      if (!(agentId in prev)) return prev;
      const next = { ...prev };
      delete next[agentId];
      localStorageAdapter.write(STORAGE_KEY_AI_AGENT_PROVIDER_MAP, next);
      return next;
    });
  }, []);

  const setAgentThinking = useCallback((agentId: string, thinkingLevel: string) => {
    setAgentThinkingMapRaw((prev) => {
      if (thinkingLevel) {
        if (prev[agentId] === thinkingLevel) return prev;
        const next = { ...prev, [agentId]: thinkingLevel };
        localStorageAdapter.write(STORAGE_KEY_AI_AGENT_THINKING_MAP, next);
        return next;
      }
      if (!(agentId in prev)) return prev;
      const next = { ...prev };
      delete next[agentId];
      localStorageAdapter.write(STORAGE_KEY_AI_AGENT_THINKING_MAP, next);
      return next;
    });
  }, []);

  const setWebSearchConfig = useCallback((config: WebSearchConfig | null) => {
    setWebSearchConfigRaw(config);
    if (config) {
      localStorageAdapter.write(STORAGE_KEY_AI_WEB_SEARCH, config);
    } else {
      localStorageAdapter.remove(STORAGE_KEY_AI_WEB_SEARCH);
    }
  }, []);

  const setQuickMessages = useCallback((value: AIQuickMessage[] | ((prev: AIQuickMessage[]) => AIQuickMessage[])) => {
    // Resolve the next value from the mirrored ref first so the persist +
    // broadcast side effects stay outside the setState updater.
    const prevQuickMessages = quickMessagesRef.current;
    const nextRaw = typeof value === 'function' ? value(prevQuickMessages) : value;
    const next = sanitizeQuickMessages(nextRaw);
    if (next === prevQuickMessages) return;
    quickMessagesRef.current = next;
    setQuickMessagesRaw(next);
    localStorageAdapter.write(STORAGE_KEY_AI_QUICK_MESSAGES, next);
    emitAIStateChanged(STORAGE_KEY_AI_QUICK_MESSAGES);
  }, []);

  // ── Persist helpers ──
  const setProviders = useCallback((value: ProviderConfig[] | ((prev: ProviderConfig[]) => ProviderConfig[])) => {
    setProvidersRaw(prev => {
      const next = typeof value === 'function' ? value(prev) : value;
      if (next === prev) return prev;
      localStorageAdapter.write(STORAGE_KEY_AI_PROVIDERS, next);
      return next;
    });
  }, []);

  const setActiveProviderId = useCallback((id: string) => {
    setActiveProviderIdRaw(id);
    localStorageAdapter.writeString(STORAGE_KEY_AI_ACTIVE_PROVIDER, id);
  }, []);

  const setActiveModelId = useCallback((id: string) => {
    setActiveModelIdRaw(id);
    localStorageAdapter.writeString(STORAGE_KEY_AI_ACTIVE_MODEL, id);
  }, []);

  const setGlobalPermissionMode = useCallback((mode: AIPermissionMode) => {
    setGlobalPermissionModeRaw(mode);
    localStorageAdapter.writeString(STORAGE_KEY_AI_PERMISSION_MODE, mode);
    // Sync to MCP Server bridge (observer mode blocks write operations)
    const bridge = getAIBridge();
    bridge?.aiMcpSetPermissionMode?.(mode);
  }, []);

  const setHostPermissions = useCallback((value: HostAIPermission[] | ((prev: HostAIPermission[]) => HostAIPermission[])) => {
    setHostPermissionsRaw(prev => {
      const next = typeof value === 'function' ? value(prev) : value;
      localStorageAdapter.write(STORAGE_KEY_AI_HOST_PERMISSIONS, next);
      return next;
    });
  }, []);

  const setToolIntegrationMode = useCallback((mode: AIToolIntegrationMode) => {
    setToolIntegrationModeRaw(mode);
    localStorageAdapter.writeString(STORAGE_KEY_AI_TOOL_INTEGRATION_MODE, mode);
    const bridge = getAIBridge();
    bridge?.aiMcpSetToolIntegrationMode?.(mode);
  }, []);

  const setExternalAgents = useCallback((value: ExternalAgentConfig[] | ((prev: ExternalAgentConfig[]) => ExternalAgentConfig[])) => {
    setExternalAgentsRaw(prevStored => {
      // Updaters see the same full list the UI sees, but only real configs
      // are written back — catalog placeholders must never hit localStorage.
      const prev = mergeAgentCatalog(prevStored);
      const next = typeof value === 'function' ? value(prev) : value;
      const persisted = stripCatalogOnly(next);
      localStorageAdapter.write(STORAGE_KEY_AI_EXTERNAL_AGENTS, persisted);
      return persisted;
    });
  }, []);

  const setDefaultAgentId = useCallback((id: string) => {
    setDefaultAgentIdRaw(id);
    localStorageAdapter.writeString(STORAGE_KEY_AI_DEFAULT_AGENT, id);
  }, []);

  const setCommandBlocklist = useCallback((value: string[]) => {
    setCommandBlocklistRaw(value);
    persistCommandBlocklistSetting(value);
    // Sync to MCP Server bridge so SDK agents also respect the blocklist
    const bridge = getAIBridge();
    bridge?.aiMcpSetCommandBlocklist?.(value);
  }, []);

  const setCommandTimeout = useCallback((value: number) => {
    const normalizedValue = normalizeCommandTimeoutSeconds(value);
    setCommandTimeoutRaw(normalizedValue);
    localStorageAdapter.writeNumber(STORAGE_KEY_AI_COMMAND_TIMEOUT, normalizedValue);
    // Sync to MCP Server bridge
    const bridge = getAIBridge();
    bridge?.aiMcpSetCommandTimeout?.(normalizedValue);
  }, []);

  const setResponseIdleTimeout = useCallback((value: number) => {
    const normalizedValue = normalizeResponseIdleTimeoutSeconds(value);
    setResponseIdleTimeoutRaw(normalizedValue);
    localStorageAdapter.writeNumber(STORAGE_KEY_AI_RESPONSE_IDLE_TIMEOUT, normalizedValue);
  }, []);

  const setMaxIterations = useCallback((value: number) => {
    setMaxIterationsRaw(value);
    localStorageAdapter.writeNumber(STORAGE_KEY_AI_MAX_ITERATIONS, value);
    // Sync to MCP Server bridge (used by SDK agent path)
    const bridge = getAIBridge();
    bridge?.aiMcpSetMaxIterations?.(value);
  }, []);

  // ── Cross-window sync via storage events ──
  // When the settings window updates localStorage, the main window picks up changes.
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      try {
        switch (e.key) {
          case STORAGE_KEY_AI_PROVIDERS: {
            const parsed = localStorageAdapter.read<ProviderConfig[]>(STORAGE_KEY_AI_PROVIDERS);
            if (parsed != null && !Array.isArray(parsed)) {
              console.warn('[useAIState] Cross-window sync: AI_PROVIDERS is not an array, skipping');
              break;
            }
            setProvidersRaw(parsed ?? []);
            break;
          }
          case STORAGE_KEY_AI_ACTIVE_PROVIDER:
            setActiveProviderIdRaw(localStorageAdapter.readString(STORAGE_KEY_AI_ACTIVE_PROVIDER) ?? '');
            break;
          case STORAGE_KEY_AI_ACTIVE_MODEL:
            setActiveModelIdRaw(localStorageAdapter.readString(STORAGE_KEY_AI_ACTIVE_MODEL) ?? '');
            break;
          case STORAGE_KEY_AI_PERMISSION_MODE: {
            const mode = localStorageAdapter.readString(STORAGE_KEY_AI_PERMISSION_MODE);
            if (mode === 'observer' || mode === 'confirm' || mode === 'auto') {
              setGlobalPermissionModeRaw(mode);
              getAIBridge()?.aiMcpSetPermissionMode?.(mode);
            }
            break;
          }
          case STORAGE_KEY_AI_TOOL_INTEGRATION_MODE:
            {
              const mode = localStorageAdapter.readString(STORAGE_KEY_AI_TOOL_INTEGRATION_MODE) === 'skills'
                ? 'skills'
                : 'mcp';
              setToolIntegrationModeRaw(mode);
              getAIBridge()?.aiMcpSetToolIntegrationMode?.(mode);
            }
            break;
          case STORAGE_KEY_AI_EXTERNAL_AGENTS: {
            const agents = localStorageAdapter.read<ExternalAgentConfig[]>(STORAGE_KEY_AI_EXTERNAL_AGENTS);
            if (agents != null && !Array.isArray(agents)) {
              console.warn('[useAIState] Cross-window sync: AI_EXTERNAL_AGENTS is not an array, skipping');
              break;
            }
            setExternalAgentsRaw(agents ?? []);
            break;
          }
          case STORAGE_KEY_AI_DEFAULT_AGENT:
            setDefaultAgentIdRaw(localStorageAdapter.readString(STORAGE_KEY_AI_DEFAULT_AGENT) ?? 'catty');
            break;
          case STORAGE_KEY_AI_COMMAND_BLOCKLIST: {
            const blocklist = readCommandBlocklistSetting();
            setCommandBlocklistRaw(blocklist);
            getAIBridge()?.aiMcpSetCommandBlocklist?.(blocklist);
            break;
          }
          case STORAGE_KEY_AI_COMMAND_TIMEOUT: {
            const timeout = localStorageAdapter.readNumber(STORAGE_KEY_AI_COMMAND_TIMEOUT) ?? DEFAULT_COMMAND_TIMEOUT_SECONDS;
            if (!Number.isFinite(timeout)) {
              console.warn('[useAIState] Cross-window sync: AI_COMMAND_TIMEOUT is not a finite number, skipping');
              break;
            }
            const normalizedTimeout = normalizeCommandTimeoutSeconds(timeout);
            setCommandTimeoutRaw(normalizedTimeout);
            getAIBridge()?.aiMcpSetCommandTimeout?.(normalizedTimeout);
            break;
          }
          case STORAGE_KEY_AI_RESPONSE_IDLE_TIMEOUT: {
            const timeout = localStorageAdapter.readNumber(STORAGE_KEY_AI_RESPONSE_IDLE_TIMEOUT)
              ?? DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS;
            if (!Number.isFinite(timeout)) {
              console.warn('[useAIState] Cross-window sync: AI_RESPONSE_IDLE_TIMEOUT is not a finite number, skipping');
              break;
            }
            setResponseIdleTimeoutRaw(normalizeResponseIdleTimeoutSeconds(timeout));
            break;
          }
          case STORAGE_KEY_AI_MAX_ITERATIONS: {
            const iters = localStorageAdapter.readNumber(STORAGE_KEY_AI_MAX_ITERATIONS) ?? 20;
            if (!Number.isFinite(iters)) {
              console.warn('[useAIState] Cross-window sync: AI_MAX_ITERATIONS is not a finite number, skipping');
              break;
            }
            setMaxIterationsRaw(iters);
            getAIBridge()?.aiMcpSetMaxIterations?.(iters);
            break;
          }
          case STORAGE_KEY_AI_HOST_PERMISSIONS: {
            const perms = localStorageAdapter.read<HostAIPermission[]>(STORAGE_KEY_AI_HOST_PERMISSIONS);
            if (perms != null && !Array.isArray(perms)) {
              console.warn('[useAIState] Cross-window sync: AI_HOST_PERMISSIONS is not an array, skipping');
              break;
            }
            setHostPermissionsRaw(perms ?? []);
            break;
          }
          case STORAGE_KEY_AI_SESSIONS: {
            const nextSessions = localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS) ?? [];
            setLatestAISessionsSnapshot(nextSessions);
            setSessionsRaw(nextSessions);
            break;
          }
          case STORAGE_KEY_AI_AGENT_MODEL_MAP:
            setAgentModelMapRaw(localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_MODEL_MAP) ?? {});
            break;
          case STORAGE_KEY_AI_AGENT_PROVIDER_MAP:
            setAgentProviderMapRaw(localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_PROVIDER_MAP) ?? {});
            break;
          case STORAGE_KEY_AI_AGENT_THINKING_MAP:
            setAgentThinkingMapRaw(localStorageAdapter.read<Record<string, string>>(STORAGE_KEY_AI_AGENT_THINKING_MAP) ?? {});
            break;
          case STORAGE_KEY_AI_ACTIVE_SESSION_MAP: {
            const nextActiveSessionIdMap =
              localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP) ?? {};
            setLatestAIActiveSessionMapSnapshot(nextActiveSessionIdMap);
            setActiveSessionIdMapRaw(nextActiveSessionIdMap);
            break;
          }
          case STORAGE_KEY_AI_WEB_SEARCH:
            setWebSearchConfigRaw(localStorageAdapter.read<WebSearchConfig>(STORAGE_KEY_AI_WEB_SEARCH) ?? null);
            break;
          case STORAGE_KEY_AI_QUICK_MESSAGES: {
            const messages = localStorageAdapter.read<unknown>(STORAGE_KEY_AI_QUICK_MESSAGES);
            setQuickMessagesRaw(sanitizeQuickMessages(messages));
            break;
          }
        }
      } catch (err) {
        console.warn('[useAIState] Cross-window sync: failed to process storage event for key', e.key, err);
      }
    };
    window.addEventListener('storage', handleStorage);
    // The emitting side may fire AI_STATE_CHANGED_EVENT from inside a state
    // updater (several setters broadcast to keep the other useAIState()
    // instance in lockstep). Applying the resulting setState synchronously
    // there means "setState while rendering", so defer the apply to a
    // microtask: the write already happened, we just adopt it right after the
    // current render/commit finishes.
    const deferApply = (apply: () => void) => {
      if (typeof queueMicrotask === 'function') queueMicrotask(apply);
      else Promise.resolve().then(apply);
    };
    const handleLocalStateChanged = (event: Event) => {
      const key = (event as CustomEvent<{ key?: string }>).detail?.key;
      if (!key) return;
      switch (key) {
        case STORAGE_KEY_AI_SESSIONS:
          deferApply(() => setSessionsRaw(
            latestAISessionsSnapshot
              ?? localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS)
              ?? [],
          ));
          return;
        case STORAGE_KEY_AI_ACTIVE_SESSION_MAP:
          deferApply(() => setActiveSessionIdMapRaw(
            latestAIActiveSessionMapSnapshot
              ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
              ?? {},
          ));
          return;
        case AI_STATE_CHANGED_DRAFTS_BY_SCOPE:
          deferApply(() => setDraftsByScopeRaw(latestAIDraftsByScopeSnapshot ?? {}));
          return;
        case AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE:
          deferApply(() => setPanelViewByScopeRaw(latestAIPanelViewByScopeSnapshot ?? {}));
          return;
        default:
          handleStorage({ key } as StorageEvent);
      }
    };
    window.addEventListener(AI_STATE_CHANGED_EVENT, handleLocalStateChanged);
    // Cross-instance chat sync: the editor-mode sidebar panel and the AI
    // Workbench tab each run their own useAIState() instance, but both share
    // STORAGE_KEY_AI_SESSIONS. When the other instance writes sessions, the
    // localStorageAdapter fires a same-window change event — reload the
    // shared slices so both panels stay in lockstep (default on, toggleable).
    const handleAdapterChanged = (event: Event) => {
      const key = (event as CustomEvent<{ key?: string }>).detail?.key;
      // Settings → AI → Agents toggles write from the same window: native
      // `storage` events never fire there, so every mode list would stay stale.
      if (key === STORAGE_KEY_AI_EXTERNAL_AGENTS) {
        const agents = localStorageAdapter.read<ExternalAgentConfig[]>(STORAGE_KEY_AI_EXTERNAL_AGENTS);
        if (Array.isArray(agents)) setExternalAgentsRaw(agents);
        return;
      }
      if (key !== STORAGE_KEY_AI_SESSIONS && key !== STORAGE_KEY_AI_ACTIVE_SESSION_MAP) return;
      if (!readChatSyncEnabled()) return;
      if (key === STORAGE_KEY_AI_SESSIONS) {
        const nextSessions = localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS) ?? [];
        setLatestAISessionsSnapshot(nextSessions);
        setSessionsRaw(nextSessions);
      } else {
        const nextActiveSessionIdMap =
          localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP) ?? {};
        setLatestAIActiveSessionMapSnapshot(nextActiveSessionIdMap);
        setActiveSessionIdMapRaw(nextActiveSessionIdMap);
      }
    };
    window.addEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handleAdapterChanged);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(AI_STATE_CHANGED_EVENT, handleLocalStateChanged);
      window.removeEventListener(LOCAL_STORAGE_ADAPTER_CHANGED_EVENT, handleAdapterChanged);
    };
  }, []);

  // ── Sync initial safety settings to MCP Server on mount ──
  useEffect(() => {
    const bridge = getAIBridge();
    const initialBlocklist = readCommandBlocklistSetting();
    bridge?.aiMcpSetCommandBlocklist?.(initialBlocklist);
    const initialTimeout = normalizeCommandTimeoutSeconds(
      localStorageAdapter.readNumber(STORAGE_KEY_AI_COMMAND_TIMEOUT) ?? DEFAULT_COMMAND_TIMEOUT_SECONDS,
    );
    bridge?.aiMcpSetCommandTimeout?.(initialTimeout);
    const initialMaxIter = localStorageAdapter.readNumber(STORAGE_KEY_AI_MAX_ITERATIONS) ?? 20;
    bridge?.aiMcpSetMaxIterations?.(initialMaxIter);
    const storedPermMode = localStorageAdapter.readString(STORAGE_KEY_AI_PERMISSION_MODE);
    const initialPermMode: AIPermissionMode =
      storedPermMode === 'observer' || storedPermMode === 'confirm' || storedPermMode === 'auto'
        ? storedPermMode
        : 'confirm';
    bridge?.aiMcpSetPermissionMode?.(initialPermMode);
    const initialToolMode: AIToolIntegrationMode =
      localStorageAdapter.readString(STORAGE_KEY_AI_TOOL_INTEGRATION_MODE) === 'skills'
        ? 'skills'
        : 'mcp';
    bridge?.aiMcpSetToolIntegrationMode?.(initialToolMode);
  }, []);

  // ── Session CRUD ──
  const persistSessions = useCallback((next: AISession[]) => {
    writeSessionsForStorage(next);
  }, []);

  // Debounced version of persistSessions for high-frequency updates (e.g. streaming)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const debouncedPersistSessions = useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      if (!mountedRef.current) return; // Skip writes after unmount
      writeSessionsForStorage(sessionsRef.current);
      persistTimerRef.current = null;
    }, 500);
  }, []);

  // Flush pending debounced writes on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
        persistSessions(sessionsRef.current);
      }
    };
  }, [persistSessions]);

  const createSession = useCallback((scope: AISessionScope, agentId?: string): AISession => {
    const now = Date.now();
    const session: AISession = {
      id: `ai_${now}_${Math.random().toString(36).slice(2, 8)}`,
      title: 'New Chat',
      agentId: agentId || defaultAgentId,
      scope,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    // Compute outside the updater (see addMessageToSession) and keep the ref in
    // lockstep: a send issued right after createSession reads sessionsRef
    // synchronously and must already see the new (empty) session.
    const prevSessions = sessionsRef.current ?? latestAISessionsSnapshot ?? [];
    const nextSessions = [session, ...prevSessions];
    sessionsRef.current = nextSessions;
    setSessionsRaw(nextSessions);
    setLatestAISessionsSnapshot(nextSessions);
    persistSessions(nextSessions);
    const scopeKey = `${scope.type}:${scope.targetId ?? ''}`;
    setActiveSessionId(scopeKey, session.id);
    return session;
  }, [defaultAgentId, persistSessions, setActiveSessionId]);

  /**
   * Create a branch chat that inherits the source session's history up to (and
   * including) `options.uptoMessageId` — the branch point is a single assistant
   * turn, so later turns in the main chat never leak into the branch.
   * Without the option the full history is copied.
   * The branch gets a fresh id (streaming/MCP isolation keyed per session) and
   * never resumes the parent's external CLI thread; it does not steal the
   * scope's active-session selection.
   */
  const createBranchSession = useCallback((
    sourceSessionId: string,
    options?: { uptoMessageId?: string },
  ): AISession | null => {
    const source = sessionsRef.current.find(s => s.id === sourceSessionId);
    if (!source) return null;
    const now = Date.now();
    let inheritedMessages = source.messages;
    const uptoMessageId = options?.uptoMessageId;
    if (uptoMessageId) {
      const cutIndex = inheritedMessages.findIndex(message => message.id === uptoMessageId);
      if (cutIndex >= 0) inheritedMessages = inheritedMessages.slice(0, cutIndex + 1);
    }
    const isFullHistory = inheritedMessages.length === source.messages.length;
    const session: AISession = {
      id: `ai_${now}_${Math.random().toString(36).slice(2, 8)}`,
      title: source.title,
      agentId: source.agentId,
      scope: { ...source.scope },
      messages: inheritedMessages.map((message) => ({ ...message })),
      // A compaction summary describes turns that may lie *after* the branch
      // point, so it is only safe to inherit when the whole history is copied.
      ...(isFullHistory && source.contextCompaction ? { contextCompaction: { ...source.contextCompaction } } : {}),
      kind: 'branch',
      parentSessionId: source.id,
      createdAt: now,
      updatedAt: now,
    };
    setSessionsRaw(prev => {
      const next = [session, ...prev];
      setLatestAISessionsSnapshot(next);
      persistSessions(next);
      return next;
    });
    return session;
  }, [persistSessions]);

  const deleteSession = useCallback((sessionId: string, scopeKey?: string) => {
    cleanupDeletedAIChatSessions([sessionId]);
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    setSessionsRaw(prev => {
      const next = prev.filter(s => s.id !== sessionId);
      setLatestAISessionsSnapshot(next);
      persistSessions(next);
      return next;
    });
    if (scopeKey) {
      setActiveSessionIdMapRaw(prev => {
        if (prev[scopeKey] === sessionId) {
          const next = { ...prev, [scopeKey]: null };
          setLatestAIActiveSessionMapSnapshot(next);
          localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, next);
          emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
          return next;
        }
        return prev;
      });
      setPanelViewByScopeRaw((prev) => {
        const currentPanelView = prev[scopeKey];
        if (currentPanelView?.mode !== 'session' || currentPanelView.sessionId !== sessionId) {
          return prev;
        }
        const next = setDraftView(prev, scopeKey);
        if (next === prev) {
          return prev;
        }
        setLatestAIPanelViewByScopeSnapshot(next);
        emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
        return next;
      });
    }
  }, [persistSessions]);

  const deleteSessionsByTarget = useCallback((scopeType: 'terminal' | 'workspace', targetId: string) => {
    const removedSessionIds = sessionsRef.current
      .filter(s => s.scope.type === scopeType && s.scope.targetId === targetId)
      .map(s => s.id);
    cleanupDeletedAIChatSessions(removedSessionIds);
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    setSessionsRaw(prev => {
      const next = prev.filter(s => {
        return !(s.scope.type === scopeType && s.scope.targetId === targetId);
      });
      setLatestAISessionsSnapshot(next);
      persistSessions(next);
      return next;
    });
    const scopeKey = `${scopeType}:${targetId}`;
    setActiveSessionIdMapRaw(prev => {
      if (prev[scopeKey] != null) {
        const next = { ...prev, [scopeKey]: null };
        setLatestAIActiveSessionMapSnapshot(next);
        localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, next);
        emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
        return next;
      }
      return prev;
    });
  }, [persistSessions]);

  const updateSessionTitle = useCallback((sessionId: string, title: string) => {
    setSessionsRaw(prev => {
      const next = prev.map(s => s.id === sessionId ? { ...s, title, updatedAt: Date.now() } : s);
      setLatestAISessionsSnapshot(next);
      persistSessions(next);
      return next;
    });
  }, [persistSessions]);

  const updateSessionExternalSessionId = useCallback((sessionId: string, externalSessionId: string | undefined) => {
    setSessionsRaw(prev => {
      const next = prev.map(s => (
        s.id === sessionId
          ? { ...s, externalSessionId, updatedAt: Date.now() }
          : s
      ));
      setLatestAISessionsSnapshot(next);
      debouncedPersistSessions();
      return next;
    });
  }, [debouncedPersistSessions]);

  // Maximum messages per session to prevent unbounded memory growth
  const MAX_MESSAGES_PER_SESSION = 500;

  const addMessageToSession = useCallback((sessionId: string, message: ChatMessage) => {
    // Compute the next array OUTSIDE the setState updater. Doing side effects
    // (truth snapshot write / event broadcast) inside an updater is unsafe:
    // React StrictMode invokes updaters twice and in an unpredictable order,
    // so the module-level truth snapshot could end up holding a stale value
    // that a second useAIState() instance later publishes over the fresh msg.
    const prev = sessionsRef.current ?? latestAISessionsSnapshot ?? [];
    const next = prev.map(s => {
      if (s.id !== sessionId) return s;
      let msgs = [...s.messages, message];
      // Trim oldest messages if exceeding limit (keep system messages)
      if (msgs.length > MAX_MESSAGES_PER_SESSION) {
        const systemMsgs = msgs.filter(m => m.role === 'system');
        const nonSystemMsgs = msgs.filter(m => m.role !== 'system');
        const dropped = nonSystemMsgs.length - (MAX_MESSAGES_PER_SESSION - systemMsgs.length);
        console.warn(`[useAIState] Session ${sessionId}: trimmed ${dropped} oldest non-system message(s) to stay within ${MAX_MESSAGES_PER_SESSION} limit`);
        msgs = [...systemMsgs, ...nonSystemMsgs.slice(-MAX_MESSAGES_PER_SESSION + systemMsgs.length)];
      }
      return { ...s, messages: msgs, updatedAt: Date.now() };
    });
    sessionsRef.current = next;
    setSessionsRaw(next);
    setLatestAISessionsSnapshot(next);
    // Broadcast synchronously so the other useAIState() instance (editor
    // sidebar / workbench tab) adopts the fresh snapshot in the same tick
    // instead of publishing its stale state over this message.
    emitAIStateChanged(STORAGE_KEY_AI_SESSIONS);
    debouncedPersistSessions();
  }, [debouncedPersistSessions]);

  const updateLastMessage = useCallback((sessionId: string, updater: (msg: ChatMessage) => ChatMessage) => {
    // Update from the shared truth snapshot, not a deferred React state updater.
    // The workbench and side panel each own a useAIState() instance; a stale
    // instance can otherwise commit an empty placeholder over the streamed reply
    // when both snapshots have the same message count.
    const prev = latestAISessionsSnapshot ?? sessionsRef.current ?? [];
    let changed = false;
    const next = prev.map(s => {
      if (s.id !== sessionId || s.messages.length === 0) return s;
      const msgs = [...s.messages];
      msgs[msgs.length - 1] = updater(msgs[msgs.length - 1]);
      changed = true;
      return { ...s, messages: msgs, updatedAt: Date.now() };
    });
    if (!changed) return;
    sessionsRef.current = next;
    setSessionsRaw(next);
    setLatestAISessionsSnapshot(next);
    emitAIStateChanged(STORAGE_KEY_AI_SESSIONS);
    debouncedPersistSessions();
  }, [debouncedPersistSessions]);

  const updateMessageById = useCallback((sessionId: string, messageId: string, updater: (msg: ChatMessage) => ChatMessage) => {
    // Streaming drivers call this for every text delta. Resolve against the
    // latest shared snapshot so two mounted AIStateProviders cannot race a stale
    // `content: ''` placeholder back over the response.
    const prev = latestAISessionsSnapshot ?? sessionsRef.current ?? [];
    let changed = false;
    const next = prev.map(s => {
      if (s.id !== sessionId) return s;
      const idx = s.messages.findIndex(m => m.id === messageId);
      if (idx === -1) return s;
      const msgs = [...s.messages];
      msgs[idx] = updater(msgs[idx]);
      changed = true;
      return { ...s, messages: msgs, updatedAt: Date.now() };
    });
    if (!changed) return;
    sessionsRef.current = next;
    setSessionsRaw(next);
    setLatestAISessionsSnapshot(next);
    emitAIStateChanged(STORAGE_KEY_AI_SESSIONS);
    debouncedPersistSessions();
  }, [debouncedPersistSessions]);

  /**
   * 「回退」：截断会话——删除 `messageId` 这条及之后的全部消息（含 AI 回复），
   * 并把这条消息的文本作为返回值交给调用方回填输入框（2026-12-10 用户要求）。
   * 该消息本身也被删除，因为回填后用户会重新编辑/发送，避免出现重复气泡。
   * 返回被截断的这条消息文本；找不到该消息时返回 null 且不改动会话。
   */
  const truncateMessagesFrom = useCallback((sessionId: string, messageId: string): string | null => {
    const prev = sessionsRef.current ?? latestAISessionsSnapshot ?? [];
    const session = prev.find(s => s.id === sessionId);
    if (!session) return null;
    const cutIndex = session.messages.findIndex(m => m.id === messageId);
    if (cutIndex === -1) return null;
    const removedText = session.messages[cutIndex]?.content ?? '';
    const next = prev.map(s => {
      if (s.id !== sessionId) return s;
      return { ...s, messages: s.messages.slice(0, cutIndex), updatedAt: Date.now() };
    });
    sessionsRef.current = next;
    setSessionsRaw(next);
    setLatestAISessionsSnapshot(next);
    emitAIStateChanged(STORAGE_KEY_AI_SESSIONS);
    debouncedPersistSessions();
    return removedText;
  }, [debouncedPersistSessions]);

  const persistContextCompaction = useCallback((
    sessionId: string,
    contextCompaction: AISessionContextCompaction,
  ) => {
    setSessionsRaw(prev => {
      const next = prev.map(s => s.id === sessionId
        ? { ...s, contextCompaction, updatedAt: Date.now() }
        : s);
      setLatestAISessionsSnapshot(next);
      persistSessions(next);
      return next;
    });
  }, [persistSessions]);

  const ensureDraftForScope = useCallback((scopeKey: string, agentId: string): void => {
    let nextDraftsByScope: DraftsByScope | null = null;
    let textOnly = false;

    setDraftsByScopeRaw((prev) => {
      const next = ensureDraftForScopeState(prev, scopeKey, agentId);
      if (next === prev) return prev;
      nextDraftsByScope = next;
      textOnly = draftsByScopeEqualIgnoringAllComposerText(prev, next);
      return next;
    });

    if (!nextDraftsByScope) return;

    setLatestAIDraftsByScopeSnapshot(nextDraftsByScope);
    if (textOnly) return;
    bumpDraftMutationVersion(scopeKey);
    emitAIStateChanged(AI_STATE_CHANGED_DRAFTS_BY_SCOPE);
  }, []);

  const updateDraft = useCallback((
    scopeKey: string,
    fallbackAgentId: string,
    updater: (draft: AIDraft) => AIDraft,
  ): void => {
    let nextDraftsByScope: DraftsByScope | null = null;
    let textOnly = false;

    setDraftsByScopeRaw((prev) => {
      const next = updateDraftForScope(
        prev,
        scopeKey,
        fallbackAgentId,
        (draft) => {
          const updated = updater(draft);
          if (updated === draft) return draft;
          return {
            ...updated,
            updatedAt: Date.now(),
          };
        },
      );
      if (next === prev) return prev;
      nextDraftsByScope = next;
      textOnly = draftsByScopeEqualIgnoringAllComposerText(prev, next);
      return next;
    });

    if (!nextDraftsByScope) return;
    setLatestAIDraftsByScopeSnapshot(nextDraftsByScope);
    if (textOnly) return;
    bumpDraftMutationVersion(scopeKey);
    emitAIStateChanged(AI_STATE_CHANGED_DRAFTS_BY_SCOPE);
  }, []);

  const updateDraftIfPresent = useCallback((
    scopeKey: string,
    updater: (draft: AIDraft) => AIDraft,
  ): void => {
    let nextDraftsByScope: DraftsByScope | null = null;
    let textOnly = false;

    setDraftsByScopeRaw((prev) => {
      const currentDraft = prev[scopeKey];
      if (!currentDraft) return prev;

      const updated = updater(currentDraft);
      const nextDraft = updated === currentDraft
        ? currentDraft
        : {
          ...updated,
          updatedAt: Date.now(),
        };
      if (nextDraft === currentDraft) return prev;
      const next = {
        ...prev,
        [scopeKey]: nextDraft,
      };
      nextDraftsByScope = next;
      textOnly = draftsByScopeEqualIgnoringAllComposerText(prev, next);
      return next;
    });

    if (!nextDraftsByScope) return;
    setLatestAIDraftsByScopeSnapshot(nextDraftsByScope);
    if (textOnly) return;
    bumpDraftMutationVersion(scopeKey);
    emitAIStateChanged(AI_STATE_CHANGED_DRAFTS_BY_SCOPE);
  }, []);

  const showDraftView = useCallback((scopeKey: string) => {
    const currentActiveSessionIdMap = latestAIActiveSessionMapSnapshot
      ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
      ?? {};
    const currentPanelViewByScope = latestAIPanelViewByScopeSnapshot ?? panelViewByScopeRef.current;
    const next = activateDraftView(
      currentActiveSessionIdMap,
      currentPanelViewByScope,
      scopeKey,
    );

    if (next.activeSessionIdMap !== currentActiveSessionIdMap) {
      // The clear here IS the explicit user intent behind ✨ 新建对话, so it must
      // bypass the "stale null never overwrites a live session" guard — the
      // panel-view publisher relies on this map already being empty to
      // recognise the following draft view as a deliberate reset.
      activeSessionIdMapRef.current = next.activeSessionIdMap;
      setLatestAIActiveSessionMapSnapshot(next.activeSessionIdMap, { allowClear: true });
      localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, next.activeSessionIdMap);
      setActiveSessionIdMapRaw(next.activeSessionIdMap);
      emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
    }

    if (next.panelViewByScope !== currentPanelViewByScope) {
      // Publish with allowDraftReset: without it the "a session view may not be
      // replaced by draft" guard kept the previous session view alive, so the
      // next send saw `isDraftMode === false`, skipped createSession, and
      // appended to the old conversation.
      panelViewByScopeRef.current = next.panelViewByScope;
      setLatestAIPanelViewByScopeSnapshot(next.panelViewByScope, { allowDraftReset: true });
      setPanelViewByScopeRaw(next.panelViewByScope);
      emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
    }
  }, []);

  const showSessionView = useCallback((scopeKey: string, sessionId: string) => {
    setPanelViewByScope((prev) => setSessionView(prev, scopeKey, sessionId));
  }, [setPanelViewByScope]);

  const clearDraftForScope = useCallback((scopeKey: string) => {
    // Run the pure reducer synchronously. Driving it from inside the setState
    // updater made every flag stay at its initial value when React deferred the
    // updater, so this function returned before clearing anything — the sent
    // text stayed in the draft and the panel kept its previous view.
    const currentDraftsByScope = latestAIDraftsByScopeSnapshot ?? draftsByScopeRef.current;
    const currentPanelViewByScope = latestAIPanelViewByScopeSnapshot ?? panelViewByScopeRef.current;
    const next = clearScopeDraftState(
      currentDraftsByScope,
      currentPanelViewByScope,
      scopeKey,
    );
    const draftsChanged = next.draftsByScope !== currentDraftsByScope;
    const panelViewChanged = next.panelViewByScope !== currentPanelViewByScope;

    if (!draftsChanged && !panelViewChanged) return;

    if (draftsChanged) {
      draftsByScopeRef.current = next.draftsByScope;
      setDraftsByScopeRaw(next.draftsByScope);
    }
    if (panelViewChanged) {
      panelViewByScopeRef.current = next.panelViewByScope;
      setPanelViewByScopeRaw(next.panelViewByScope);
    }

    bumpDraftMutationVersion(scopeKey);
    bumpDraftUploadGeneration(scopeKey);

    setLatestAIDraftsByScopeSnapshot(next.draftsByScope);
    emitAIStateChanged(AI_STATE_CHANGED_DRAFTS_BY_SCOPE);

    if (panelViewChanged) {
      setLatestAIPanelViewByScopeSnapshot(next.panelViewByScope);
      emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
    }
  }, []);

  const addDraftFiles = useCallback(async (
    scopeKey: string,
    fallbackAgentId: string,
    inputFiles: File[],
  ) => {
    ensureDraftForScope(scopeKey, fallbackAgentId);
    const initialUploadGeneration = getDraftUploadGeneration(scopeKey);
    const uploads = await convertFilesToUploads(inputFiles);
    if (uploads.length === 0) return;

    if (getDraftUploadGeneration(scopeKey) !== initialUploadGeneration) {
      return;
    }

    updateDraftIfPresent(scopeKey, (draft) => ({
      ...draft,
      attachments: [...draft.attachments, ...uploads],
    }));
  }, [ensureDraftForScope, updateDraftIfPresent]);

  const removeDraftFile = useCallback((scopeKey: string, fallbackAgentId: string, fileId: string) => {
    updateDraft(scopeKey, fallbackAgentId, (draft) => ({
      ...draft,
      attachments: draft.attachments.filter((file) => file.id !== fileId),
    }));
  }, [updateDraft]);

  const cleanupOrphanedSessions = useCallback((activeTargetIds: Set<string>) => {
    cleanupOrphanedAISessions(activeTargetIds);

    const nextSessions =
      latestAISessionsSnapshot
      ?? localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS)
      ?? [];
    sessionsRef.current = nextSessions;
    setSessionsRaw(nextSessions);
    setActiveSessionIdMapRaw(
      latestAIActiveSessionMapSnapshot
        ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
        ?? {},
    );
    setDraftsByScopeRaw(latestAIDraftsByScopeSnapshot ?? {});
    setPanelViewByScopeRaw(latestAIPanelViewByScopeSnapshot ?? {});
  }, []);

  const seedWorkspaceActiveSessionFromMembers = useCallback((input: {
    workspaceId: string;
    memberTerminalIds: readonly string[];
    preferredTerminalId?: string | null;
  }) => {
    const currentMap =
      latestAIActiveSessionMapSnapshot
      ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
      ?? {};
    const currentPanelViewByScope = latestAIPanelViewByScopeSnapshot ?? {};
    const seeded = seedWorkspaceAIActiveSessionFromMembers({
      activeSessionIdMap: currentMap,
      panelViewByScope: currentPanelViewByScope,
      workspaceId: input.workspaceId,
      memberTerminalIds: input.memberTerminalIds,
      preferredTerminalId: input.preferredTerminalId,
    });
    if (!seeded) return;
    setLatestAIActiveSessionMapSnapshot(seeded.activeSessionIdMap);
    localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, seeded.activeSessionIdMap);
    emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
    setActiveSessionIdMapRaw(seeded.activeSessionIdMap);
    if (seeded.panelViewChanged) {
      // The domain layer models a panel view loosely (mode + optional
      // sessionId); the persisted shape is a discriminated union. Cast at the
      // seam so the two modules do not have to depend on each other.
      const seededPanelView = seeded.panelViewByScope as unknown as PanelViewByScope;
      setLatestAIPanelViewByScopeSnapshot(seededPanelView);
      emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
      setPanelViewByScopeRaw(seededPanelView);
    }
  }, []);

  const handoffDissolvedWorkspaceScope = useCallback((input: {
    workspaceId: string;
    terminalIds: readonly string[];
    preferredTerminalId?: string | null;
  }) => {
    const currentMap =
      latestAIActiveSessionMapSnapshot
      ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
      ?? {};
    const currentSessions =
      latestAISessionsSnapshot
      ?? localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS)
      ?? [];
    const currentPanelViewByScope = latestAIPanelViewByScopeSnapshot ?? {};
    const result = handoffDissolvedWorkspaceAIScope({
      activeSessionIdMap: currentMap,
      sessions: currentSessions,
      workspaceId: input.workspaceId,
      terminalIds: input.terminalIds,
      preferredTerminalId: input.preferredTerminalId,
      panelViewByScope: currentPanelViewByScope,
    });
    if (!result.changed) return;

    if (result.activeSessionIdMap !== currentMap) {
      setLatestAIActiveSessionMapSnapshot(result.activeSessionIdMap);
      localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, result.activeSessionIdMap);
      emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
      setActiveSessionIdMapRaw(result.activeSessionIdMap);
    }

    if (result.sessions !== currentSessions) {
      sessionsRef.current = result.sessions;
      setLatestAISessionsSnapshot(result.sessions);
      persistSessions(result.sessions);
      setSessionsRaw(result.sessions);
    }

    if (result.panelViewByScope !== currentPanelViewByScope) {
      const nextPanelView = result.panelViewByScope as unknown as PanelViewByScope;
      setLatestAIPanelViewByScopeSnapshot(nextPanelView);
      emitAIStateChanged(AI_STATE_CHANGED_PANEL_VIEW_BY_SCOPE);
      setPanelViewByScopeRaw(nextPanelView);
    }
  }, [persistSessions]);

  const retargetWorkspaceActiveChatForMemberLoss = useCallback((input: {
    workspaceId: string;
    previousMemberTerminalIds: readonly string[];
    currentMemberTerminalIds: readonly string[];
    preferredTerminalId?: string | null;
  }) => {
    const currentMap =
      latestAIActiveSessionMapSnapshot
      ?? localStorageAdapter.read<Record<string, string | null>>(STORAGE_KEY_AI_ACTIVE_SESSION_MAP)
      ?? {};
    const currentSessions =
      latestAISessionsSnapshot
      ?? localStorageAdapter.read<AISession[]>(STORAGE_KEY_AI_SESSIONS)
      ?? [];
    const result = retargetWorkspaceActiveChatAfterMemberLoss({
      activeSessionIdMap: currentMap,
      sessions: currentSessions,
      workspaceId: input.workspaceId,
      previousMemberTerminalIds: input.previousMemberTerminalIds,
      currentMemberTerminalIds: input.currentMemberTerminalIds,
      preferredTerminalId: input.preferredTerminalId,
    });
    if (!result.changed) return;

    if (result.activeSessionIdMap !== currentMap) {
      setLatestAIActiveSessionMapSnapshot(result.activeSessionIdMap);
      localStorageAdapter.write(STORAGE_KEY_AI_ACTIVE_SESSION_MAP, result.activeSessionIdMap);
      emitAIStateChanged(STORAGE_KEY_AI_ACTIVE_SESSION_MAP);
      setActiveSessionIdMapRaw(result.activeSessionIdMap);
    }

    if (result.sessions !== currentSessions) {
      sessionsRef.current = result.sessions;
      setLatestAISessionsSnapshot(result.sessions);
      persistSessions(result.sessions);
      setSessionsRaw(result.sessions);
    }
  }, [persistSessions]);

  // ── Provider CRUD helpers ──
  const addProvider = useCallback((provider: ProviderConfig) => {
    setProviders(prev => [...prev, provider]);
  }, [setProviders]);

  const updateProvider = useCallback((id: string, updates: Partial<ProviderConfig>) => {
    setProviders((prev) => {
      const index = prev.findIndex((provider) => provider.id === id);
      if (index < 0) return prev;
      const current = prev[index];
      if (providerPatchIsNoop(current, updates)) return prev;
      const next = prev.slice();
      next[index] = { ...current, ...updates };
      return next;
    });
  }, [setProviders]);

  const removeProvider = useCallback((id: string) => {
    setProviders(prev => prev.filter(p => p.id !== id));
    setActiveProviderIdRaw(prevId => {
      if (prevId === id) {
        const next = '';
        localStorageAdapter.writeString(STORAGE_KEY_AI_ACTIVE_PROVIDER, next);
        return next;
      }
      return prevId;
    });
    const cleanup = removeProviderReferences(
      id,
      agentProviderMapRef.current,
      agentModelMapRef.current,
    );
    if (cleanup.providerMapChanged) {
      localStorageAdapter.write(STORAGE_KEY_AI_AGENT_PROVIDER_MAP, cleanup.agentProviderMap);
      setAgentProviderMapRaw(cleanup.agentProviderMap);
    }
    if (cleanup.modelMapChanged) {
      localStorageAdapter.write(STORAGE_KEY_AI_AGENT_MODEL_MAP, cleanup.agentModelMap);
      setAgentModelMapRaw(cleanup.agentModelMap);
    }
  }, [setProviders]);

  // ── Computed ──
  const activeProvider = providers.find(p => p.id === activeProviderId) ?? null;

  // Stream/message updates publish here so AIConfig Context consumers do not
  // re-render on every token. AIChatPanelsHost reads aiSessionsStore instead.
  useLayoutEffect(() => {
    // Two independent useAIState() instances (editor sidebar + workbench tab)
    // publish into this same module store. A stale instance rendering later
    // must never clobber fresh messages written by the other instance.
    //
    // Neither "always local" nor "always module truth" is safe on its own:
    // a queued setState updater can replay with an old prev and overwrite the
    // module truth, while the other instance's local state can simply be stale.
    // Merge the two: keep this instance's sessions as the base (so deletions
    // and the local view are respected), but for any session id adopt whichever
    // variant has more messages, and re-add sessions that exist only in the
    // module truth (e.g. a just-created session this instance hasn't rendered).
    const mergedSessions = mergeSessionsByFreshness(
      sessions,
      latestAISessionsSnapshot,
    );
    publishAISessionsSnapshot({
      sessions: mergedSessions,
      // The snapshot setters already refuse stale rollbacks (no message loss,
      // no null active ids, no draft-over-session), so read them back here
      // instead of the possibly stale local state.
      activeSessionIdMap: latestAIActiveSessionMapSnapshot ?? activeSessionIdMap,
      draftsByScope,
      panelViewByScope: latestAIPanelViewByScopeSnapshot ?? panelViewByScope,
    });
  }, [sessions, activeSessionIdMap, draftsByScope, panelViewByScope]);

  return useMemo(() => ({
    providers,
    setProviders,
    addProvider,
    updateProvider,
    removeProvider,
    activeProviderId,
    setActiveProviderId,
    activeModelId,
    setActiveModelId,
    activeProvider,
    globalPermissionMode,
    setGlobalPermissionMode,
    toolIntegrationMode,
    setToolIntegrationMode,
    hostPermissions,
    setHostPermissions,
    externalAgents,
    setExternalAgents,
    defaultAgentId,
    setDefaultAgentId,
    commandBlocklist,
    setCommandBlocklist,
    commandTimeout,
    setCommandTimeout,
    responseIdleTimeout,
    setResponseIdleTimeout,
    maxIterations,
    setMaxIterations,
    agentModelMap,
    setAgentModel,
    agentProviderMap,
    setAgentProvider,
    agentThinkingMap,
    setAgentThinking,
    webSearchConfig,
    setWebSearchConfig,
    quickMessages,
    setQuickMessages,
    // sessions / activeSessionIdMap / draftsByScope / panelViewByScope live in
    // aiSessionsStore so streaming updates do not rebuild this config object.
    setActiveSessionId,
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
    deleteSessionsByTarget,
    updateSessionTitle,
    updateSessionExternalSessionId,
    addMessageToSession,
    updateLastMessage,
    updateMessageById,
    truncateMessagesFrom,
    persistContextCompaction,
    cleanupOrphanedSessions,
    seedWorkspaceActiveSessionFromMembers,
    handoffDissolvedWorkspaceScope,
    retargetWorkspaceActiveChatForMemberLoss,
  }), [
    providers,
    setProviders,
    addProvider,
    updateProvider,
    removeProvider,
    activeProviderId,
    setActiveProviderId,
    activeModelId,
    setActiveModelId,
    activeProvider,
    globalPermissionMode,
    setGlobalPermissionMode,
    toolIntegrationMode,
    setToolIntegrationMode,
    hostPermissions,
    setHostPermissions,
    externalAgents,
    setExternalAgents,
    defaultAgentId,
    setDefaultAgentId,
    commandBlocklist,
    setCommandBlocklist,
    commandTimeout,
    setCommandTimeout,
    responseIdleTimeout,
    setResponseIdleTimeout,
    maxIterations,
    setMaxIterations,
    agentModelMap,
    setAgentModel,
    agentProviderMap,
    setAgentProvider,
    agentThinkingMap,
    setAgentThinking,
    webSearchConfig,
    setWebSearchConfig,
    quickMessages,
    setQuickMessages,
    setActiveSessionId,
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
    deleteSessionsByTarget,
    updateSessionTitle,
    updateSessionExternalSessionId,
    addMessageToSession,
    updateLastMessage,
    updateMessageById,
    truncateMessagesFrom,
    persistContextCompaction,
    cleanupOrphanedSessions,
    seedWorkspaceActiveSessionFromMembers,
    handoffDissolvedWorkspaceScope,
    retargetWorkspaceActiveChatForMemberLoss,
  ]);
}
