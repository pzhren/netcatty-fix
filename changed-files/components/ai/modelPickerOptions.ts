/**
 * Shared option builder for the per-agent model pickers.
 *
 * Since a local gateway (magpie) now feeds one shared model pool into every
 * CLI (infrastructure/ai/types.ts → resolveDynamicBackend), a picker can hold
 * several hundred entries. The plain `<select>` we used before cannot be
 * searched and becomes unusable at that size, so both panels render these as
 * a `Combobox` (searchable, windowed rendering).
 */
import type { ComboboxOption } from '../ui/combobox';
import { splitModelEffort } from '../../infrastructure/ai/agentEffortPrefs';

export { splitModelEffort, MODEL_EFFORT_VALUES } from '../../infrastructure/ai/agentEffortPrefs';

/** Minimal preset shape both the type-only pool and local `{id,name}` rows use. */
export type ModelOptionSource = { id: string; name?: string };

/** Empty value keeps the "use CLI default" semantics of the old select. */
export const DEFAULT_MODEL_VALUE = '';

/**
 * Display label for a model id that may carry an `/effort` suffix (legacy).
 *
 * 1. Look the base model up in the presets: use its `name` (the gateway
 *    catalog's display name, e.g. "国外-免费");
 * 2. append the reasoning effort when present;
 * 3. fall back to the raw id when the base model is not in the catalog.
 */
export function modelDisplayLabel(
  id: string,
  presets: ReadonlyArray<ModelOptionSource>,
): string {
  const { modelId, effort } = splitModelEffort(id);
  const preset = presets.find((item) => item.id === modelId);
  const rawBase = preset?.name?.trim() && preset.name !== preset.id ? preset.name : modelId;
  // A gateway display name such as "free-最强-国外 · routing group" carries a
  // routing suffix the picker should not show — the user configured one model
  // there, not a routing group.
  const base = rawBase.replace(/\s*(?:[·•\-–—]\s*)?routing\s*group\s*$/i, '').trim() || rawBase;
  return effort ? `${base} · ${effort}` : base;
}

export function buildModelOptions(
  current: string,
  hasCurrentOption: boolean,
  presets: ReadonlyArray<ModelOptionSource>,
  defaultLabel?: string,
): ComboboxOption[] {
  const options: ComboboxOption[] = [{
    value: DEFAULT_MODEL_VALUE,
    label: defaultLabel || 'CLI default',
  }];
  // Keep a configured-but-unknown model visible so the picker is controlled.
  if (current && !hasCurrentOption) {
    options.push({
      value: current,
      label: modelDisplayLabel(current, presets),
      sublabel: 'custom',
    });
  }
  for (const preset of presets) {
    options.push({
      value: preset.id,
      label: preset.name && preset.name !== preset.id ? preset.name : preset.id,
      sublabel: preset.name && preset.name !== preset.id ? preset.id : undefined,
    });
  }
  return options;
}
