import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AiAssistantMode } from '../../application/state/supervisorLayoutPrefs';
import type { SmartPhase } from '../../application/ai/taskRouter';
import { getAgentMentionLabel } from '../../application/ai/taskRouter';
import type { HostCollabConfig } from '../../infrastructure/ai/hostCollab';
import type { SquadProposal } from '../../application/ai/squadProposal';

import { AgentIdIconBadge } from './AgentIconBadge';

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * 🧠 执行前确认卡：显示拟使用的模式、原因与调用的 Agent / 任务分配情况，
 * 用户可改选模式后确认执行。智能路由（smart）与手动选模式共用。
 * 多阶段计划（phases.length > 1）时显示阶段列表，可按计划组合执行。
 */

export interface ModeConfirmCardProps {
  t: Translate;
  /** The task text about to be dispatched. */
  text: string;
  /** Mode proposed by the router (smart) or picked manually. */
  proposedMode: AiAssistantMode;
  /** Multi-phase pipeline plan from planTaskPhases (smart mode only). */
  phases?: SmartPhase[];
  /** `smart` shows the routing reason; `manual` shows a plain note. */
  source: 'smart' | 'manual';
  /** Agent explicitly designated with @mention (smart mode) — shown as 🎯. */
  specifiedAgentId?: string;
  agentOptions: Array<{ id: string; name: string; builtin: boolean }>;
  collabConfig: HostCollabConfig;
  /** 🧠 Smart mode: lead agent's executor/mode proposal (null while loading). */
  proposal?: SquadProposal | null;
  proposalLoading?: boolean;
  /** Second arg carries the phase plan when the user confirms a multi-phase run. */
  onConfirm: (mode: AiAssistantMode, phases?: SmartPhase[]) => void;
  onCancel: () => void;
}

const MODE_META: Record<AiAssistantMode, { emoji: string; labelKey: string }> = {
  smart: { emoji: '🧠', labelKey: 'supervisor.side.modeSmart' },
  auto: { emoji: '👁️', labelKey: 'supervisor.side.modeAuto' },
  supervisor: { emoji: '🚀', labelKey: 'supervisor.side.modeSupervisor' },
  collab: { emoji: '🤝', labelKey: 'supervisor.side.modeCollab' },
};

/** Colored emoji per agent family removed: official brand icons via AgentIdIconBadge. */

export const ModeConfirmCard: React.FC<ModeConfirmCardProps> = ({
  t,
  text,
  proposedMode,
  phases,
  source,
  specifiedAgentId,
  agentOptions,
  collabConfig,
  proposal,
  proposalLoading,
  onConfirm,
  onCancel,
}) => {
  const [mode, setMode] = useState<AiAssistantMode>(proposedMode);
  const [followPhases, setFollowPhases] = useState(!!phases && phases.length > 1);
  const agentNameOf = (id: string) => agentOptions.find((option) => option.id === id)?.name || id;
  const reasonKey = source === 'manual'
    ? 'smartReason.manual'
    : mode === 'collab' ? 'smartReason.parallel' : mode === 'supervisor' ? 'smartReason.sequential' : 'smartReason.simple';

  const executors = collabConfig.executorAgentIds.filter((id) => agentOptions.some((option) => option.id === id));
  const host = collabConfig.hostAgentId && agentOptions.some((option) => option.id === collabConfig.hostAgentId)
    ? collabConfig.hostAgentId
    : '';
  const specifiedValid = !!specifiedAgentId && agentOptions.some((option) => option.id === specifiedAgentId);
  const specifiedOption = agentOptions.find((option) => option.id === specifiedAgentId);
  const specifiedLabel = specifiedOption ? getAgentMentionLabel(specifiedOption) : (specifiedAgentId ?? '');

  const usePlan = !!phases && phases.length > 1 && followPhases;
  const confirmRun = useCallback(() => {
    onConfirm(mode, usePlan ? phases : undefined);
  }, [mode, onConfirm, phases, usePlan]);

  // 卡片弹出后先聚焦主按钮：用户「按回车直接确认执行」不必再找鼠标
  // （2026-12-08 用户要求：点回车直接发送/执行）。
  const runButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    runButtonRef.current?.focus();
  }, []);

  // Enter 直接确认：卡片没有输入框，回车语义唯一。挂在 window 捕获阶段，
  // 这样即使焦点仍留在原来的 composer 上（不冒泡到卡片）也能命中；Esc 取消。
  // 用 nativeEvent.isComposing 挡住中文输入法选词回车。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
        event.preventDefault();
        event.stopPropagation();
        confirmRun();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmRun, onCancel]);

  return (
    <div
      data-ai-mode-confirm="true"
      className="absolute inset-0 z-40 flex items-center justify-center bg-background/70 px-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-background p-4 shadow-lg">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">🧠 {t('smartCard.title')}</div>
          <button
            type="button"
            data-ai-mode-confirm-cancel="true"
            onClick={onCancel}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            title={t('smartCard.cancel')}
          >
            <X size={14} />
          </button>
        </div>
        <div className="mt-2 line-clamp-3 rounded-lg bg-muted/60 px-2.5 py-2 text-xs text-muted-foreground" data-ai-mode-confirm-task="true">
          {text}
        </div>
        <div className="mt-3 text-xs font-medium text-muted-foreground">{t('smartCard.modeLabel')}</div>
        <div className="mt-1.5 flex flex-wrap gap-1.5" data-ai-mode-confirm-modes="true">
          {(Object.keys(MODE_META) as AiAssistantMode[]).map((candidate) => (
            <button
              key={candidate}
              type="button"
              data-ai-mode-confirm-option={candidate}
              onClick={() => { setMode(candidate); setFollowPhases(false); }}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === candidate ? 'bg-primary/10 text-primary' : 'border border-border text-muted-foreground hover:bg-muted'
              }`}
            >
              {MODE_META[candidate].emoji} {t(MODE_META[candidate].labelKey)}
            </button>
          ))}
        </div>
        <div className="mt-2 text-xs text-muted-foreground" data-ai-mode-confirm-reason="true">
          {t(reasonKey)}
        </div>
        {specifiedValid && (
          <div
            className="mt-2 flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-2 py-1.5 text-xs text-primary"
            data-ai-mode-confirm-specified-agent={specifiedAgentId}
          >
            <span className="shrink-0">🎯</span>
            <span className="shrink-0 font-medium">{t('smartCard.specifiedAgent')}:</span>
            <span className="min-w-0 flex-1 truncate inline-flex items-center gap-1">
              <AgentIdIconBadge agentId={specifiedAgentId!} name={specifiedOption?.name} className="shrink-0 opacity-90" />
              <span>@{specifiedLabel}</span>
            </span>
          </div>
        )}
        {(proposalLoading || proposal) && (
          <div
            className="mt-3 rounded-lg border border-primary/35 bg-primary/5 p-2"
            data-ai-mode-confirm-proposal={proposal?.source ?? 'loading'}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
              <span>🧭</span>
              <span>{t('smartCard.proposalTitle')}</span>
              {proposal && proposal.source === 'local' && (
                <span className="text-[10px] font-normal text-muted-foreground">({t('smartCard.proposalLocal')})</span>
              )}
            </div>
            {proposalLoading ? (
              <div className="mt-1.5 text-[11px] text-muted-foreground" data-ai-mode-confirm-proposal-loading="true">
                {t('smartCard.proposalLoading')}
              </div>
            ) : proposal ? (
              <>
                <div className="mt-1.5 flex flex-wrap gap-1" data-ai-mode-confirm-proposal-agents="true">
                  {proposal.executorAgentIds.map((id) => (
                    <span
                      key={id}
                      className="rounded-full border border-primary/30 bg-background/70 px-2 py-0.5 text-[11px] text-foreground/85"
                    >
                    <span className="inline-flex items-center gap-1">
                      <AgentIdIconBadge agentId={id} name={agentNameOf(id)} className="shrink-0 opacity-90" />
                      <span>{agentNameOf(id)}</span>
                    </span>
                    </span>
                  ))}
                </div>
                <div
                  className="mt-1.5 text-[11px] text-muted-foreground"
                  data-ai-mode-confirm-proposal-mode={proposal.parallel ? 'on' : 'off'}
                >
                  ⚙️ {t('smartCard.proposalMode')}: {proposal.parallel
                    ? t('collab.console.parallelOn')
                    : t('collab.console.parallelOff')}
                </div>
                <div className="mt-1 text-[11px] leading-snug text-muted-foreground">{proposal.reason}</div>
              </>
            ) : null}
          </div>
        )}
        {phases && phases.length > 1 && (
          <div className="mt-3" data-ai-mode-confirm-phases="true">
            <div className="text-xs font-medium text-muted-foreground">{t('smartCard.phasesTitle')}</div>
            <div className="mt-1.5 space-y-1.5">
              {phases.map((phase, index) => (
                <div
                  key={`${phase.mode}-${index}`}
                  data-ai-mode-confirm-phase={String(index + 1)}
                  data-ai-mode-confirm-phase-mode={phase.mode}
                  className={`flex items-start gap-1.5 rounded-lg border px-2 py-1.5 text-xs ${
                    followPhases ? 'border-primary/40 bg-primary/5' : 'border-border opacity-60'
                  }`}
                >
                  <span className="shrink-0 font-semibold text-muted-foreground">{index + 1}.</span>
                  <span className="shrink-0">{MODE_META[phase.mode].emoji}</span>
                  <span className="min-w-0 flex-1 break-words">{phase.goal}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="mt-3 text-xs font-medium text-muted-foreground">{t('smartCard.agentsLabel')}</div>
        <div className="mt-1.5 space-y-1 text-xs" data-ai-mode-confirm-agents="true">
          {mode === 'collab' ? (
            <>
              <div>🧭 {t('collab.console.hostLabel')}: {host ? agentNameOf(host) : t('aiWorkbench.squadEmptyHost')}</div>
              <div>
                🤝 {t('smartCard.executorsLabel')}: {executors.length > 0
                  ? executors.map((id) => agentNameOf(id)).join('、')
                  : t('aiWorkbench.squadEmptyExecutors')}
                {executors.length > 0 && ` · ${collabConfig.parallel ? t('collab.console.parallelOn') : t('collab.console.parallelOff')} · ${t('aiWorkbench.squadRoundsCount', { count: String(collabConfig.maxRounds) })}`}
              </div>
            </>
          ) : mode === 'supervisor' ? (
            <div>🚀 {t('smartCard.supervisorPlan')}: {t('smartCard.supervisorPlanDesc')}</div>
          ) : (
            <div>👁️ {t('smartCard.simplePlan')}</div>
          )}
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          <span className="mr-auto text-[10.5px] text-muted-foreground">⏎ 回车直接执行 · Esc 取消</span>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground/70 hover:bg-muted"
          >
            {t('smartCard.cancel')}
          </button>
          {/* 主操作按钮：原来的 bg-primary 深蓝与卡片/背景区分度不足，用户看不清。
              改为渐变色实心 + 阴影 + 白色文字，与卡片任何底色都能拉开对比。 */}
          <button
            ref={runButtonRef}
            type="button"
            data-ai-mode-confirm-run="true"
            onClick={confirmRun}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#FFB020] to-[#F97316] px-4 py-1.5 text-xs font-semibold text-white shadow-sm shadow-orange-500/30 ring-1 ring-inset ring-white/25 transition hover:from-[#FFA000] hover:to-[#EA580C] hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-[#F97316] active:scale-[0.98]"
          >
            {usePlan ? t('smartCard.runPhases') : t('smartCard.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ModeConfirmCard;
