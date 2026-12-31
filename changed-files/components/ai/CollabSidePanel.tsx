/**
 * CollabSidePanel — 🤝 协作模式 console rendered inside the AI side panel,
 * parallel to 直接对话 / 自主模式 (user-confirmed design, 2026-12-05).
 *
 * Host-driven multi-agent collaboration: the host agent decomposes the task,
 * dispatches subtasks to equal executor agents (parallel or sequential),
 * reviews each round and bounces revisions, then integrates the final output.
 * All turns run headlessly through runSupervisorBrainViaSdkAgent (external CLI).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, CircleStop, Copy, Play, Settings2 } from 'lucide-react';
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import { getAgentModelPresets } from '../../infrastructure/ai/types';
import { useDynamicAgentModelsVersion } from '../../infrastructure/ai/externalModelCatalog';
import type { AITerminalSessionInfo } from '../../domain/buildAITerminalSessionInfo';
import type { AIPermissionMode } from '../../infrastructure/ai/types';
import { AgentModelOverrides } from './AgentModelOverrides';
import { modelDisplayLabel } from './modelPickerOptions';
import { composeAgentModelSelection, readAgentEffort } from '../../infrastructure/ai/agentEffortPrefs';
import { AgentIdIconBadge } from './AgentIconBadge';
import { canJoinSquad } from './agentSendEligibility';
import { useAgentDetection } from '../../application/state/agentDetectionStore';
import { runSupervisorBrainViaSdkAgent } from '../../application/state/supervisorBrain';
import {
  readHostCollabConfig,
  writeHostCollabConfig,
  runHostCollab,
  countExecutorInstances,
  MAX_EXECUTOR_INSTANCES,
  type BoardItem,
  type HostCollabProgress,
  type HostCollabResult,
} from '../../infrastructure/ai/hostCollab';
import type { HostCollabConfig } from '../../infrastructure/ai/hostCollab';
import { readGlobalAgentModels, subscribeGlobalAgentModels } from '../../infrastructure/ai/globalAgentModels';
import { parseAgentMention } from '../../application/ai/taskRouter';
import { cn } from '../../lib/utils';
import { toast } from '../ui/toast';

type Translate = (key: string, params?: Record<string, string>) => string;

const STATUS_BADGE: Record<BoardItem['status'], { label: string; className: string }> = {
  pending: { label: '⏳ 待分派', className: 'bg-slate-500/15 text-slate-500 dark:text-slate-300' },
  executing: { label: '⚡ 执行中', className: 'bg-blue-500/15 text-blue-600 dark:text-blue-400' },
  reviewing: { label: '🔍 待检查', className: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400' },
  revising: { label: '🔁 迭代中', className: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  passed: { label: '✅ 已通过', className: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  failed: { label: '❌ 未通过', className: 'bg-red-500/15 text-red-600 dark:text-red-400' },
};

export interface CollabSidePanelProps {
  t: Translate;
  externalAgents: ExternalAgentConfig[];
  permissionMode: AIPermissionMode;
  terminalSessions: AITerminalSessionInfo[];
}

export const CollabSidePanel: React.FC<CollabSidePanelProps> = ({
  t,
  externalAgents,
  permissionMode,
  terminalSessions,
}) => {
  const [config, setConfig] = useState(() => readHostCollabConfig());
  const [configOpen, setConfigOpen] = useState(false);
  // Follow global per-agent model edits (welcome 模型配置 panel, composer chip,
  // AI side panel picker, agent dropdown) and squad edits from the welcome
  // popover, so a collab run always uses the latest models.
  useEffect(() => subscribeGlobalAgentModels(() => setConfig(readHostCollabConfig())), []);
  // Parallel live wall: item cards collapse by default; clicking one expands
  // its work details (full output stream, brief, feedback).
  const [expandedItems, setExpandedItems] = useState<ReadonlySet<number>>(() => new Set());
  const toggleItemExpanded = useCallback((index: number) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);
  const [task, setTask] = useState('');
  const [progress, setProgress] = useState<HostCollabProgress | null>(null);
  const [result, setResult] = useState<HostCollabResult | null>(null);
  const abortRef = useRef<{ aborted: boolean } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Squad console lists the same pool as every other work mode (2026-12-07):
  // enabled AND detected by the main-process CLI probe. Undetected catalog
  // placeholders must not be offered here — selecting one would just fail at
  // dispatch time. `canJoinSquad` also respects `manuallyDisabled`.
  const { detectedIds } = useAgentDetection();
  const enabledAgents = useMemo(
    () => (externalAgents ?? []).filter((agent) => canJoinSquad(agent.id, externalAgents ?? [], detectedIds)),
    [externalAgents, detectedIds],
  );
  // Display set: external CLIs plus any built-in agent already chosen in the
  // shared squad config (e.g. catty picked from the welcome popover). Built-ins
  // are display/tally only — startRun still executes external CLIs.
  const displayAgents = useMemo(
    () => {
      const known = new Set(enabledAgents.map((agent) => agent.id));
      const synthetic = [...new Set(config.executorAgentIds)]
        .filter((id) => !known.has(id))
        .map((id) => ({
          id,
          name: id === 'catty' ? t('ai.defaultAgent.catty') : id,
          enabled: true,
        }));
      return [...enabledAgents, ...synthetic as typeof enabledAgents];
    },
    [enabledAgents, config.executorAgentIds, t],
  );
  const agentLabel = useCallback(
    (id: string) => {
      const agent = displayAgents.find((item) => item.id === id);
      const name = agent?.name || agent?.command || id;
      return name;
    },
    [displayAgents],
  );
  const hostValid = !!config.hostAgentId && enabledAgents.some((a) => a.id === config.hostAgentId);
  const hostAgent = enabledAgents.find((a) => a.id === config.hostAgentId) || null;
  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  // @agent mention inside the collab composer (2026-12-22): same short labels
  // as the workbench / chat composer (@codex / @claude / @DeepSeek …).
  // `catty` is included only so it can be caught explicitly: collab execution
  // drives external CLIs, so @Catty gets a clear hint instead of being sent
  // literally to an external host.
  const mentionAgents = useMemo(
    () => [
      { id: 'catty', name: t('ai.defaultAgent.catty') },
      ...enabledAgents.map((agent) => ({ id: agent.id, name: agent.name || agent.id })),
    ],
    [enabledAgents, t],
  );
  // 主持模型只读展示：跟随该 Agent 的全局模型配置（2026-12-09 用户要求）。
  const hostModelLabel = useMemo(() => {
    if (!hostAgent) return '';
    const presets = getAgentModelPresets(hostAgent.command, hostAgent.sdkBackend);
    const current = readGlobalAgentModels()[hostAgent.id] || '';
    if (!current) return t('collab.console.hostModelDefault');
    return modelDisplayLabel(current, presets);
  }, [hostAgent, dynamicModelsVersion, t]);
  const executorsValid = config.executorAgentIds.filter((id) => displayAgents.some((a) => a.id === id));
  const autoSquad = config.autoSquad === true;
  const squadPoolValid = autoSquad
    ? enabledAgents.length > 0
    : executorsValid.length > 0;
  const canStart = hostValid && squadPoolValid && task.trim().length > 0 && !progress;
  // 各 Agent 的模型覆盖由顶部 Agent 选择器里的 AgentModelOverrides 写入共享
  // hostCollab 配置；控制台运行时读取 config.executorModels（见 startRun）。

  const updateConfig = useCallback((patch: Partial<typeof config>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      // Host must not also be an executor dispatch target is allowed (host is
      // an equal peer and may take subtasks), but keep list hygiene.
      writeHostCollabConfig(next);
      return next;
    });
  }, []);

  const stopRun = useCallback(() => {
    if (abortRef.current) abortRef.current.aborted = true;
    abortRef.current = null;
    setProgress(null);
  }, []);

  const startRun = useCallback(async (overrideText?: string, overrideConfig?: HostCollabConfig) => {
    const rawText = (overrideText ?? task).trim();
    if (!rawText || progress) return;
    // @agent mention (2026-12-22): "@codex 做一份…" designates the host for
    // this run, strips the token from the task text, and keeps the chosen
    // agent in the executor pool (auto squad off so that host actually leads).
    const mention = parseAgentMention(rawText, mentionAgents);
    const mentionAgentId = mention?.agentId;
    if (mentionAgentId === 'catty') {
      toast.error(t('collab.console.cattyNotExecutor'));
      return;
    }
    const trimmed = mention ? mention.cleanedText : rawText;
    if (!trimmed) return;
    if (mention && overrideText === undefined) setTask(trimmed);
    // Smart-mode confirmation hands over the exact approved squad; reading it
    // from a closure could race the React state update in the same tick.
    const base = overrideConfig ?? config;
    const active: HostCollabConfig = mentionAgentId
      ? {
          ...base,
          hostAgentId: mentionAgentId,
          executorAgentIds: base.executorAgentIds.includes(mentionAgentId)
            ? base.executorAgentIds
            : [mentionAgentId, ...base.executorAgentIds],
          autoSquad: false,
        }
      : base;
    // Reflect the @agent host switch in the persisted config so the header
    // summary and config chips match the run that is actually starting.
    if (mentionAgentId) {
      const unchanged = config.hostAgentId === active.hostAgentId
        && config.autoSquad === active.autoSquad
        && config.executorAgentIds.length === active.executorAgentIds.length
        && config.executorAgentIds.every((id, index) => id === active.executorAgentIds[index]);
      if (!unchanged) {
        writeHostCollabConfig(active);
        setConfig(active);
      }
    }
    const activeAutoSquad = active.autoSquad === true;
    const hostAgent = enabledAgents.find((a) => a.id === active.hostAgentId);
    if (!hostAgent) return;
    const executors = activeAutoSquad
      ? enabledAgents
      : active.executorAgentIds
          .map((id) => enabledAgents.find((a) => a.id === id))
          .filter((a): a is ExternalAgentConfig => !!a);
    if (executors.length === 0) return;
    const abort = { aborted: false };
    abortRef.current = abort;
    setResult(null);
    setProgress({ phase: 'plan', round: 1, planPreview: '', items: [], integratePreview: '' });
    const runTurn = async (
      agentId: string,
      systemPrompt: string,
      userPrompt: string,
      onDelta?: (delta: string) => void,
    ): Promise<string> => {
      const agent = agentId === active.hostAgentId
        ? hostAgent
        : (enabledAgents.find((a) => a.id === agentId) || hostAgent);
      // Decompose/review/integrate are cheaper turns; execution does real work.
      const isExec = systemPrompt.includes('任务执行 Agent');
      // 2026-12-09（用户）：主持模型不再单独配置，跟随该 Agent 在「Agent+模型」
      // 行/底栏里的那一份全局配置；executorModels 仅作历史数据的兜底。
      const runEffort = readAgentEffort(agent?.id || agentId);
      const modelId = active.executorModels?.[agentId] || undefined;
      const composedModelId = modelId
        ? composeAgentModelSelection({
          modelId,
          effort: runEffort,
          presets: agent
            ? getAgentModelPresets(agent.command, agent.sdkBackend)
            : [],
        })
        : undefined;
      return runSupervisorBrainViaSdkAgent(
        agent,
        composedModelId as unknown as string,
        systemPrompt,
        userPrompt,
        undefined,
        onDelta,
        { terminalSessions, permissionMode },
        { timeoutMs: isExec ? 600_000 : 300_000 },
      );
    };
    let runResult: HostCollabResult | null = null;
    let runError = '';
    try {
      runResult = await runHostCollab({
        task: trimmed,
        hostAgentId: active.hostAgentId,
        executorAgentIds: executors.map((a) => a.id),
        maxRounds: active.maxRounds,
        parallel: active.parallel,
        autoSquad: activeAutoSquad,
        executorNames: Object.fromEntries(executors.map((a) => [a.id, a.name || a.command || a.id])),
        deps: { runTurn },
        onProgress: (p) => { if (!abort.aborted) setProgress(p); },
        signal: abort,
      });
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    }
    abortRef.current = null;
    if (abort.aborted) {
      setProgress(null);
      return;
    }
    setProgress(null);
    if (runResult) {
      setResult(runResult);
      if (runResult.error) toast.error(runResult.error);
      else toast.success(t('collab.console.doneToast', { n: String(runResult.roundsUsed) }));
    } else {
      setResult({ items: [], finalText: '', roundsUsed: 0, error: runError || t('collab.console.failed') });
    }
    // Smart-mode pipeline waits for this event before running the next phase.
    try {
      window.dispatchEvent(new CustomEvent('netcatty:collab-run-done', {
        detail: {
          finalText: runResult && !runResult.error ? (runResult.finalText || '') : undefined,
          error: runResult?.error || (runResult ? undefined : (runError || t('collab.console.failed'))),
        },
      }));
    } catch { /* ignore */ }
    setTimeout(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }), 60);
  }, [task, progress, enabledAgents, config, mentionAgents, terminalSessions, permissionMode, t]);
  const startRunRef = useRef<typeof startRun | null>(null);
  startRunRef.current = startRun;

  const items = progress?.items ?? result?.items ?? [];
  const phase = progress?.phase;
  const busy = !!progress;

  // Welcome-composer hand-off: the workbench dispatches the task text here
  // (netcatty:collab-task) and activates the chat view in collab mode.
  // detail.autoRun = true → start immediately (smart-mode pipeline phase).
  useEffect(() => {
    const onTask = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; autoRun?: boolean; config?: HostCollabConfig }>).detail;
      const text = typeof detail?.text === 'string' ? detail.text : '';
      if (!text.trim()) return;
      setTask((prev) => {
        if (detail?.autoRun && !progress) {
          // Defer so this effect body doesn't race the state update.
          window.setTimeout(() => { void startRunRef.current?.(text, detail.config); }, 100);
        }
        return prev.trim() ? prev : text;
      });
    };
    window.addEventListener('netcatty:collab-task', onTask);
    return () => window.removeEventListener('netcatty:collab-task', onTask);
  }, [progress]);
  // Aggregate per-agent executor counts (same aggregation as the chips below),
  // so the header reads e.g. "Codex CLI ×1、Claude Code ×1…" instead of the
  // ambiguous "Codex CLI × 4 个执行方".
  const executorsSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of executorsValid) counts.set(id, (counts.get(id) || 0) + 1);
    return [...counts.entries()]
      .map(([id, count]) => `${agentLabel(id)}${count > 1 ? ` ×${count}` : ''}`)
      .join('、');
  }, [executorsValid, agentLabel]);
  const configSummary = hostValid
    ? autoSquad
      ? `${agentLabel(config.hostAgentId)} · ${t('collab.console.squadAuto')}`
      : executorsSummary || t('collab.console.unconfigured')
    : t('collab.console.unconfigured');

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-collab-console="true">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/50 px-3 py-2" data-collab-header="true">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold">
          <span className="text-sm">🤝</span>
          <span className="truncate">{t('collab.console.title')}</span>
          <span className="ml-1 truncate rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground" data-collab-summary="true">
            {configSummary}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setConfigOpen((open) => !open)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-accent/15"
          data-collab-config-toggle="true"
        >
          <Settings2 size={11} />
          {configOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </button>
      </div>

      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
        {/* Squad config */}
        {configOpen && (
          <div className="rounded-lg border border-border/60 p-3 text-[12px]" data-collab-config="true">
            <div className="mb-2">
              <div className="mb-1 text-[11px] text-muted-foreground">🎤 {t('collab.console.hostLabel')}</div>
              <div className="flex flex-wrap gap-1.5">
                {enabledAgents.length === 0 && (
                  <span className="text-[11px] text-muted-foreground">{t('collab.console.noExternal')}</span>
                )}
                {enabledAgents.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    disabled={busy}
                    onClick={() => updateConfig({ hostAgentId: agent.id })}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-[11px] transition-colors disabled:opacity-50',
                      config.hostAgentId === agent.id
                        ? 'border-violet-500 bg-violet-500/10 text-violet-600 dark:text-violet-400 font-semibold'
                        : 'border-border text-muted-foreground hover:bg-accent/15',
                    )}
                    data-collab-host-option={agent.id}
                  >
                    <AgentIdIconBadge agentId={agent.id} name={agent.name} icon={agent.icon} command={agent.command} className="shrink-0 opacity-90" />
                    {agentLabel(agent.id)}
                    {config.hostAgentId === agent.id && ` · ${t('collab.console.hostTag')}`}
                  </button>
                ))}
              </div>
            </div>
            <div className="mb-2">
              <div className="mb-1 text-[11px] text-muted-foreground">🪄 {t('collab.console.squadLabel')}</div>
              <div className="inline-flex overflow-hidden rounded-md border border-border text-[11px]" data-collab-squad="true">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => updateConfig({ autoSquad: false } as Partial<HostCollabConfig>)}
                  className={cn('px-3 py-1 transition-colors disabled:opacity-50', !autoSquad ? 'bg-primary/15 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent/15')}
                  data-collab-squad-option="manual"
                >
                  {t('collab.console.squadManual')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => updateConfig({ autoSquad: true } as Partial<HostCollabConfig>)}
                  className={cn('px-3 py-1 transition-colors disabled:opacity-50', autoSquad ? 'bg-primary/15 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent/15')}
                  data-collab-squad-option="auto"
                >
                  {t('collab.console.squadAuto')}
                </button>
              </div>
              {autoSquad && (
                <p className="mt-1 text-[10px] leading-snug text-muted-foreground/70" data-collab-squad-auto-hint="true">
                  {t('collab.console.squadAutoHint')}
                </p>
              )}
            </div>
            <div className={cn('mb-2', autoSquad && 'pointer-events-none opacity-50')} data-collab-executors-section="true">
              <div className="mb-1 text-[11px] text-muted-foreground">
                🧑‍💼 {t('collab.console.executorsLabel')}
                <span className="ml-1.5 text-[10px] text-muted-foreground/70">{t('collab.console.executorsInstancesHint')}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {displayAgents.map((agent) => {
                  const count = countExecutorInstances(config.executorAgentIds, agent.id);
                  const selected = count > 0;
                  const bump = (delta: number) => {
                    const next = Math.min(MAX_EXECUTOR_INSTANCES, Math.max(0, count + delta));
                    if (next === count) return;
                    const others = config.executorAgentIds.filter((id) => id !== agent.id);
                    updateConfig({ executorAgentIds: [...others, ...Array.from({ length: next }, () => agent.id)] });
                  };
                  return (
                    <span
                      key={agent.id}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] transition-colors',
                        selected
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'border-border text-muted-foreground',
                      )}
                      data-collab-executor-option={agent.id}
                      data-collab-executor-selected={selected ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        title={t('collab.console.instanceToggle')}
                        onClick={() => bump(selected ? -count : 1)}
                        className="inline-flex items-center gap-1 disabled:opacity-50"
                        data-collab-executor-toggle={agent.id}
                      >
                        <AgentIdIconBadge agentId={agent.id} name={agent.name} icon={agent.icon} command={agent.command} className="shrink-0 opacity-90" />
                        {agentLabel(agent.id)}
                        {selected && <span data-collab-executor-count={agent.id}>×{count}</span>}
                      </button>
                      {selected && (
                        <>
                          <button
                            type="button"
                            disabled={busy || count >= MAX_EXECUTOR_INSTANCES}
                            onClick={() => bump(1)}
                            className="rounded px-1 leading-none hover:bg-emerald-500/20 disabled:opacity-40"
                            title={t('collab.console.instanceAdd')}
                            data-collab-executor-add={agent.id}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => bump(-1)}
                            className="rounded px-1 leading-none hover:bg-emerald-500/20 disabled:opacity-40"
                            title={t('collab.console.instanceRemove')}
                            data-collab-executor-remove={agent.id}
                          >
                            －
                          </button>
                        </>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
            {/* 主持模型（2026-12-09 用户）：不再单独设置——它跟随该 Agent 在
                「Agent + 模型」行/底栏里的配置，这里只读展示生效值。 */}
            {hostValid && (
              <div className="mb-2 flex items-center gap-2" data-collab-host-model="true">
                <span className="shrink-0 text-[11px] text-muted-foreground">🎤 {t('collab.console.hostModelLabel')}</span>
                <span
                  className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground"
                  title={hostModelLabel}
                  data-collab-host-model-readonly="true"
                >
                  {hostModelLabel}
                </span>
              </div>
            )}
            {/* 各执行 Agent 的模型设置：写同一份 executorModels 覆盖，
                与顶部 Agent 选择器 / 欢迎页编队弹层共享、实时同步。
                内置 Catty 无 CLI 模型预设，自动不显示模型行。 */}
            <div className="mb-2 border-t border-border pt-2" data-collab-executor-models="true">
              <AgentModelOverrides
                t={t}
                externalAgents={externalAgents}
                agentIds={config.executorAgentIds}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div>
                <div className="mb-1 text-[11px] text-muted-foreground">🔁 {t('collab.console.roundsLabel')}</div>
                <div className="inline-flex overflow-hidden rounded-md border border-border text-[11px]" data-collab-rounds="true">
                  {([1, 2, 3] as const).map((rounds) => (
                    <button
                      key={rounds}
                      type="button"
                      disabled={busy}
                      onClick={() => updateConfig({ maxRounds: rounds })}
                      className={cn(
                        'px-3 py-1 transition-colors disabled:opacity-50',
                        config.maxRounds === rounds ? 'bg-primary/15 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent/15',
                      )}
                      data-collab-rounds-option={rounds}
                    >
                      {rounds}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-[11px] text-muted-foreground">⚡ {t('collab.console.parallelLabel')}</div>
                <div className="inline-flex overflow-hidden rounded-md border border-border text-[11px]" data-collab-parallel="true">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => updateConfig({ parallel: true })}
                    className={cn('px-3 py-1 transition-colors disabled:opacity-50', config.parallel ? 'bg-primary/15 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent/15')}
                    data-collab-parallel-option="on"
                  >
                    {t('collab.console.parallelOn')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => updateConfig({ parallel: false })}
                    className={cn('px-3 py-1 transition-colors disabled:opacity-50', !config.parallel ? 'bg-primary/15 text-primary font-semibold' : 'text-muted-foreground hover:bg-accent/15')}
                    data-collab-parallel-option="off"
                  >
                    {t('collab.console.parallelOff')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Mode positioning hint */}
        <p className="px-1 text-[10px] leading-snug text-muted-foreground/70" data-collab-mode-hint="true">
          💡 {t('collab.console.modeHint')}
        </p>

        {/* Plan phase preview */}
        {phase === 'plan' && (
          <div className="rounded-lg border border-violet-500/40 bg-violet-500/[0.06] p-3 text-[12px]" data-collab-plan="true">
            <div className="mb-1 font-semibold">🎤 {t('collab.console.planning')}</div>
            <div className="max-h-32 overflow-hidden whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
              {progress?.planPreview || t('collab.console.thinking')}
            </div>
          </div>
        )}

        {/* Execution board — 2-column live status wall while multiple agents run in parallel */}
        {(() => {
          const activeCount = items.filter((it) => it.status === 'executing' || it.status === 'revising').length;
          const parallelLive = busy && activeCount >= 2;
          return (
            <div className="space-y-1.5" data-collab-live-board={parallelLive ? 'true' : 'false'}>
              {parallelLive && (
                <div className="flex items-center gap-1.5 px-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400" data-collab-live-board-title="true">
                  ⚡ {t('collab.console.liveBoard', { n: String(activeCount) }).replace('⚡', '')}
                  <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                </div>
              )}
              {items.length > 0 && (
          <div className={cn('grid gap-2', parallelLive ? 'grid-cols-2' : 'grid-cols-1')} data-collab-board="true">
            {items.map((item) => {
              const badge = STATUS_BADGE[item.status] || STATUS_BADGE.pending;
              const live = parallelLive && (item.status === 'executing' || item.status === 'revising');
              return (
                <div
                  key={item.index}
                  onClick={parallelLive ? () => toggleItemExpanded(item.index) : undefined}
                  className={cn(
                    'rounded-lg border p-2.5 text-[12px]',
                    item.status === 'passed' && 'border-emerald-500/40',
                    item.status === 'failed' && 'border-red-500/40',
                    (item.status === 'executing' || item.status === 'revising') && 'border-blue-500/40',
                    item.status === 'pending' && 'border-border/60',
                    live && 'ring-1 ring-blue-500/40',
                    parallelLive && 'cursor-pointer transition-colors hover:bg-muted/40 select-none',
                  )}
                  data-collab-item={item.index}
                  data-collab-item-status={item.status}
                  data-collab-item-expanded={parallelLive && expandedItems.has(item.index) ? 'true' : 'false'}
                >
                  <div className="flex items-center gap-1.5">
                    <span className={cn('min-w-0 flex-1 truncate font-semibold', parallelLive && 'text-[11px]')}>
                      <AgentIdIconBadge agentId={item.assigneeAgentId} name={displayAgents.find((a) => a.id === item.assigneeAgentId)?.name} className="mr-1 inline-block shrink-0 align-[-2px] opacity-90" />
                      {parallelLive ? agentLabel(item.assigneeAgentId) : item.title}
                    </span>
                    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium', badge.className, live && 'animate-pulse')}>
                      {badge.label}
                    </span>
                    {parallelLive && (
                      <span className="shrink-0 text-[10px] text-muted-foreground/60" data-collab-item-chevron={item.index}>
                        {expandedItems.has(item.index) ? '▾' : '▸'}
                      </span>
                    )}
                  </div>
                  {parallelLive && (
                    <div className={cn('mt-0.5 text-[10px] font-medium text-foreground/80', expandedItems.has(item.index) ? 'break-words' : 'line-clamp-1')} title={item.title}>
                      {item.title}
                    </div>
                  )}
                  <div className={cn('text-[10px] text-muted-foreground', parallelLive && !expandedItems.has(item.index) && 'hidden')}>
                    {agentLabel(item.assigneeAgentId)}
                    {countExecutorInstances(config.executorAgentIds, item.assigneeAgentId) > 1 && item.assigneeInstance > 0 && (
                      <span className="ml-0.5 text-emerald-600 dark:text-emerald-400" data-collab-item-instance={item.index}>
                        #{item.assigneeInstance}
                      </span>
                    )}
                    {item.round > 0 && ` · ${t('collab.console.roundTag', { n: String(item.round) })}`}
                  </div>
                  {(item.status === 'executing' || item.status === 'revising') && progress && (
                    <div
                      className={cn(
                        'mt-1.5 overflow-hidden whitespace-pre-wrap break-words text-[11px] text-muted-foreground/80',
                        parallelLive ? (expandedItems.has(item.index) ? 'max-h-56 overflow-y-auto' : 'line-clamp-1') : 'max-h-16',
                      )}
                    >
                      {item.result || t('collab.console.thinking')}
                    </div>
                  )}
                  {expandedItems.has(item.index) && parallelLive && item.brief && (
                    <div className="mt-1.5 rounded bg-muted/50 px-2 py-1 text-[10.5px] text-muted-foreground">
                      📋 {item.brief}
                    </div>
                  )}
                  {item.feedback && (
                    <div className="mt-1.5 rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-600 dark:text-amber-400">
                      🔍 {item.feedback}
                    </div>
                  )}
                  {item.error && (
                    <div className="mt-1.5 rounded bg-red-500/10 px-2 py-1 text-[11px] text-red-500">{item.error}</div>
                  )}
                </div>
              );
            })}
          </div>
              )}
            </div>
          );
        })()}

        {/* Review phase hint */}
        {phase === 'review' && (
          <div className="rounded-lg border border-cyan-500/40 bg-cyan-500/[0.06] px-3 py-2 text-[11px]" data-collab-review-hint="true">
            🔍 {t('collab.console.reviewing')}
          </div>
        )}

        {/* Integrate phase */}
        {phase === 'integrate' && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/[0.06] p-3 text-[12px]" data-collab-integrating="true">
            <div className="mb-1 font-semibold">🧩 {t('collab.console.integrating')}</div>
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
              {progress?.integratePreview || t('collab.console.thinking')}
            </div>
          </div>
        )}

        {/* Final result */}
        {result && !progress && (
          <div className="rounded-lg border border-emerald-500/50 bg-emerald-500/[0.07] p-3 text-[12px]" data-collab-result="true">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
              <Bot size={12} />
              🧩 {t('collab.console.resultTitle', { n: String(result.roundsUsed) })}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(result.finalText || '');
                  toast.success(t('collab.console.copied'));
                }}
                className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground hover:bg-accent/15"
                data-collab-copy="true"
              >
                <Copy size={10} />
                {t('collab.console.copy')}
              </button>
            </div>
            {result.error ? (
              <div className="text-[11px] text-red-500" data-collab-result-error="true">{result.error}</div>
            ) : (
              <div className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-[11px]" data-collab-result-text="true">
                {result.finalText || t('collab.console.emptyResult')}
              </div>
            )}
            {items.some((it) => it.status === 'failed') && (
              <div className="mt-2 text-[10px] text-amber-600 dark:text-amber-400">
                ⚠️ {t('collab.console.hasFailedItems')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Task composer — pinned to the bottom of the console */}
      <div className="border-t border-border/50 px-3 py-2" data-collab-composer="true">
        <textarea
          value={task}
          onChange={(event) => setTask(event.target.value)}
          placeholder={t('collab.console.taskPlaceholder')}
          disabled={busy}
          rows={3}
          className="w-full resize-none rounded-md border border-border/60 bg-background/60 px-2 py-1.5 text-[12px] outline-none placeholder:text-muted-foreground/50 focus:border-border"
          data-collab-task-input="true"
        />
        <div className="flex items-center justify-end px-1 pt-1">
          {busy ? (
            <button
              type="button"
              onClick={stopRun}
              className="inline-flex items-center gap-1 rounded-md bg-red-500/15 px-3 py-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/25"
              data-collab-stop="true"
            >
              <CircleStop size={12} />
              {t('collab.console.stop')}
            </button>
          ) : (
            <button
              type="button"
              disabled={!canStart}
              onClick={() => void startRun()}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors',
                canStart
                  ? 'bg-violet-500/15 text-violet-600 dark:text-violet-400 hover:bg-violet-500/25'
                  : 'cursor-not-allowed bg-muted text-muted-foreground/60',
              )}
              data-collab-start="true"
            >
              <Play size={12} />
              {t('collab.console.start')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
