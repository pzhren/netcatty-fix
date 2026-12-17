import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import {
  supervisorRunHistoryStore,
  useSupervisorRunHistory,
} from '../../application/state/supervisorSessionStore';
import type {
  SupervisorRunRecord,
  SupervisorRunSummary,
  SupervisorStatus,
} from '../../infrastructure/ai/supervisorTypes';
import { cn } from '../../lib/utils';
import { ScrollArea } from '../ui/scroll-area';
import { SupervisorTranscript } from './SupervisorTranscript';

/**
 * Supervisor run history drawer.
 *
 * The supervisor console owns a single live transcript, so "新建会话/清空记录"
 * moves the previous run into the archived list kept by the main process. This
 * drawer shows those archived runs separately from the normal chat session
 * history, and renders each one read-only.
 */

interface SupervisorRunHistoryDrawerProps {
  onClose: () => void;
}

const STATUS_TONE: Record<SupervisorStatus, string> = {
  idle: 'bg-muted-foreground/40 text-muted-foreground',
  running: 'bg-emerald-500 text-emerald-600 dark:text-emerald-400',
  stopped: 'bg-amber-500 text-amber-600 dark:text-amber-400',
  completed: 'bg-sky-500 text-sky-600 dark:text-sky-400',
  budget_exhausted: 'bg-amber-500 text-amber-600 dark:text-amber-400',
  stalled: 'bg-rose-500 text-rose-600 dark:text-rose-400',
  error_loop: 'bg-rose-500 text-rose-600 dark:text-rose-400',
};

/** Status = colour dot + same-coloured text (no tinted pills in chrome). */
const SupervisorStatusBadge: React.FC<{ status: SupervisorStatus; label: string }> = ({ status, label }) => {
  const tone = STATUS_TONE[status];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', tone.split(' ')[0])} />
      <span className={cn(tone.split(' ').slice(1).join(' '))}>{label}</span>
    </span>
  );
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatArchivedAt(timestamp: number | null): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function runTitle(run: { goal: string; targetLabel: string }, untitled: string): string {
  return run.goal || run.targetLabel || untitled;
}

export const SupervisorRunHistoryDrawer: React.FC<SupervisorRunHistoryDrawerProps> = ({ onClose }) => {
  const { t } = useI18n();
  const runs = useSupervisorRunHistory();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SupervisorRunRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await supervisorRunHistoryStore.refresh();
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openRun = useCallback(async (id: string) => {
    setSelectedId(id);
    setLoadingDetail(true);
    try {
      const run = await supervisorRunHistoryStore.getRun(id);
      setDetail(run);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
  }, []);

  if (selectedId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-supervisor-run-detail={selectedId}>
        <div className="flex shrink-0 items-center justify-between border-b border-border/30 px-3 py-2.5">
          <button
            type="button"
            onClick={closeDetail}
            className="inline-flex items-center gap-1 text-[12px] text-muted-foreground/70 transition-colors hover:text-foreground"
          >
            <ArrowLeft size={13} />
            {t('supervisor.side.runHistoryBack')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-[12px] text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          >
            <X size={14} />
          </button>
        </div>
        {loadingDetail ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-muted-foreground/60">
            <Loader2 size={13} className="animate-spin" />
            {t('supervisor.side.runHistoryLoading')}
          </div>
        ) : detail ? (
          <>
            <div className="shrink-0 space-y-1 border-b border-border/20 px-4 py-2.5 text-[11px] text-muted-foreground" data-supervisor-run-meta="true">
              <div className="flex items-center gap-1.5 text-[12px] text-foreground/75">
                <ShieldCheck size={12} className="text-violet-500" />
                <span className="truncate">{runTitle(detail, t('supervisor.side.runHistoryUntitled'))}</span>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                <span>{t('supervisor.side.runHistoryArchivedAt')} {formatArchivedAt(detail.archivedAt)}</span>
                <SupervisorStatusBadge status={detail.status} label={t(`supervisor.status.${detail.status}`)} />
                <span>{detail.rounds.length} {t('supervisor.side.roundsUnit')}</span>
                {detail.targetLabel && <span className="truncate">{detail.targetLabel}</span>}
              </div>
              <div className="text-[10px] text-muted-foreground/60">{t('supervisor.side.runHistoryReadOnly')}</div>
            </div>
            <SupervisorTranscript
              events={detail.events}
              t={t}
              emptyTitle={t('supervisor.noEvents')}
              emptyHint={t('supervisor.noEventsHint')}
              dense
            />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] text-muted-foreground/60">
            {t('supervisor.side.runHistoryMissing')}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-supervisor-run-history="true">
      <div className="flex shrink-0 items-center justify-between border-b border-border/30 px-4 py-2.5">
        <span className="text-[13px] font-medium text-foreground/80">{t('supervisor.side.runHistory')}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="text-muted-foreground/50 transition-colors hover:text-muted-foreground disabled:opacity-50"
            data-supervisor-run-history-refresh="true"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-[12px] text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          >
            <X size={14} />
          </button>
        </div>
      </div>
      <ScrollArea className="flex-1">
        <div className="px-3 py-1">
          {runs.length === 0 ? (
            <div className="px-3 py-12 text-center">
              <p className="text-[13px] text-muted-foreground/40">{t('supervisor.side.runHistoryEmpty')}</p>
              <p className="mt-1 text-[11px] text-muted-foreground/30">{t('supervisor.side.runHistoryEmptyHint')}</p>
            </div>
          ) : (
            runs.map((run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => void openRun(run.id)}
                className="group flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent/60"
                data-supervisor-run-row={run.id}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-[13px] text-foreground/75 group-hover:text-foreground">
                    {runTitle(run, t('supervisor.side.runHistoryUntitled'))}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground/40">{formatArchivedAt(run.archivedAt)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 text-[10px] text-muted-foreground/45">
                  <SupervisorStatusBadge status={run.status} label={t(`supervisor.status.${run.status}`)} />
                  <span>{run.roundCount} {t('supervisor.side.roundsUnit')}</span>
                  <span>{run.eventCount} {t('supervisor.side.runHistoryEventsUnit')}</span>
                  {run.mode === 'think' && <span>{t('supervisor.side.runHistoryThinkMode')}</span>}
                </div>
              </button>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
};
