/**
 * AgentModelPicker — one model row's dropdown.
 *
 * A gateway-fed install can expose several hundred models per agent. Rendering
 * those in a native `<select>` is unusable (no search, huge scroll), so small
 * lists keep the plain select and large ones switch to the searchable
 * Combobox. Both variants expose the same `data-*` select hook so existing
 * diagnostics keep working regardless of which branch renders.
 */
import React from 'react';
import { Combobox } from '../ui/combobox';
import { cn } from '../../lib/utils';
import { buildModelOptions, DEFAULT_MODEL_VALUE, modelDisplayLabel } from './modelPickerOptions';

/** Above this many presets a plain select becomes hard to navigate. */
export const SEARCHABLE_MODEL_THRESHOLD = 30;

interface AgentModelPickerProps {
  /**
   * Preset pool for this agent (after built-in + gateway merge). Kept minimal
   * so both the full `AgentModelPreset` list and lighter local `{id,name}`
   * shapes (e.g. the welcome config panel) satisfy it.
   */
  presets: ReadonlyArray<{ id: string; name?: string }>;
  current: string;
  onChange: (value: string) => void;
  defaultLabel: string;
  emptyText: string;
  ariaLabel?: string;
  /** Diagnostic hook, e.g. `data-agent-model-select={agentId}`. */
  dataAttrName: 'data-agent-model-select' | 'data-model-config-select' | 'data-squad-host-model-select';
  dataId: string;
  className?: string;
  title?: string;
}

export const AgentModelPicker: React.FC<AgentModelPickerProps> = ({
  presets,
  current,
  onChange,
  defaultLabel,
  emptyText,
  ariaLabel,
  dataAttrName,
  dataId,
  className,
  title,
}) => {
  const hasCurrentOption = !!current && presets.some((preset) => preset.id === current);
  const searchable = presets.length > SEARCHABLE_MODEL_THRESHOLD;

  if (!searchable) {
    return (
      <select
        value={current}
        onChange={(event) => onChange(event.target.value)}
        className={className}
        title={title}
        aria-label={ariaLabel}
        {...{ [dataAttrName]: dataId }}
      >
        <option value={DEFAULT_MODEL_VALUE}>{defaultLabel}</option>
        {current && !hasCurrentOption && <option value={current}>{modelDisplayLabel(current, presets)}</option>}
        {presets.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.name && preset.name !== preset.id ? `${preset.name} · ${preset.id}` : preset.id}
          </option>
        ))}
      </select>
    );
  }

  return (
    <Combobox
      options={buildModelOptions(current, hasCurrentOption, presets, defaultLabel)}
      value={current || DEFAULT_MODEL_VALUE}
      onValueChange={onChange}
      placeholder={defaultLabel}
      emptyText={emptyText}
      clearable={false}
      compact
      fitContentWidth
      // `className` is the trigger style (same contract as the native <select>
      // branch above). Passing it as Combobox's `className` leaks it onto the
      // PopoverContent portal — e.g. callers' `bg-transparent` overrides
      // `bg-popover` and makes the dropdown background transparent.
      triggerClassName={cn(className, 'h-[22px] px-1.5 text-[10.5px]')}
      ariaLabel={ariaLabel}
      dataAttributes={{ [dataAttrName]: dataId }}
    />
  );
};
