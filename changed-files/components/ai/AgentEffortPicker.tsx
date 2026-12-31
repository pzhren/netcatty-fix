/**
 * AgentEffortPicker — reasoning-effort dropdown paired with AgentModelPicker.
 *
 * 2026-12-26: effort used to be encoded into the model id (`<id>/<effort>`),
 * so changing effort meant re-picking a model and "apply host model to all"
 * copied effort across incompatible agents. Effort now lives in its own
 * per-agent setting; this dropdown is the second half of the two-dropdown UI.
 */
import React from 'react';
import { effortLevelsForModel, writeAgentEffort, type AgentEffortPreset } from '../../infrastructure/ai/agentEffortPrefs';

export interface AgentEffortPickerProps {
  agentId: string;
  modelId: string;
  /** Preset pool used to infer valid effort levels for the selected model. */
  presets: ReadonlyArray<AgentEffortPreset>;
  /** Currently stored independent effort ('' = inherit CLI default). */
  current: string;
  onChange: (effort: string) => void;
  defaultLabel: string;
  className?: string;
  title?: string;
  ariaLabel?: string;
}

const EFFORT_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};

export const AgentEffortPicker: React.FC<AgentEffortPickerProps> = ({
  agentId,
  modelId,
  presets,
  current,
  onChange,
  defaultLabel,
  className,
  title,
  ariaLabel,
}) => {
  const levels = effortLevelsForModel(presets, modelId);
  const options = current && !levels.includes(current) ? [current, ...levels] : levels;
  return (
    <select
      value={current}
      onChange={(event) => {
        writeAgentEffort(agentId, event.target.value);
        onChange(event.target.value);
      }}
      className={className}
      title={title}
      aria-label={ariaLabel}
      data-agent-effort-select={agentId}
    >
      <option value="">{defaultLabel}</option>
      {options.map((level) => (
        <option key={level} value={level}>{EFFORT_LABELS[level] || level}</option>
      ))}
    </select>
  );
};
