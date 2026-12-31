/**
 * AIMonitorPage — "AI 监控台" root page.
 *
 * Aggregates every AI chat session across terminal / workspace tabs into one
 * view so long-running tasks on different servers can be watched from a
 * single tab. Master-detail layout:
 *  - left: session list (status, badges, progress preview) with grouping/sort
 *  - draggable splitter (persisted width, double-click resets)
 *  - right: conversation detail of the selected session — supervisor targets
 *    render the bidirectional supervisor↔agent transcript + collapsible budget
 *    editor; regular sessions render the recent message list
 *  - plain-text input straight into the conversation (via the AI monitor
 *    coordinator registered inside AIStateProvider), incl. mid-run
 *    插队/打断 instructions for supervisor runs
 *  - "详情" jump to the owning server/workspace tab (opens the AI side panel)
 *  - disconnected SSH detection + one-click reconnect (no tab reopening)
 *
 * Data comes from module-level stores (aiSessionsStore / sessionSnapshotStore),
 * so this page stays decoupled from TerminalLayer internals.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Bot, ChevronDown, Clock3, CornerDownLeft,
  GitBranch, Loader2, OctagonX, PlugZap, RotateCw,
  ShieldCheck, Sparkles, Square, UserRound, Zap,
} from 'lucide-react';
import type { AISession, ChatMessage } from '../../infrastructure/ai/types';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useSessionSnapshot, useSessionSnapshotActions } from '../../application/state/sessionSnapshotStore';
import { useTerminalSettingsActions, useTerminalSettingsStore } from '../../application/state/terminalSettingsStore';
import { terminalReconnectRegistry } from '../../application/state/terminalReconnectRegistry';
import { useAISessionsStore } from '../../application/state/aiSessionsStore';
import {
  useAIStreamingSessionIds,
  isAIChatSessionStreaming,
} from '../../application/state/useAIChatStreaming';
import {
  getAIMonitorCoordinator,
  extractAISessionProgressPreview,
  resolveAISessionTargetLabel,
  resolveAISessionJumpTarget,
  type AIMonitorSendFailureReason,
} from '../../application/state/aiMonitorSendCoordinator';
import {
  AI_MONITOR_VIEW_STORAGE_KEY,
  AI_MONITOR_MASTER_DEFAULT_WIDTH,
  AI_MONITOR_MASTER_MAX_WIDTH,
  AI_MONITOR_MASTER_MIN_WIDTH,
  clampAIMonitorMasterWidth,
  groupAIMonitorCards,
  normalizeAIMonitorViewPrefs,
  readAIMonitorMasterWidth,
  readAIMonitorViewPrefs,
  sortAIMonitorCards,
  writeAIMonitorMasterWidth,
  writeAIMonitorViewPrefs,
  type AIMonitorGrouping,
  type AIMonitorGroupLabels,
  type AIMonitorGroupTone,
  type AIMonitorSort,
  type AIMonitorViewPrefs,
} from '../../application/state/aiMonitorLayout';
import { toast } from '../ui/toast';
import { writeSupervisorBudgetPrefs } from '../../application/state/supervisorLayoutPrefs';
import { cn } from '../../lib/utils';
import {
  useSupervisorSession,
  supervisorActions,
} from '../../application/state/supervisorSessionStore';
import {
  queueSupervisorUserInstruction,
  requestSupervisorInterrupt,
} from '../../application/state/supervisorRuntime';
import type { SupervisorEvent, SupervisorSessionState } from '../../infrastructure/ai/supervisorTypes';
import { SupervisorTranscript } from './SupervisorTranscript';
import {
  createSupervisorPendingEcho,
  pendingEchoEvents,
  reconcileSupervisorPendingEcho,
  type SupervisorPendingEcho,
} from '../../application/state/supervisorOptimisticEcho';
import { SupervisorExecutionDetails } from './SupervisorExecutionDetails';
import { LazyMessageResponse } from '../ai-elements/LazyMessageResponse';

const AGENT_BADGE_LIMIT = 18;
const DETAIL_MESSAGE_LIMIT = 20;

const GROUPING_OPTIONS = [
  { id: 'source', labelKey: 'aiMonitor.groupSource' },
  { id: 'none', labelKey: 'aiMonitor.groupNone' },
  { id: 'server', labelKey: 'aiMonitor.groupServer' },
  { id: 'status', labelKey: 'aiMonitor.groupStatus' },
] as const;

const SORT_OPTIONS = [
  { id: 'activity', labelKey: 'aiMonitor.sortActivity' },
  { id: 'status', labelKey: 'aiMonitor.sortStatus' },
  { id: 'name', labelKey: 'aiMonitor.sortName' },
  { id: 'server', labelKey: 'aiMonitor.sortServer' },
] as const;

const GROUP_TONE_TEXT: Record<AIMonitorGroupTone, string> = {
  violet: 'text-violet-600 dark:text-violet-400',
  muted: 'text-muted-foreground',
  emerald: 'text-emerald-600',
  amber: 'text-amber-600',
  blue: 'text-blue-600 dark:text-blue-400',
};

const GROUP_TONE_DOT: Record<AIMonitorGroupTone, string> = {
  violet: 'bg-violet-500',
  muted: 'bg-muted-foreground/50',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  blue: 'bg-blue-500',
};

function formatRelativeTime(timestamp: number, now: number): string {
  const diff = Math.max(0, now - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/** Compact ticking clock for supervisor runs: 42s, 12m05s, 1h02m. */
function formatRunDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function formatMessageTime(timestamp: number): string {
  if (!timestamp) return '';
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

type MonitorCardDatum = {
  session: AISession;
  streaming: boolean;
  scopeLabel: string;
  /** Owning tab exists but cannot host the side panel (hidden/MCP session). */
  jumpUnavailable: boolean;
  /** True when the owning terminal tab was opened by the AI (host_open). */
  aiOpened: boolean;
  /** Terminal session ids that are currently disconnected (reconnect targets). */
  disconnectedTerminalIds: readonly string[];
  /** Last assistant turn ended with an error. */
  hasError: boolean;
  /** True when this session is a branch chat (kind === 'branch'). */
  isBranch: boolean;
  /** True when at least one visible branch chat was created from this session. */
  hasBranches: boolean;
};

const monitorCardDatumEqual = (a: MonitorCardDatum, b: MonitorCardDatum): boolean =>
  a.session === b.session
  && a.streaming === b.streaming
  && a.scopeLabel === b.scopeLabel
  && a.jumpUnavailable === b.jumpUnavailable
  && a.aiOpened === b.aiOpened
  && a.hasError === b.hasError
  && a.isBranch === b.isBranch
  && a.hasBranches === b.hasBranches
  && a.disconnectedTerminalIds.length === b.disconnectedTerminalIds.length
  && a.disconnectedTerminalIds.every((id, index) => id === b.disconnectedTerminalIds[index]);

interface AIMonitorCardProps {
  datum: MonitorCardDatum;
  isActiveSession: boolean;
  /** Denser rendering kept for potential reuse; detail view always uses false. */
  compact: boolean;
  onSend: (sessionId: string, text: string) => void;
  onStop: (sessionId: string) => void;
  onDetail: (session: AISession) => void;
  onReconnect: (session: AISession, terminalIds: readonly string[]) => void;
  now: number;
}

/** Chat-form supervisor console rendered inside the target session's card:
 * 用户 / 监管Agent / 任务Agent bubbles + a live-editable budget panel. */
const SupervisorCardConsole: React.FC<{
  supervisor: SupervisorSessionState;
  session: AISession;
  composerSlot?: React.ReactNode;
  /** Transcript events incl. local optimistic echoes (defaults to supervisor.events). */
  events?: readonly SupervisorEvent[];
}> = ({ supervisor, session, composerSlot, events }) => {
  const { t } = useI18n();
  const running = supervisor.status === 'running' && !supervisor.halted;
  const completedRounds = supervisor.rounds.filter((round) => !!round.completedAt).length;
  // Show the model the run ACTUALLY uses (not the current draft settings), and
  // flag gateway routing groups so a routing hit on PCL is not mistaken for a
  // vendor change. Editing lives in the side panel's shared model pool.
  const taskModelId = supervisor.taskModel?.modelId || '';
  const taskModelLabel = taskModelId
    ? `${taskModelId}${/^(auto|group)\//i.test(taskModelId) ? ` · ${t('supervisor.side.modelRoutingGroup')}` : ''}`
    : t('supervisor.side.taskModelReset');
  // Budget editor is collapsed by default; the header keeps the round summary.
  const [budgetOpen, setBudgetOpen] = useState(false);

  const [maxRounds, setMaxRounds] = useState(supervisor.budget.maxRounds);
  const [minutes, setMinutes] = useState(Math.round(supervisor.budget.maxWallClockSec / 60));
  const [stallLimit, setStallLimit] = useState(supervisor.budget.stallLimit);
  const [errorLimit, setErrorLimit] = useState(supervisor.budget.errorLimit);

  // Follow authoritative budget changes made elsewhere (e.g. another window).
  useEffect(() => {
    setMaxRounds(supervisor.budget.maxRounds);
    setMinutes(Math.round(supervisor.budget.maxWallClockSec / 60));
    setStallLimit(supervisor.budget.stallLimit);
    setErrorLimit(supervisor.budget.errorLimit);
  }, [supervisor.budget]);

  const handleApply = useCallback(async () => {
    const maxMinutes = Math.max(1, Math.round(minutes));
    try {
      await supervisorActions.updateBudget({
        maxRounds,
        maxWallClockSec: maxMinutes * 60,
        stallLimit,
        errorLimit,
      });
      // Explicit user edits are remembered: the next run (side panel or here)
      // reuses these values instead of falling back to defaults.
      writeSupervisorBudgetPrefs({ maxRounds, maxMinutes, stallLimit, errorLimit });
      toast.success(t('supervisor.toast.budgetUpdated'));
    } catch (err) {
      toast.error(t('supervisor.toast.failed'));
      console.warn('[Supervisor] budget update failed:', err);
    }
  }, [maxRounds, minutes, stallLimit, errorLimit, t]);

  const numberInputClass = 'h-7 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary/50';

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-violet-500/25 bg-violet-500/[0.04] p-3" data-ai-monitor-supervisor-console="true">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] font-semibold">
        <ShieldCheck size={13} className="text-violet-500" />
        <span>{t('supervisor.title')} · {t('supervisor.transcript')}</span>
        <span className={cn(
          'rounded-full border px-2 py-0.5 text-[10px] font-semibold',
          running ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600' : 'border-border bg-muted/40 text-muted-foreground',
        )}>
          {t(`supervisor.status.${supervisor.status}`)}
        </span>
        <span className="ml-auto flex items-center gap-2 text-[10px] font-normal text-muted-foreground">
          <span className="inline-flex items-center gap-1 text-rose-600"><ShieldCheck size={11} />{t('supervisor.actor.supervisor')}</span>
          <span className="inline-flex items-center gap-1"><Bot size={11} />{t('supervisor.actor.agent')}</span>
          <span className="inline-flex items-center gap-1 text-rose-600"><UserRound size={11} />{t('supervisor.actor.user')}</span>
        </span>
      </div>
      <SupervisorTranscript
        events={events ?? supervisor.events}
        t={t}
        emptyTitle={t('supervisor.noEvents')}
        emptyHint={t('supervisor.noEventsHint')}
        session={session}
        className="min-h-[140px] flex-1"
        dense
      />
      {/* Tool calls / code execution audit — collapsed by default. */}
      <SupervisorExecutionDetails messages={session.messages} t={t} />
      {/* Input and transcript share the same outer width; actions wrap below
          the full-width input so they never steal its reading width. */}
      {composerSlot && (
        <div className="mt-2 flex w-full min-w-0 flex-wrap items-center gap-2 pb-1" data-ai-monitor-supervisor-composer="true">
          {composerSlot}
        </div>
      )}
      <button
        type="button"
        onClick={() => setBudgetOpen((open) => !open)}
        className="mt-2 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-accent/15/60"
        data-supervisor-budget-editor="true"
        aria-expanded={budgetOpen}
      >
        <ChevronDown
          size={12}
          className={cn('shrink-0 transition-transform', !budgetOpen && '-rotate-90')}
        />
        <ShieldCheck size={12} className="shrink-0 text-violet-500" />
        {t('supervisor.budget')}
        <span className="text-[10px] font-normal">
          {t('supervisor.rounds', { done: String(completedRounds), total: String(supervisor.budget.maxRounds) })}
        </span>
        <span
          className="ml-auto max-w-[55%] truncate text-[10px] font-normal text-muted-foreground"
          title={taskModelLabel}
          data-ai-monitor-task-model="true"
        >
          {t('supervisor.side.taskModel')}: {taskModelLabel}
        </span>
      </button>
      {budgetOpen && (
        <>
          <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4" data-supervisor-budget-open="true">
            <label className="block text-[10px] text-muted-foreground">
              {t('supervisor.maxRounds')}
              <input type="number" min={1} max={50} value={maxRounds}
                onChange={(event) => setMaxRounds(Number(event.target.value) || 1)}
                className={cn('mt-0.5', numberInputClass)} data-supervisor-budget-rounds={maxRounds} />
            </label>
            <label className="block text-[10px] text-muted-foreground">
              {t('supervisor.maxMinutes')}
              <input type="number" min={1} max={1440} value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value) || 1)}
                className={cn('mt-0.5', numberInputClass)} data-supervisor-budget-minutes={minutes} />
            </label>
            <label className="block text-[10px] text-muted-foreground">
              {t('supervisor.stallLimit')}
              <input type="number" min={0} max={20} value={stallLimit}
                onChange={(event) => setStallLimit(Number(event.target.value) || 0)}
                className={cn('mt-0.5', numberInputClass)} />
            </label>
            <label className="block text-[10px] text-muted-foreground">
              {t('supervisor.errorLimit')}
              <input type="number" min={0} max={20} value={errorLimit}
                onChange={(event) => setErrorLimit(Number(event.target.value) || 0)}
                className={cn('mt-0.5', numberInputClass)} />
            </label>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={handleApply}
              disabled={!running}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              data-supervisor-budget-apply="true"
            >
              {t('supervisor.budgetApply')}
            </button>
            <span className="text-[10px] text-muted-foreground/80">{t('supervisor.budgetHint')}</span>
          </div>
        </>
      )}
    </div>
  );
};

const AIMonitorMessageRow: React.FC<{ message: ChatMessage; t: (key: string, params?: Record<string, string>) => string }> = ({ message, t }) => {
  const isUser = message.role === 'user';
  const isTool = message.role === 'tool' || message.role === 'system';
  const roleLabel = isUser
    ? t('aiMonitor.roleUser')
    : isTool
      ? t('aiMonitor.roleTool')
      : t('aiMonitor.roleAssistant');
  const toolNames = (message.toolCalls ?? []).map((call) => call.name).filter(Boolean);

  return (
    <div className="rounded-md border border-border/60 bg-background/60 px-3 py-2">
      <div className="mb-1 flex items-center gap-2 text-[10px] font-semibold text-muted-foreground">
        <span className={cn(isUser ? 'text-primary' : isTool ? 'text-amber-600' : 'text-emerald-600')}>{roleLabel}</span>
        <span>{formatMessageTime(message.timestamp)}</span>
        {message.model && <span className="truncate">· {message.model}</span>}
      </div>
      {message.errorInfo ? (
        <p className="whitespace-pre-wrap break-all text-xs text-red-500">{message.errorInfo.message}</p>
      ) : !isUser && !isTool && message.content ? (
        // 2026-12-28 用户反馈：AI 监控台会话详情直接显示 Markdown 原文（## / ** 未渲染）。
        // assistant 正文走与聊天侧栏一致的 Markdown 渲染；用户消息与工具日志保持纯文本。
        <div className="text-xs leading-relaxed text-foreground/85 [overflow-wrap:anywhere]" data-ai-monitor-markdown="true">
          <LazyMessageResponse isAnimating={false}>{message.content}</LazyMessageResponse>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-all text-xs leading-relaxed text-foreground/80">
          {message.content || message.statusText || t('aiMonitor.noMessageContent')}
        </p>
      )}
      {message.statusText && message.content && (
        <p className="mt-1 text-[10px] text-muted-foreground">{message.statusText}</p>
      )}
      {toolNames.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {toolNames.slice(0, 8).map((name, index) => (
            <span key={`${name}-${index}`} className="rounded bg-secondary px-1.5 py-px font-mono text-[10px] text-muted-foreground">
              {name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const AIMonitorCard = memo<AIMonitorCardProps>(function AIMonitorCard({
  datum,
  isActiveSession,
  compact,
  onSend,
  onStop,
  onDetail,
  onReconnect,
  now,
}) {
  const { t } = useI18n();
  const { session, streaming, scopeLabel, jumpUnavailable, aiOpened, disconnectedTerminalIds, isBranch, hasBranches } = datum;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // The supervisor console lives in the target session's card: badge, chat
  // transcript, budget editor and mid-run user instructions (插队/打断).
  const supervisor = useSupervisorSession();
  // Optimistic echo: show the queued/interrupt instruction before the main
  // process round trip lands (reconciled away once the real event arrives).
  const [pendingEcho, setPendingEcho] = useState<SupervisorPendingEcho[]>([]);
  useEffect(() => {
    setPendingEcho((current) => reconcileSupervisorPendingEcho(current, supervisor.events));
  }, [supervisor.events]);
  const transcriptEvents = useMemo(
    () => (pendingEcho.length ? [...supervisor.events, ...pendingEchoEvents(pendingEcho)] : supervisor.events),
    [supervisor.events, pendingEcho],
  );
  const isSupervisorTarget = supervisor.targetSessionId === session.id && supervisor.status !== 'idle';
  const supervisorActive = isSupervisorTarget && supervisor.status === 'running' && !supervisor.halted;
  const completedRounds = supervisor.rounds.filter((round) => !!round.completedAt).length;

  // 运行时间 badge ticks every second while a supervised run is live; the
  // parent list only re-renders every 30s, which is too coarse for a clock.
  const runClockActive = isSupervisorTarget && !!supervisor.startedAt && !supervisor.finishedAt;
  const [runClockNow, setRunClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (!runClockActive) return;
    setRunClockNow(Date.now());
    const timer = window.setInterval(() => setRunClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runClockActive]);
  const runElapsedMs = isSupervisorTarget && supervisor.startedAt
    ? Math.max(0, (supervisor.finishedAt ?? (runClockActive ? runClockNow : (supervisor.updatedAt ?? supervisor.startedAt))) - supervisor.startedAt)
    : null;
  const runAllowedMs = supervisor.budget.maxWallClockSec > 0
    ? supervisor.budget.maxWallClockSec * 1000
    : null;

  const preview = useMemo(
    () => extractAISessionProgressPreview(session),
    [session],
  );

  const agentName = session.agentId === 'catty'
    ? 'Catty'
    : (getAIMonitorCoordinator()?.getAgentDisplayName(session.agentId) ?? session.agentId);

  const recentMessages = useMemo(
    () => session.messages.slice(-DETAIL_MESSAGE_LIMIT),
    [session.messages],
  );

  const handleSend = useCallback(() => {
    const text = draft.trim();
    if (!text || sending) return;
    if (streaming && !supervisorActive) return;
    setSending(true);
    try {
      onSend(session.id, text);
      setDraft('');
    } finally {
      setSending(false);
    }
  }, [draft, onSend, sending, session.id, streaming, supervisorActive]);

  /** 插队: queue the instruction as the next round; the live turn finishes. */
  const handleQueueSend = useCallback(() => {
    const text = draft.trim();
    if (!text || !supervisorActive) return;
    const echo = createSupervisorPendingEcho(`用户插队指令：${text}`);
    if (echo) setPendingEcho((current) => [...current, echo]);
    if (!queueSupervisorUserInstruction(text)) {
      if (echo) setPendingEcho((current) => current.filter((item) => item.id !== echo.id));
      toast.error(t('supervisor.toast.notRunning'));
      return;
    }
    setDraft('');
  }, [draft, supervisorActive, t]);

  /** 打断: abort the live turn AND run the instruction next. */
  const handleInterruptSend = useCallback(() => {
    const text = draft.trim();
    if (!text || !supervisorActive) return;
    const echo = createSupervisorPendingEcho(`用户打断：中止当前轮并下发新指令：${text}`);
    if (echo) setPendingEcho((current) => [...current, echo]);
    if (!requestSupervisorInterrupt(text)) {
      if (echo) setPendingEcho((current) => current.filter((item) => item.id !== echo.id));
      toast.error(t('supervisor.toast.notRunning'));
      return;
    }
    setDraft('');
  }, [draft, supervisorActive, t]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // While a supervisor run is live, Enter queues (non-destructive);
      // interrupting requires the explicit 打断 button.
      if (supervisorActive) handleQueueSend();
      else handleSend();
    }
  }, [handleSend, handleQueueSend, supervisorActive]);

  const detailDisabled = jumpUnavailable;
  const disconnected = disconnectedTerminalIds.length > 0;

  // Composer row (instruction input + send / interrupt / queue-jump buttons).
  // Rendered at the card top for regular sessions; for supervisor targets it
  // moves inside the console, right above the budget editor.
  const composerRow = (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2" data-ai-monitor-composer="true">
      <input
        ref={inputRef}
        type="text"
        value={draft}
        disabled={(streaming && !supervisorActive) || detailDisabled}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={supervisorActive
          ? t('supervisor.interruptPlaceholder')
          : streaming
            ? t('aiMonitor.inputWhileStreaming')
            : detailDisabled
              ? t('aiMonitor.detailUnavailable')
              : t('aiMonitor.sendPlaceholder')}
        className={cn(
          'min-w-0 rounded-md border bg-background px-3 text-xs outline-none',
          isSupervisorTarget ? 'w-full basis-full' : 'min-w-[120px] flex-1',
          compact ? 'h-7' : 'h-8',
          'focus:border-primary/50 focus:ring-1 focus:ring-primary/30',
          ((streaming && !supervisorActive) || detailDisabled) && 'cursor-not-allowed opacity-60',
        )}
      />
      {supervisorActive ? (
        <>
          <button
            type="button"
            onClick={handleInterruptSend}
            disabled={!draft.trim()}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 px-3 text-xs font-semibold text-rose-600 hover:bg-rose-500/10',
              compact ? 'h-7' : 'h-8',
              !draft.trim() && 'cursor-not-allowed opacity-50',
            )}
            title={t('supervisor.interruptSend')}
            data-ai-monitor-interrupt="true"
          >
            <OctagonX size={12} />
            {!compact && t('supervisor.interruptSend')}
          </button>
          <button
            type="button"
            onClick={handleQueueSend}
            disabled={!draft.trim()}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 text-xs font-semibold',
              compact ? 'h-7' : 'h-8',
              !draft.trim()
                ? 'cursor-not-allowed bg-muted text-muted-foreground/60'
                : 'bg-primary text-primary-foreground hover:bg-primary/90',
            )}
            title={t('supervisor.queueSend')}
            data-ai-monitor-queue="true"
          >
            <Zap size={12} />
            {!compact && t('supervisor.queueSend')}
          </button>
        </>
      ) : streaming ? (
        <span className={cn('inline-flex items-center gap-1.5 rounded-md bg-muted px-3 text-xs text-muted-foreground', compact ? 'h-7' : 'h-8')}>
          <Loader2 size={12} className="animate-spin" />
          {!compact && t('aiMonitor.running')}
        </span>
      ) : (
        <button
          type="button"
          onClick={handleSend}
          disabled={!draft.trim() || sending || detailDisabled}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-3 text-xs font-semibold',
            compact ? 'h-7' : 'h-8',
            !draft.trim() || detailDisabled
              ? 'cursor-not-allowed bg-muted text-muted-foreground/60'
              : 'bg-primary text-primary-foreground hover:bg-primary/90',
          )}
          title={t('aiMonitor.send')}
        >
          <CornerDownLeft size={12} />
          {!compact && t('aiMonitor.send')}
        </button>
      )}
    </div>
  );

  return (
    <div
      className={cn(
        'min-w-0 flex min-h-0 flex-1 flex-col rounded-lg border bg-card text-card-foreground shadow-sm transition-colors',
        streaming ? 'border-emerald-500/40' : 'border-border',
        isActiveSession && !streaming && 'border-primary/30',
      )}
      data-ai-monitor-card={session.id}
      data-ai-opened={aiOpened ? 'true' : 'false'}
    >
      <div className={cn('flex flex-wrap items-start gap-x-3 gap-y-2', compact ? 'px-3 pt-2 pb-1.5' : 'px-4 pt-3 pb-2')}>
        <span
          className={cn(
            'mt-1.5 h-2 w-2 flex-shrink-0 rounded-full',
            streaming && 'bg-emerald-500 animate-pulse',
            !streaming && !preview.hasError && 'bg-muted-foreground/40',
            preview.hasError && 'bg-red-500',
          )}
          aria-hidden
        />
        <div className="min-w-[150px] flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="max-w-full truncate text-sm font-semibold" title={session.title}>
              {session.title || t('aiMonitor.untitledChat')}
            </span>
            <span className="flex-shrink-0 rounded border px-1.5 py-px text-[10px] font-medium text-muted-foreground">
              {agentName.length > AGENT_BADGE_LIMIT ? agentName.slice(0, AGENT_BADGE_LIMIT) + '…' : agentName}
            </span>
            {(isBranch || hasBranches) && (
              <span
                className={cn(
                  'flex-shrink-0 inline-flex items-center gap-0.5 rounded border px-1.5 py-px text-[10px] font-semibold',
                  isBranch
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400',
                )}
                title={isBranch
                  ? `${t('aiMonitor.branchBadge')} · ${session.parentSessionId || ''}`
                  : t('aiMonitor.mainBadge')}
              >
                <GitBranch size={9} />
                {isBranch ? t('aiMonitor.branchBadge') : t('aiMonitor.mainBadge')}
              </span>
            )}
            {aiOpened && (
              <span className="flex-shrink-0 inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-500/10 px-1 py-px text-[9px] font-semibold text-violet-600 dark:text-violet-400">
                <Sparkles size={9} />
                AI
              </span>
            )}
            {streaming && (
              <span className="flex-shrink-0 rounded-full bg-emerald-500/15 px-2 py-px text-[10px] font-semibold text-emerald-600">
                {t('aiMonitor.running')}
              </span>
            )}
            {isSupervisorTarget && (
              <span
                className="flex-shrink-0 inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-px text-[10px] font-semibold text-violet-600"
                title={t('supervisor.title')}
                data-ai-monitor-supervisor-badge="true"
              >
                <ShieldCheck size={9} />
                {t('supervisor.rounds', { done: String(completedRounds), total: String(supervisor.budget.maxRounds) })}
              </span>
            )}
            {disconnected && (
              <span className="flex-shrink-0 rounded-full bg-red-500/15 px-2 py-px text-[10px] font-semibold text-red-600">
                {t('aiMonitor.disconnected')}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate max-w-[50%]" title={scopeLabel}>{scopeLabel || t('aiMonitor.unknownTarget')}</span>
            {/* Supervisor targets show a live 运行时间/允许时间 badge in the
                top-right corner instead of this coarse relative stamp. */}
            {!isSupervisorTarget && (
              <>
                <span aria-hidden>·</span>
                <span>{formatRelativeTime(session.updatedAt, now)}</span>
              </>
            )}
            {!compact && (
              <>
                <span aria-hidden>·</span>
                <span>{t('aiMonitor.messagesCount', { count: String(session.messages.length) })}</span>
              </>
            )}
          </div>
          {(preview.statusText || preview.preview) && (
            <p
              className={cn(
                'mt-2 text-xs leading-relaxed break-all',
                compact ? 'line-clamp-1' : 'line-clamp-2',
                preview.hasError ? 'text-red-500' : 'text-muted-foreground',
              )}
            >
              {preview.statusText
                ? <span className="font-medium text-foreground/80">{preview.statusText} </span>
                : null}
              {preview.preview}
            </p>
          )}
        </div>
        <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-1.5">
          {isSupervisorTarget && supervisor.startedAt && runElapsedMs != null && (
            <span
              className="inline-flex h-7 items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/10 px-2 font-mono text-xs font-semibold text-violet-600"
              title={t('supervisor.runTimeTitle')}
              data-ai-monitor-run-time="true"
            >
              <Clock3 size={11} />
              {formatRunDuration(runElapsedMs)}
              {runAllowedMs != null && <> / {formatRunDuration(runAllowedMs)}</>}
            </span>
          )}
          {streaming && (
            <button
              type="button"
              onClick={() => onStop(session.id)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium hover:bg-accent"
              title={t('aiMonitor.stop')}
            >
              <Square size={11} />
            </button>
          )}
          {disconnected && (
            <button
              type="button"
              onClick={() => onReconnect(session, disconnectedTerminalIds)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-red-500/40 px-2 text-xs font-medium text-red-600 hover:bg-red-500/10"
              title={t('aiMonitor.reconnectHint')}
              data-ai-monitor-reconnect="true"
            >
              <RotateCw size={11} />
              {!compact && t('aiMonitor.reconnect')}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDetail(session)}
            disabled={detailDisabled}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium',
              detailDisabled
                ? 'cursor-not-allowed border-border text-muted-foreground/50'
                : 'border-primary/40 text-primary hover:bg-primary/10',
            )}
            title={detailDisabled ? t('aiMonitor.detailUnavailable') : t('aiMonitor.detail')}
          >
            {t('aiMonitor.detail')}
          </button>
        </div>
      </div>
      {!isSupervisorTarget && (
        <div className={cn('flex flex-wrap items-center gap-2', compact ? 'px-3 pb-2' : 'px-4 pb-3')}>
          {composerRow}
        </div>
      )}
      {/* Conversation detail. Supervisor targets render ONLY the bidirectional
          transcript (raw per-message tool noise is dropped); regular sessions
          keep the recent-message list as their conversation detail. */}
      <div className="flex min-h-0 flex-1 flex-col border-t border-border/60 px-4 py-3" data-ai-monitor-details="true">
        {isSupervisorTarget ? (
          <SupervisorCardConsole supervisor={supervisor} session={session} composerSlot={composerRow} events={transcriptEvents} />
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="font-semibold text-foreground/80">{t('aiMonitor.messageDetails')}</span>
              <span className="font-mono">{session.id.slice(0, 8)}</span>
            </div>
            {recentMessages.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('aiMonitor.noMessages')}</p>
            ) : (
              <div className={cn('min-h-0 space-y-2 overflow-y-auto pr-1', compact ? 'max-h-60' : 'flex-1')}>
                {session.messages.length > recentMessages.length && (
                  <p className="text-center text-[10px] text-muted-foreground">
                    {t('aiMonitor.olderMessages', { count: String(session.messages.length - recentMessages.length) })}
                  </p>
                )}
                {recentMessages.map((message) => (
                  <AIMonitorMessageRow key={message.id} message={message} t={t} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}, (prev, next) => (
  monitorCardDatumEqual(prev.datum, next.datum)
  && prev.isActiveSession === next.isActiveSession
  && prev.compact === next.compact
  && prev.onSend === next.onSend
  && prev.onStop === next.onStop
  && prev.onDetail === next.onDetail
  && prev.onReconnect === next.onReconnect
  && next.now - prev.now < 30_000
));

/** Compact master-list row: status, badges, preview — the detail lives in the right pane. */
const AIMonitorListRow = memo<{ card: MonitorCardDatum; selected: boolean; now: number; onSelect: (sessionId: string) => void; }>(function AIMonitorListRow({
  card,
  selected,
  now,
  onSelect,
}) {
  const { t } = useI18n();
  const { session, streaming, scopeLabel, aiOpened, disconnectedTerminalIds, isBranch, hasBranches } = card;
  const preview = useMemo(() => extractAISessionProgressPreview(session), [session]);

  return (
    <button
      type="button"
      onClick={() => onSelect(session.id)}
      className={cn(
        'w-full rounded-md border px-2.5 py-2 text-left transition-colors',
        selected
          ? 'border-primary/40 bg-primary/5'
          : 'border-transparent hover:border-border hover:bg-accent/40',
      )}
      data-ai-monitor-list-row={session.id}
      data-selected={selected ? 'true' : 'false'}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'h-2 w-2 flex-shrink-0 rounded-full',
            streaming && 'bg-emerald-500 animate-pulse',
            !streaming && !preview.hasError && 'bg-muted-foreground/40',
            preview.hasError && 'bg-red-500',
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={session.title}>
          {session.title || t('aiMonitor.untitledChat')}
        </span>
        {streaming && (
          <span className="flex-shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-px text-[9px] font-semibold text-emerald-600">
            {t('aiMonitor.running')}
          </span>
        )}
        <span className="flex-shrink-0 text-[10px] text-muted-foreground">
          {formatRelativeTime(session.updatedAt, now)}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="max-w-[45%] truncate" title={scopeLabel}>{scopeLabel || t('aiMonitor.unknownTarget')}</span>
        <span aria-hidden>·</span>
        <span>{t('aiMonitor.messagesCount', { count: String(session.messages.length) })}</span>
        {(isBranch || hasBranches) && (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 rounded border px-1 py-px text-[9px] font-semibold',
              isBranch
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400',
            )}
          >
            <GitBranch size={8} />
            {isBranch ? t('aiMonitor.branchBadge') : t('aiMonitor.mainBadge')}
          </span>
        )}
        {aiOpened && (
          <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-500/10 px-1 py-px text-[9px] font-semibold text-violet-600 dark:text-violet-400">
            <Sparkles size={8} />
            AI
          </span>
        )}
        {disconnectedTerminalIds.length > 0 && (
          <span className="rounded-full bg-red-500/15 px-1.5 py-px text-[9px] font-semibold text-red-600">
            {t('aiMonitor.disconnected')}
          </span>
        )}
      </div>
      {(preview.statusText || preview.preview) && (
        <p
          className={cn(
            'mt-1 line-clamp-1 break-all text-[10px]',
            preview.hasError ? 'text-red-500' : 'text-muted-foreground/80',
          )}
        >
          {preview.statusText ? <span className="font-medium text-foreground/70">{preview.statusText} </span> : null}
          {preview.preview}
        </p>
      )}
    </button>
  );
});

const AIMonitorPage: React.FC = () => {
  const { t } = useI18n();
  const { sessions } = useAISessionsStore();
  const streamingSessionIds = useAIStreamingSessionIds();
  const { sessions: terminalSessions, workspaces } = useSessionSnapshot();
  const snapshotActions = useSessionSnapshotActions();
  const terminalSettingsSnapshot = useTerminalSettingsStore();
  const terminalSettingsActions = useTerminalSettingsActions();
  const [runningOnly, setRunningOnly] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Master-detail: left list + right conversation detail of the selected session.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [masterWidth, setMasterWidth] = useState(() => readAIMonitorMasterWidth());
  const [viewPrefs, setViewPrefs] = useState<AIMonitorViewPrefs>(() => readAIMonitorViewPrefs());
  const splitterDragRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);
  const masterWidthRef = useRef(masterWidth);
  masterWidthRef.current = masterWidth;

  const { grouping, sort } = viewPrefs;

  // Persist view preferences so the chosen arrangement survives a reload.
  useEffect(() => {
    writeAIMonitorViewPrefs(viewPrefs);
  }, [viewPrefs]);

  // Keep multiple windows in sync when the same preference is changed elsewhere.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== AI_MONITOR_VIEW_STORAGE_KEY) return;
      setViewPrefs((current) => {
        const next = readAIMonitorViewPrefs();
        return current.layout === next.layout && current.grouping === next.grouping && current.sort === next.sort
          ? current
          : next;
      });
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const autoReconnectEnabled = terminalSettingsSnapshot.terminalSettings.sshAutoReconnectEnabled;

  // Refresh relative timestamps while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const cards = useMemo<MonitorCardDatum[]>(() => {
    const terminalById = new Map(terminalSessions.map((session) => [session.id, session]));
    const workspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    // Branch chats inherit the parent's title verbatim, so without badges the
    // monitor page shows two indistinguishable cards. Compute both directions:
    // which sessions ARE branches, and which sessions HAVE branch children.
    const parentIdsWithBranches = new Set(
      sessions
        .filter((session) => session.kind === 'branch' && session.parentSessionId)
        .map((session) => session.parentSessionId as string),
    );
    const result: MonitorCardDatum[] = [];
    for (const session of sessions) {
      const scope = session.scope;
      if (scope.type === 'global') continue;
      const targetExists = scope.type === 'workspace'
        ? (!!scope.targetId && workspaceIds.has(scope.targetId))
        : (!!scope.targetId && terminalById.has(scope.targetId));
      if (!targetExists) continue;
      const streaming = streamingSessionIds.has(session.id) || isAIChatSessionStreaming(session.id);
      const targetLabel = resolveAISessionTargetLabel(
        session,
        terminalSessions,
        workspaces,
      );
      const jump = resolveAISessionJumpTarget(session, terminalSessions);
      const owningTerminals = scope.type === 'workspace'
        ? terminalSessions.filter((terminal) => terminal.workspaceId === scope.targetId)
        : [terminalById.get(scope.targetId ?? '')].filter((terminal): terminal is NonNullable<typeof terminal> => !!terminal);
      result.push({
        session,
        streaming,
        scopeLabel: targetLabel.label,
        jumpUnavailable: jump.unavailable,
        aiOpened: owningTerminals.some((terminal) => terminal.origin === 'ai'),
        disconnectedTerminalIds: owningTerminals
          .filter((terminal) => terminal.status === 'disconnected')
          .map((terminal) => terminal.id),
        hasError: extractAISessionProgressPreview(session).hasError,
        isBranch: session.kind === 'branch',
        hasBranches: parentIdsWithBranches.has(session.id),
      });
    }
    return result;
  }, [sessions, streamingSessionIds, terminalSessions, workspaces]);

  const visibleCards = useMemo(
    () => (runningOnly ? cards.filter((card) => card.streaming) : cards),
    [cards, runningOnly],
  );

  const sortedCards = useMemo(
    () => sortAIMonitorCards(visibleCards, sort),
    [visibleCards, sort],
  );

  const groupLabels = useMemo<AIMonitorGroupLabels>(() => ({
    sourceAi: t('aiMonitor.groupAi'),
    sourceManual: t('aiMonitor.groupManual'),
    statusRunning: t('aiMonitor.boardRunning'),
    statusAttention: t('aiMonitor.boardAttention'),
    statusIdle: t('aiMonitor.boardIdle'),
    unknownTarget: t('aiMonitor.unknownTarget'),
  }), [t]);

  const groups = useMemo(
    () => groupAIMonitorCards(sortedCards, grouping, 'single', groupLabels),
    [sortedCards, grouping, groupLabels],
  );

  const runningCount = useMemo(
    () => cards.reduce((count, card) => count + (card.streaming ? 1 : 0), 0),
    [cards],
  );

  // Selection follows the list; falls back to the first visible card.
  const selectedDatum = useMemo(
    () => sortedCards.find((card) => card.session.id === selectedId) ?? sortedCards[0] ?? null,
    [sortedCards, selectedId],
  );

  const handleViewPref = useCallback((patch: Partial<AIMonitorViewPrefs>) => {
    setViewPrefs((current) => {
      const next = normalizeAIMonitorViewPrefs({ ...current, ...patch });
      return current.layout === next.layout && current.grouping === next.grouping && current.sort === next.sort
        ? current
        : next;
    });
  }, []);

  // Draggable master/detail splitter. Track pointer events on window instead of
  // relying on pointer capture: Electron can deliver capture-loss while the
  // narrow separator is being resized/re-rendered.
  const [splitterDragging, setSplitterDragging] = useState(false);
  const handleSplitterPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitterDragRef.current = {
      startX: event.clientX,
      startWidth: masterWidthRef.current,
      pointerId: event.pointerId,
    };
    setSplitterDragging(true);
  }, []);

  useEffect(() => {
    if (!splitterDragging) return;
    const onMove = (event: PointerEvent) => {
      const drag = splitterDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      const nextWidth = clampAIMonitorMasterWidth(drag.startWidth + (event.clientX - drag.startX));
      masterWidthRef.current = nextWidth;
      setMasterWidth(nextWidth);
    };
    const finish = (event: PointerEvent) => {
      const drag = splitterDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      splitterDragRef.current = null;
      setSplitterDragging(false);
      writeAIMonitorMasterWidth(masterWidthRef.current);
    };
    const cancel = (event: PointerEvent) => finish(event);
    window.addEventListener('pointermove', onMove, { capture: true, passive: false });
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', cancel, true);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', cancel, true);
    };
  }, [splitterDragging]);

  const handleSplitterLostCapture = useCallback(() => {
    // No pointer capture is requested; this is retained as a defensive guard
    // for browser-level capture changes from other controls.
    if (!splitterDragRef.current) setSplitterDragging(false);
  }, []);

  const handleSplitterDoubleClick = useCallback(() => {
    splitterDragRef.current = null;
    masterWidthRef.current = AI_MONITOR_MASTER_DEFAULT_WIDTH;
    setSplitterDragging(false);
    setMasterWidth(AI_MONITOR_MASTER_DEFAULT_WIDTH);
    writeAIMonitorMasterWidth(AI_MONITOR_MASTER_DEFAULT_WIDTH);
  }, []);

  const handleToggleAutoReconnect = useCallback(() => {
    terminalSettingsActions?.updateTerminalSetting('sshAutoReconnectEnabled', !autoReconnectEnabled);
  }, [autoReconnectEnabled, terminalSettingsActions]);

  const handleReconnect = useCallback((_session: AISession, terminalIds: readonly string[]) => {
    if (terminalIds.length === 0) return;
    terminalIds.forEach((id) => terminalReconnectRegistry.request(id));
    toast.success(t('aiMonitor.reconnectStarted'));
  }, [t]);

  const handleSend = useCallback(async (sessionId: string, text: string) => {
    const coordinator = getAIMonitorCoordinator();
    if (!coordinator) {
      toast.error(t('aiMonitor.sendUnavailable'));
      return;
    }
    const { ok, reason } = await coordinator.send(sessionId, text);
    if (!ok) {
      const messages: Record<AIMonitorSendFailureReason, string> = {
        empty: t('aiMonitor.sendPlaceholder'),
        'no-session': t('aiMonitor.sendNoSession'),
        streaming: t('aiMonitor.running'),
        'global-scope': t('aiMonitor.detailUnavailable'),
        'no-agent': t('aiMonitor.sendNoAgent'),
        'no-provider': t('aiMonitor.sendNoProvider'),
        'no-model': t('aiMonitor.sendNoModel'),
      };
      toast.error(messages[reason] || t('aiMonitor.sendFailed'));
    }
  }, [t]);

  const handleStop = useCallback((sessionId: string) => {
    getAIMonitorCoordinator()?.stop(sessionId);
  }, []);

  const handleDetail = useCallback((session: AISession) => {
    const coordinator = getAIMonitorCoordinator();
    coordinator?.focusSession(session.id);
    const jump = resolveAISessionJumpTarget(session, terminalSessions);
    if (!jump.tabId) return;
    if (jump.focusSessionId) {
      snapshotActions?.setWorkspaceFocusedSession(jump.tabId, jump.focusSessionId);
    }
    snapshotActions?.setActiveTabId(jump.tabId);
    // Ask the terminal layer to open the AI side panel for that tab once it
    // becomes active (TerminalLayer listens for this event).
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('netcatty:open-ai-panel', { detail: { tabId: jump.tabId } }));
    }, 60);
  }, [snapshotActions, terminalSessions]);

  const renderRow = useCallback((card: MonitorCardDatum) => (
    <AIMonitorListRow
      key={card.session.id}
      card={card}
      selected={selectedDatum?.session.id === card.session.id}
      now={now}
      onSelect={setSelectedId}
    />
  ), [now, selectedDatum?.session.id]);

  return (
    <div className="absolute inset-0 flex flex-col bg-background">
      <div className="flex items-center justify-between border-b px-6 py-4">
        <div className="flex items-center gap-3">
          <Activity size={18} className="text-primary" />
          <div>
            <h1 className="text-base font-semibold">{t('aiMonitor.title')}</h1>
            <p className="text-xs text-muted-foreground">{t('aiMonitor.subtitle')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {runningCount > 0 && (
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-600">
              {t('aiMonitor.runningCount', { count: String(runningCount) })}
            </span>
          )}
          <button
            type="button"
            onClick={handleToggleAutoReconnect}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
              autoReconnectEnabled
                ? 'border-primary/45 bg-primary/10 text-primary'
                : 'border-border text-muted-foreground hover:bg-accent/15',
            )}
            title={t('aiMonitor.autoReconnectHint')}
            aria-pressed={autoReconnectEnabled}
            data-ai-monitor-auto-reconnect={autoReconnectEnabled ? 'on' : 'off'}
          >
            <PlugZap size={12} />
            {t('aiMonitor.autoReconnect')}
            <span className="text-[10px] opacity-70">{autoReconnectEnabled ? t('aiMonitor.on') : t('aiMonitor.off')}</span>
          </button>
          {visibleCards.length > 0 && (
            <div className="flex overflow-hidden rounded-md border border-border text-xs">
              <button
                type="button"
                onClick={() => setRunningOnly(false)}
                className={cn('px-2.5 py-1 font-medium', !runningOnly ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/15')}
              >
                {t('aiMonitor.filterAll')}
              </button>
              <button
                type="button"
                onClick={() => setRunningOnly(true)}
                className={cn('px-2.5 py-1 font-medium', runningOnly ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/15')}
              >
                {t('aiMonitor.filterRunning')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Arrangement toolbar — grouping / sort (persisted view preferences). */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/20 px-6 py-2" data-ai-monitor-layout-toolbar="true">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('aiMonitor.grouping')}
          <select
            value={grouping}
            onChange={(event) => handleViewPref({ grouping: event.target.value as AIMonitorGrouping })}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary/50"
            title={t('aiMonitor.grouping')}
            data-ai-monitor-grouping={grouping}
          >
            {GROUPING_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('aiMonitor.sortBy')}
          <select
            value={sort}
            onChange={(event) => handleViewPref({ sort: event.target.value as AIMonitorSort })}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary/50"
            data-ai-monitor-sort={sort}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
            ))}
          </select>
        </label>
        <span className="ml-auto text-xs text-muted-foreground">
          {t('aiMonitor.cardCount', { count: String(visibleCards.length) })}
        </span>
      </div>

      {/* Master-detail body: left session list + draggable splitter + right detail */}
      <div className="flex min-h-0 flex-1 overflow-hidden" data-ai-monitor-master-detail="true">
        {/* Left — session list */}
        <div
          className="flex min-h-0 shrink-0 flex-col gap-2 overflow-y-auto px-3 py-3"
          style={{ width: masterWidth, minWidth: AI_MONITOR_MASTER_MIN_WIDTH, maxWidth: AI_MONITOR_MASTER_MAX_WIDTH }}
          data-ai-monitor-session-list="true"
        >
          {visibleCards.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
              <Activity size={28} className="text-muted-foreground/40" />
              <p className="text-sm font-medium text-muted-foreground">
                {runningOnly ? t('aiMonitor.emptyRunning') : t('aiMonitor.empty')}
              </p>
              {!runningOnly && (
                <p className="max-w-[240px] text-xs text-muted-foreground/80">{t('aiMonitor.emptyHint')}</p>
              )}
            </div>
          ) : (
            groups.map((group) => {
              const showHeader = !!group.label && !(group.id === 'manual' && groups.length === 1);
              return (
                <section key={group.id} data-ai-monitor-group={group.id}>
                  {showHeader && (
                    <div className={cn('mb-1 flex items-center gap-1.5 px-1 pt-1 text-[11px] font-semibold', GROUP_TONE_TEXT[group.tone])}>
                      {group.id === 'ai' && <Sparkles size={11} />}
                      {group.id !== 'ai' && group.id !== 'manual' && (
                        <span className={cn('h-2 w-2 rounded-full', GROUP_TONE_DOT[group.tone])} aria-hidden />
                      )}
                      {group.label}
                      <span className="text-muted-foreground">({group.cards.length})</span>
                    </div>
                  )}
                  <div className="flex flex-col gap-1">{group.cards.map(renderRow)}</div>
                </section>
              );
            })
          )}
        </div>

        {/* Draggable splitter (double-click resets). The grab zone (first child)
            reaches ±12px into the list/detail padding so the whole gap strip is
            grabbable; the bar + grip dots make the handle unmistakable. */}
        <div
          role="separator"
          aria-orientation="vertical"
          className="group relative z-10 w-2 flex-shrink-0 cursor-col-resize touch-none"
          onPointerDown={handleSplitterPointerDown}
          onLostPointerCapture={handleSplitterLostCapture}
          onDoubleClick={handleSplitterDoubleClick}
          title={t('aiMonitor.splitterHint')}
          data-ai-monitor-splitter="true"
          data-ai-monitor-splitter-dragging={splitterDragging ? 'true' : 'false'}
        >
          {/* Expanded invisible hit zone over the neighbouring padding. */}
          <div className={cn('absolute inset-y-0 -left-3 -right-3', splitterDragging && 'select-none')} />
          {/* Vertical bar — 2px by default so it reads as a handle, not a border. */}
          <div
            className={cn(
              'pointer-events-none absolute inset-y-2 left-1/2 -translate-x-1/2 rounded-full transition-[width,background-color] duration-150',
              splitterDragging
                ? 'w-1.5 bg-primary/70'
                : 'w-0.5 bg-border group-hover:w-1.5 group-hover:bg-primary/50',
            )}
          />
          {/* Grip dots — appear on hover to invite dragging. */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <span className="h-1 w-1 rounded-full bg-primary/60" />
            <span className="h-1 w-1 rounded-full bg-primary/60" />
            <span className="h-1 w-1 rounded-full bg-primary/60" />
          </div>
        </div>

        {/* Right — conversation detail of the selected session. Fills the full
            height; text width follows the draggable splitter (no max-width cap). */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 py-3" data-ai-monitor-detail-pane="true">
          {selectedDatum ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <AIMonitorCard
                datum={selectedDatum}
                isActiveSession
                compact={false}
                now={now}
                onSend={handleSend}
                onStop={handleStop}
                onDetail={handleDetail}
                onReconnect={handleReconnect}
              />
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <Activity size={28} className="text-muted-foreground/40" />
              <p className="text-sm font-medium text-muted-foreground">{t('aiMonitor.selectSession')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AIMonitorPage;
