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

/** Minimal preset shape both the type-only pool and local `{id,name}` rows use. */
export type ModelOptionSource = { id: string; name?: string };

/** Empty value keeps the "use CLI default" semantics of the old select. */
export const DEFAULT_MODEL_VALUE = '';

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
    options.push({ value: current, label: current, sublabel: 'custom' });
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
