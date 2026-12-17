import React from 'react';
import { useI18n } from '../../../../application/i18n/I18nProvider';
import type { ManagedAgentKey } from '../../../../infrastructure/ai/managedAgents';

interface AgentEnabledToggleProps {
  agentKey: ManagedAgentKey;
  enabled: boolean;
  /** Latest detection result — an undetected CLI cannot be switched on. */
  detected: boolean;
  onToggle: (enabled: boolean) => void;
}

/** Settings header switch: enable/disable one detected CLI agent. */
const AgentEnabledToggle: React.FC<AgentEnabledToggleProps> = ({
  agentKey,
  enabled,
  detected,
  onToggle,
}) => {
  const { t } = useI18n();
  const disabled = !detected && !enabled;
  const title = disabled
    ? t('ai.agentEnableDetectFirst')
    : enabled ? t('ai.agentDisableHint') : t('ai.agentEnableHint');
  return (
    <div className="flex shrink-0 items-center gap-1.5" title={title}>
      <span className={`text-[11px] ${enabled ? 'text-primary' : 'text-muted-foreground'}`}>
        {enabled ? t('ai.agentEnabled') : t('ai.agentDisabled')}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={t('ai.agentEnableSwitch')}
        disabled={disabled}
        data-ai-agent-enabled-toggle={agentKey}
        data-ai-agent-enabled-state={enabled ? 'on' : 'off'}
        onClick={() => onToggle(!enabled)}
        className={`relative h-4 w-7 shrink-0 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
          enabled ? 'border-primary bg-primary' : 'border-border bg-muted'
        } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
      >
        <span
          className={`absolute top-[1px] h-3 w-3 rounded-full bg-background shadow transition-all ${
            enabled ? 'left-[13px]' : 'left-[1px]'
          }`}
        />
      </button>
    </div>
  );
};

export default React.memo(AgentEnabledToggle);
