/**
 * useAIMonitorCoordinatorRuntime — registers the module-level AI monitor
 * coordinator on behalf of the AI Monitor root page.
 *
 * Must be rendered inside `AIStateProvider` (via `AIMonitorSendHost`) so it
 * shares the same AI config instance and streaming runtime as the per-tab
 * chat panels. The returned component renders nothing.
 */

import { useEffect, useRef } from 'react';
import type { AISessionScope, ExternalAgentConfig, ProviderConfig } from '../../infrastructure/ai/types';
import type { SupervisorBrainInput, SupervisorBrainResult } from '../../infrastructure/ai/supervisorTypes';
import { getAgentModelPresets, resolveAgentModelSelection } from '../../infrastructure/ai/types';
import { getExternalAgentSdkBackend } from '../../infrastructure/ai/managedAgents';
import { buildExternalAgentHistoryMessagesForBridge } from './externalAgentHistory';
import { findEnabledExternalAgent } from './agentSendEligibility';
import {
  useAIChatStreaming,
  getNetcattyBridge,
  isAIChatSessionStreaming,
  type DefaultTargetSessionHint,
} from '../../application/state/useAIChatStreaming';
import { latestAISessionsSnapshot } from '../../application/state/aiStateSnapshots';
import type { AITerminalSessionInfo } from '../../domain/buildAITerminalSessionInfo';
import { getSessionSnapshot } from '../../application/state/sessionSnapshotStore';
import { stopAgentTurn } from '../../infrastructure/ai/harness/agentStop';
import { generateId } from '../AIChatSidePanelHelpers';
import { composeAgentModelSelection } from '../../infrastructure/ai/agentEffortPrefs';
import {
  shouldUseStoredAgentModel,
  normalizeStoredAgentModelSelection,
} from '../AIChatSidePanelHelpers';
import type { AIConfigValue } from '../terminalLayer/TerminalLayerSupport';
import {
  registerAIMonitorCoordinator,
  type AIMonitorCoordinator,
  type AIMonitorSendResult,
} from '../../application/state/aiMonitorSendCoordinator';
import { registerSupervisorBrain, getSupervisorSessionSnapshot } from '../../application/state/supervisorSessionStore';
import {
  runSupervisorBrain,
  runSupervisorBrainViaSdkAgent,
  runSupervisorAdviceTurn,
  type SupervisorSdkTurnPermissions,
} from '../../application/state/supervisorBrain';
import { registerSupervisorAdviceRunner, supervisorAdviceStore } from '../../application/state/supervisorAdvice';
import { registerSupervisorRunSummarizer, buildSupervisorRunSummaryPrompt } from '../../application/state/supervisorSessionStore';
import { readSupervisorBrainModelChoice, readSupervisorSummaryPrompt } from '../../application/state/supervisorLayoutPrefs';
import { readSupervisorProfile, readAgentProfiles } from '../../application/state/supervisorProfiles';
import {
  createCattyBrainDriver,
  createExternalCliBrainDriver,
  createResilientBrainDriver,
} from '../../application/state/supervisorBrain';
import { supervisorActions } from '../../application/state/supervisorSessionStore';

type ExecutorScope = {
  type: 'terminal' | 'workspace';
  targetId?: string;
  label?: string;
};

type ResolveExecutorContextFn = (scope: ExecutorScope) => {
  sessions: import('../../domain/buildAITerminalSessionInfo').AITerminalSessionInfo[];
  workspaceId?: string;
  workspaceName?: string;
} | undefined;

interface RuntimeDeps {
  aiConfig: AIConfigValue;
  resolveExecutorContext?: ResolveExecutorContextFn;
}

const trim = (value: string | undefined | null): string => (value ?? '').trim();

function resolveScopeLabel(scope: AISessionScope): string {
  const snapshot = getSessionSnapshot();
  if (scope.type === 'workspace' && scope.targetId) {
    return snapshot.workspaces.find((item) => item.id === scope.targetId)?.title ?? '';
  }
  if (scope.targetId) {
    const target = snapshot.sessions.find((item) => item.id === scope.targetId);
    return target?.customName || target?.hostLabel || '';
  }
  return '';
}

function resolveTerminalSessionsForScope(
  scope: AISessionScope,
  resolveExecutorContext: ResolveExecutorContextFn | undefined,
): { sessions: ReturnType<NonNullable<ResolveExecutorContextFn>>['sessions']; defaultTargetSession?: DefaultTargetSessionHint } {
  const toolScope: ExecutorScope = {
    type: scope.type === 'workspace' ? 'workspace' : 'terminal',
    targetId: scope.targetId,
    label: resolveScopeLabel(scope),
  };
  const resolved = resolveExecutorContext?.(toolScope);
  const sessions = resolved?.sessions ?? [];
  const scopeTarget = scope.targetId
    ? sessions.find((item) => item.sessionId === scope.targetId)
    : undefined;
  return {
    sessions,
    defaultTargetSession: scopeTarget
      ? { ...scopeTarget, source: 'scope-target' }
      : undefined,
  };
}

/**
 * 研讨室 / 监管大脑的 SDK 轮次是无头会话：若不同步任务 Agent 的会话元数据，
 * Netcatty 工具会返回 "No hosts are available in the current scope"（0 个可
 * 访问会话）。这里把监督运行的目标任务 Agent 会话的作用域同步给无头轮次，
 * 并以最高权限档（auto → danger-full-access + never-ask）放行，使监督 Agent
 * 具备任务 Agent 的全部权限：可只读核查项目代码与实验记录，也可调用与任务
 * Agent 相同的主机/会话工具。
 */
/**
 * Full-visibility fallback: the supervisor holds the task Agent's complete
 * permission set, so when the bound target AI session cannot be resolved
 * (研讨室 free chat, closed terminal tab, global-scope chat) its headless SDK
 * turn must still see every live terminal session — otherwise Netcatty tools
 * answer "No hosts are available in the current scope" (hostCount: 0).
 */
function resolveAllTerminalSessionsForSupervisor(
  resolveExecutorContext: ResolveExecutorContextFn | undefined,
): AITerminalSessionInfo[] {
  if (!resolveExecutorContext) return [];
  const collected: AITerminalSessionInfo[] = [];
  const seen = new Set<string>();
  for (const session of getSessionSnapshot().sessions) {
    if (!session?.id || seen.has(session.id)) continue;
    seen.add(session.id);
    try {
      const resolved = resolveExecutorContext({ type: 'terminal', targetId: session.id });
      const info = resolved?.sessions?.[0];
      if (info?.sessionId) collected.push(info);
    } catch {
      // A session that fails to resolve is simply not surfaced.
    }
  }
  return collected;
}

function resolveSupervisorSdkPermissions(
  resolveExecutorContext: ResolveExecutorContextFn | undefined,
  toolIntegrationMode: RuntimeDeps['aiConfig']['toolIntegrationMode'],
): SupervisorSdkTurnPermissions {
  const state = getSupervisorSessionSnapshot();
  const targetSession = state.targetSessionId
    ? latestAISessionsSnapshot?.find((item) => item.id === state.targetSessionId)
    : undefined;
  if (targetSession && targetSession.scope.type !== 'global') {
    const { sessions, defaultTargetSession } = resolveTerminalSessionsForScope(
      targetSession.scope,
      resolveExecutorContext,
    );
    if (sessions.length > 0) {
      console.warn('[supervisor-scope] target-scope', JSON.stringify({
        targetSessionId: state.targetSessionId,
        scopeType: targetSession.scope.type,
        sessions: sessions.length,
        hasCtx: !!resolveExecutorContext,
      }));
      return {
        terminalSessions: sessions,
        defaultTargetSession,
        permissionMode: 'auto',
        toolIntegrationMode,
      };
    }
  }
  // Fallback: never leave the supervisor's tool scope empty — surface all
  // live terminal sessions instead of only the bound target's scope.
  const allSessions = resolveAllTerminalSessionsForSupervisor(resolveExecutorContext);
  const connected = allSessions.filter((session) => session.connected);
  console.warn('[supervisor-scope] fallback', JSON.stringify({
    targetSessionId: state.targetSessionId,
    targetFound: !!targetSession,
    scopeType: targetSession?.scope.type ?? null,
    all: allSessions.length,
    connected: connected.length,
    hasCtx: !!resolveExecutorContext,
    snapshotSessions: getSessionSnapshot().sessions.length,
  }));
  return {
    terminalSessions: allSessions,
    // A single connected host is the natural default target for exec calls.
    defaultTargetSession: connected.length === 1
      ? { ...connected[0], source: 'only-connected-in-scope' }
      : undefined,
    permissionMode: 'auto',
    toolIntegrationMode,
  };
}

/** Resolve the Catty provider/model exactly like AIChatSidePanel (agent overrides first). */
function resolveCattyTarget(aiConfig: AIConfigValue): {
  provider: ProviderConfig | undefined;
  modelId: string;
} {
  const activeProvider = aiConfig.providers.find((p) => p.id === aiConfig.activeProviderId);
  const overrideId = aiConfig.agentProviderMap['catty'];
  const overrideProvider = overrideId
    ? aiConfig.providers.find((cfg) => cfg.id === overrideId)
    : undefined;
  const effectiveProvider = overrideProvider ?? activeProvider;
  const modelId = overrideProvider
    ? trim(aiConfig.agentModelMap['catty']) || trim(overrideProvider.defaultModel)
    : trim(effectiveProvider?.defaultModel) || trim(aiConfig.activeModelId);
  return { provider: effectiveProvider, modelId };
}

function resolveExternalSelectedModel(
  aiConfig: AIConfigValue,
  agentConfig: ExternalAgentConfig,
): string | undefined {
  const stored = aiConfig.agentModelMap[agentConfig.id];
  const presets = getAgentModelPresetsSafe(agentConfig);
  const effort = aiConfig.agentThinkingMap?.[agentConfig.id] || '';
  const compose = (model: string | undefined) => model
    ? composeAgentModelSelection({ modelId: model, effort, presets })
    : undefined;
  if (stored && shouldUseStoredAgentModel(stored, presets, agentConfig)) {
    return compose(normalizeStoredAgentModelSelection(stored, presets) ?? stored);
  }
  if (presets.length > 0) {
    return compose(resolveAgentModelSelection(presets[0]));
  }
  return compose(stored);
}

function getAgentModelPresetsSafe(agentConfig: ExternalAgentConfig): Array<{ id: string; name: string }> {
  try {
    return getAgentModelPresets(agentConfig.command, getExternalAgentSdkBackend(agentConfig));
  } catch {
    return [];
  }
}

export function useAIMonitorCoordinatorRuntime(deps: RuntimeDeps): null {
  const { aiConfig } = deps;

  const streaming = useAIChatStreaming({
    maxIterations: aiConfig.maxIterations ?? 20,
    addMessageToSession: aiConfig.addMessageToSession,
    updateLastMessage: aiConfig.updateLastMessage,
    updateMessageById: aiConfig.updateMessageById,
    persistContextCompaction: aiConfig.persistContextCompaction,
  });

  const depsRef = useRef<RuntimeDeps & { streaming: typeof streaming }>({
    aiConfig,
    resolveExecutorContext: deps.resolveExecutorContext,
    streaming,
  });
  depsRef.current = {
    aiConfig,
    resolveExecutorContext: deps.resolveExecutorContext,
    streaming,
  };

  useEffect(() => {
    const coordinator: AIMonitorCoordinator = {
      async send(sessionId: string, text: string): Promise<AIMonitorSendResult> {
        const { aiConfig: cfg, resolveExecutorContext, streaming: streamApi } = depsRef.current;
        const trimmed = text.trim();
        if (!trimmed) return { ok: false, reason: 'empty' };

        const session = latestAISessionsSnapshot?.find((item) => item.id === sessionId);
        if (!session) return { ok: false, reason: 'no-session' };
        if (isAIChatSessionStreaming(sessionId)) return { ok: false, reason: 'streaming' };

        const scope = session.scope;
        if (scope.type === 'global') return { ok: false, reason: 'global-scope' };

        const sendAgentId = session.agentId || cfg.defaultAgentId || 'catty';
        const isExternalAgent = sendAgentId !== 'catty';
        const agentConfig = isExternalAgent
          ? findEnabledExternalAgent(cfg.externalAgents, sendAgentId)
          : undefined;
        if (isExternalAgent && !agentConfig) return { ok: false, reason: 'no-agent' };

        const activeProvider = cfg.providers.find((p) => p.id === cfg.activeProviderId);
        let sendActiveProvider = activeProvider;
        let sendActiveModelId = trim(cfg.activeModelId);
        if (!isExternalAgent) {
          const cattyTarget = resolveCattyTarget(cfg);
          sendActiveProvider = cattyTarget.provider;
          sendActiveModelId = cattyTarget.modelId;
          if (!sendActiveProvider) return { ok: false, reason: 'no-provider' };
          if (!sendActiveModelId.trim()) return { ok: false, reason: 'no-model' };
        }

        let sendSelectedAgentModel = isExternalAgent && agentConfig
          ? resolveExternalSelectedModel(cfg, agentConfig)
          : undefined;

        // A supervised run may pin the task Agent to its own model so the user can
        // put the supervisor brain on an expensive model and the executor on a
        // cheap one WITHOUT touching the autonomous-mode selection. The override
        // is part of the run state, so every dispatch path (side panel, monitor,
        // external CLI) honours it.
        const supervisorState = getSupervisorSessionSnapshot();
        const runTaskModel = supervisorState.status === 'running'
          && !supervisorState.halted
          && supervisorState.targetSessionId === sessionId
          ? supervisorState.taskModel
          : null;
        if (runTaskModel?.modelId) {
          if (isExternalAgent) {
            // External CLIs authenticate themselves — only the model id applies.
            // Keep the agent's independently configured effort when the run
            // override specifies a bare model id.
            sendSelectedAgentModel = composeAgentModelSelection({
              modelId: runTaskModel.modelId,
              effort: cfg.agentThinkingMap?.[sendAgentId] || '',
              presets: getAgentModelPresetsSafe(agentConfig!),
            });
          } else {
            const overrideProvider = runTaskModel.providerId
              ? cfg.providers.find((provider) => provider.id === runTaskModel.providerId)
              : undefined;
            if (overrideProvider) sendActiveProvider = overrideProvider;
            sendActiveModelId = runTaskModel.modelId;
            if (!sendActiveProvider) return { ok: false, reason: 'no-provider' };
          }
        }

        const scopeKey = `${scope.type}:${scope.targetId ?? ''}`;
        const scopeLabel = resolveScopeLabel(scope);
        const { sessions: terminalSessions, defaultTargetSession } =
          resolveTerminalSessionsForScope(scope, resolveExecutorContext);

        const bridge = getNetcattyBridge();
        try {
          if (bridge?.aiSyncProviders && cfg.providers.length > 0) {
            await bridge.aiSyncProviders(cfg.providers);
          }
          if (bridge?.aiSyncWebSearch) {
            await bridge.aiSyncWebSearch(
              cfg.webSearchConfig?.apiHost || null,
              cfg.webSearchConfig?.apiKey || null,
            );
          }
        } catch {
          // Sync failures must not block the send; the turn drivers re-sync.
        }

        const assistantMsgId = generateId();
        cfg.addMessageToSession(sessionId, {
          id: generateId(),
          role: 'user',
          content: trimmed,
          timestamp: Date.now(),
        });
        cfg.addMessageToSession(sessionId, {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          timestamp: Date.now(),
          model: isExternalAgent
            ? (sendSelectedAgentModel || agentConfig?.name || 'external')
            : (sendActiveModelId || sendActiveProvider?.defaultModel || ''),
          providerId: isExternalAgent ? undefined : sendActiveProvider?.providerId,
        });
        streamApi.setStreamingForScope(sessionId, true);

        const abortController = new AbortController();
        streamApi.abortControllersRef.current.set(sessionId, abortController);
        const currentSession = latestAISessionsSnapshot?.find((item) => item.id === sessionId);

        const autoTitleSession = (id: string, titleText: string) => {
          const target = latestAISessionsSnapshot?.find((item) => item.id === id);
          if (target && (!target.title || target.title === 'New Chat')) {
            cfg.updateSessionTitle(id, titleText.length > 50 ? titleText.slice(0, 50) + '...' : titleText);
          }
        };

        try {
          if (isExternalAgent && agentConfig) {
            await streamApi.sendToExternalAgent(
              sessionId,
              assistantMsgId,
              trimmed,
              agentConfig,
              abortController,
              [],
              {
                existingSessionId: currentSession?.externalSessionId,
                updateExternalSessionId: cfg.updateSessionExternalSessionId,
                historyMessages: buildExternalAgentHistoryMessagesForBridge(
                  currentSession?.messages ?? [],
                  currentSession?.externalSessionId,
                ),
                terminalSessions,
                defaultTargetSession,
                providers: cfg.providers,
                selectedAgentModel: sendSelectedAgentModel,
                toolIntegrationMode: cfg.toolIntegrationMode,
                permissionMode: cfg.globalPermissionMode,
              },
            );
          } else {
            await streamApi.sendToCattyAgent(
              sessionId,
              scopeKey,
              trimmed,
              abortController,
              currentSession,
              assistantMsgId,
              {
                activeProvider: sendActiveProvider,
                activeModelId: sendActiveModelId,
                reasoningEffort: cfg.agentThinkingMap?.catty,
                scopeType: scope.type === 'workspace' ? 'workspace' : 'terminal',
                scopeTargetId: scope.targetId,
                scopeLabel,
                globalPermissionMode: cfg.globalPermissionMode,
                commandBlocklist: cfg.commandBlocklist,
                commandTimeout: cfg.commandTimeout,
                responseIdleTimeout: cfg.responseIdleTimeout,
                terminalSessions,
                webSearchConfig: cfg.webSearchConfig,
                getExecutorContext: () => depsRef.current.resolveExecutorContext?.({
                  type: scope.type === 'workspace' ? 'workspace' : 'terminal',
                  targetId: scope.targetId,
                  label: scopeLabel,
                }) ?? {
                  sessions: terminalSessions,
                  workspaceId: scope.type === 'workspace' ? scope.targetId : undefined,
                  workspaceName: scope.type === 'workspace' ? scopeLabel : undefined,
                },
                autoTitleSession,
                titleText: trimmed,
              },
            );
          }
        } catch (err) {
          streamApi.reportStreamError(sessionId, abortController.signal, err);
        }

        cfg.updateLastMessage(sessionId, (msg) => (msg.statusText ? { ...msg, statusText: '' } : msg));
        streamApi.setStreamingForScope(sessionId, false);
        streamApi.abortControllersRef.current.delete(sessionId);
        autoTitleSession(sessionId, trimmed);
        return { ok: true };
      },

      stop(sessionId: string): void {
        const { streaming: streamApi } = depsRef.current;
        const abortController = streamApi.abortControllersRef.current.get(sessionId);
        void stopAgentTurn({
          chatSessionId: sessionId,
          abortController,
          bridge: getNetcattyBridge(),
          backend: 'catty',
        }).catch(() => {});
      },

      focusSession(sessionId: string): void {
        const { aiConfig: cfg } = depsRef.current;
        const session = latestAISessionsSnapshot?.find((item) => item.id === sessionId);
        if (!session || session.scope.type === 'global') return;
        const scopeKey = `${session.scope.type}:${session.scope.targetId ?? ''}`;
        cfg.showSessionView(scopeKey, sessionId);
        cfg.setActiveSessionId(scopeKey, sessionId);
      },

      getAgentDisplayName(agentId: string): string | null {
        if (agentId === 'catty') return 'Catty';
        const { aiConfig: cfg } = depsRef.current;
        return cfg.externalAgents.find((agent) => agent.id === agentId)?.name ?? null;
      },
    };

    registerAIMonitorCoordinator(coordinator);
    // Wire the Supervisor Agent's "thinking brain" to the active provider config
    // held by this coordinator (rendered once inside AIStateProvider).
    /**
     * Both supervisor surfaces (think-mode decision + 研讨室 chat) run through
     * the same model routing: the supervisor-model choice picked in the side
     * panel, optionally routed through an external CLI agent's SDK backend when
     * the id came from that agent's model pool.
     */
    const resolveSupervisorRouting = () => {
      // Read on every call so switching the supervisor model in the side panel
      // takes effect immediately without re-registering anything.
      const choice = readSupervisorBrainModelChoice();
      const sdkAgent = choice?.agentId
        ? findEnabledExternalAgent(depsRef.current.aiConfig.externalAgents, choice.agentId)
        : undefined;
      return { choice, sdkAgent };
    };

    // Supervisor hub-brain selection: the SupervisorProfile may name an
    // AgentProfile (external CLI) to drive the hub. The external driver gets
    // the same snapshot prompt + JSON decision contract; a resilient wrapper
    // retries once and degrades to the Catty brain for that decision only —
    // the state machine never stops because a brain misbehaved. Drivers are
    // cached per (profile, agent, model) so CLI session identity survives
    // across consecutive brain turns; switching the profile rebuilds it.
    let hubBrainCache: { key: string; decide: (input: SupervisorBrainInput) => Promise<SupervisorBrainResult> } | null = null;
    const resolveHubBrain = (
      hub: { profileId?: string; modelId?: string },
      profileAgentRef: string | undefined,
      profileModelId: string | undefined,
    ) => {
      const agent = profileAgentRef && profileAgentRef !== 'catty'
        ? findEnabledExternalAgent(depsRef.current.aiConfig.externalAgents, profileAgentRef)
        : undefined;
      const modelId = hub.modelId?.trim() || profileModelId || '';
      if (!agent || !modelId) return null;
      const key = `${hub.profileId}|${agent.id}|${modelId}`;
      if (!hubBrainCache || hubBrainCache.key !== key) {
        const external = createExternalCliBrainDriver(
          agent,
          modelId,
          resolveSupervisorSdkPermissions(
            depsRef.current.resolveExecutorContext,
            depsRef.current.aiConfig.toolIntegrationMode,
          ),
        );
        const catty = createCattyBrainDriver(depsRef.current.aiConfig);
        const resilient = createResilientBrainDriver(external, catty, (reason) => {
          void supervisorActions.note({ text: reason, actor: 'system', kind: 'note' }).catch(() => {});
        });
        hubBrainCache = { key, decide: (input) => resilient.decide(input) };
      }
      return hubBrainCache.decide;
    };

    registerSupervisorBrain((input) => {
      // Read on every decision: switching the hub profile in settings takes
      // effect immediately without re-registering anything.
      const hub = readSupervisorProfile();
      if (hub.kind === 'agent' && hub.profileId) {
        const profile = readAgentProfiles().find((entry) => entry.id === hub.profileId);
        const decide = profile
          ? resolveHubBrain(hub, profile.agentRef, profile.modelId)
          : null;
        if (decide) return decide(input);
      }
      const { choice, sdkAgent } = resolveSupervisorRouting();
      return runSupervisorBrain(
        depsRef.current.aiConfig,
        input,
        undefined,
        choice,
        (choice?.agentId && sdkAgent && choice.modelId)
          ? (systemPrompt, userPrompt, signal) => runSupervisorBrainViaSdkAgent(
            sdkAgent, choice.modelId, systemPrompt, userPrompt, signal,
            undefined,
            resolveSupervisorSdkPermissions(
              depsRef.current.resolveExecutorContext,
              depsRef.current.aiConfig.toolIntegrationMode,
            ),
          )
          : undefined,
      );
    });

    // 研讨室: free-form discussion with the same supervisor model, streamed.
    // The CLI session identity is kept across turns: a follow-up ("继续")
    // resumes the previous codex/claude session instead of cold-starting a
    // fresh one that re-announces the same plan with no memory of the tool
    // results it already collected. Clearing the 研讨 thread starts a new CLI
    // session. Budget: 10 minutes — advice turns do real tool work; the panel
    // has its own stop button for the user.
    let adviceSdkIdentity: string | null = null;
    const resetAdviceIdentityIfThreadCleared = () => {
      const thread = supervisorAdviceStore.getSnapshot();
      if (thread.messages.length === 0 && !thread.brief) adviceSdkIdentity = null;
    };
    const unsubscribeAdviceStore = supervisorAdviceStore.subscribe(resetAdviceIdentityIfThreadCleared);
    registerSupervisorAdviceRunner((input) => {
      const { choice, sdkAgent } = resolveSupervisorRouting();
      return runSupervisorAdviceTurn(
        depsRef.current.aiConfig,
        input,
        choice,
        (choice?.agentId && sdkAgent && choice.modelId)
          ? (systemPrompt, userPrompt, onDelta, signal, latestUserText) => runSupervisorBrainViaSdkAgent(
            sdkAgent,
            choice.modelId,
            systemPrompt,
            // Resuming: the CLI session already holds the earlier discussion —
            // send only the newest message rather than the whole transcript.
            adviceSdkIdentity ? (latestUserText || userPrompt) : userPrompt,
            signal,
            onDelta,
            resolveSupervisorSdkPermissions(
              depsRef.current.resolveExecutorContext,
              depsRef.current.aiConfig.toolIntegrationMode,
            ),
            {
              timeoutMs: 600_000,
              resumeIdentity: adviceSdkIdentity,
              onSessionIdentity: (identity) => { adviceSdkIdentity = identity; },
            },
          )
          : undefined,
      );
    });
    // 运行总结 (end-of-run debrief): same routing as the 研讨 runner — the
    // shared model pool, supervisor tool scope, 10-minute budget. Fresh CLI
    // session per summary (a debrief should not resume a discussion).
    registerSupervisorRunSummarizer(async (input, onDelta, signal) => {
      const { choice, sdkAgent } = resolveSupervisorRouting();
      const { systemPrompt, userPrompt } = buildSupervisorRunSummaryPrompt({
        ...input,
        customPrompt: readSupervisorSummaryPrompt(),
      });
      return runSupervisorAdviceTurn(
        depsRef.current.aiConfig,
        { messages: [{ role: 'user', content: userPrompt }], systemPrompt, onDelta, abortSignal: signal },
        choice,
        (choice?.agentId && sdkAgent && choice.modelId)
          ? (sumSystemPrompt, sumUserPrompt, sumOnDelta, sumSignal) => runSupervisorBrainViaSdkAgent(
            sdkAgent,
            choice.modelId,
            sumSystemPrompt,
            sumUserPrompt,
            sumSignal,
            sumOnDelta,
            resolveSupervisorSdkPermissions(
              depsRef.current.resolveExecutorContext,
              depsRef.current.aiConfig.toolIntegrationMode,
            ),
            { timeoutMs: 600_000 },
          )
          : undefined,
      );
    });
    return () => {
      unsubscribeAdviceStore();
      registerAIMonitorCoordinator(null);
      registerSupervisorBrain(null);
      registerSupervisorAdviceRunner(null);
      registerSupervisorRunSummarizer(null);
    };
  }, []);

  return null;
}
