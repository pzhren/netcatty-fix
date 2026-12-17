/**
 * AgentModelConfigPanel — per-agent model configuration for the AI workbench.
 *
 * `AgentModelConfigPanel` is the floating popover form (⚙️ chip on the second
 * toolbar row); `AgentModelConfigList` is the same editor rendered as a plain
 * inline block, used by the always-visible bottom bar under the composer
 * (2026-12-09 user request: "把 agent 及相应的模型显示在下面底栏").
 *
 * Saving writes the global per-agent model config (agentModelMap + collab
 * executorModels mirror), which is what every work mode (智能 / 监管 / 自主 /
 * 协作) reads at send time. Both forms subscribe to global model events, so a
 * change made anywhere else (composer 🤖 chip, AI side panel picker, agent
 * dropdown, squad popover, collab console) shows up immediately — including
 * while the editor is open, without overwriting rows being edited.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getExternalAgentSdkBackend } from '../../infrastructure/ai/managedAgents';
import {
  getProviderModelCatalogVersion,
  readCachedProviderModelCatalog,
  seedProviderModelCatalog,
  subscribeProviderModelCatalog,
} from '../../infrastructure/ai/cattyProviderModels';
import { getAgentModelPresets } from '../../infrastructure/ai/types';
import { canJoinSquad } from './agentSendEligibility';
import { AgentIdIconBadge } from './AgentIconBadge';
import { AgentModelPicker } from './AgentModelPicker';
import { useAgentDetection } from '../../application/state/agentDetectionStore';
import { useDynamicAgentModelsVersion } from '../../infrastructure/ai/externalModelCatalog';
import type { ExternalAgentConfig, ProviderConfig } from '../../infrastructure/ai/types';
import {
  readGlobalAgentModels,
  subscribeGlobalAgentModels,
  writeGlobalAgentModels,
} from '../../infrastructure/ai/globalAgentModels';
import { toast } from '../ui/toast';

type Translate = (key: string, params?: Record<string, string>) => string;
type Preset = { id: string; name?: string };
const noop = () => {};

interface AgentOption {
  id: string;
  name: string;
  builtin: boolean;
}

export interface AgentModelConfigPanelProps {
  t: Translate;
  agentOptions: AgentOption[];
  externalAgents: ExternalAgentConfig[];
  providers: ProviderConfig[];
  activeModelId?: string;
  onClose?: () => void;
}

export interface AgentModelConfigListProps {
  t: Translate;
  agentOptions: AgentOption[];
  externalAgents: ExternalAgentConfig[];
  providers: ProviderConfig[];
  activeModelId?: string;
  /** Save the current draft (writes the global per-agent model config). */
  onSave: () => void;
  /** Discard the current draft back to the stored values. */
  onReset: () => void;
  /** Show the "👑 apply to all" helper (drafts a single value for every row). */
  applyAll?: boolean;
  /** Fired on every successful save — lets a host collapse itself. */
  onSaved?: (configuredCount: number) => void;
  /**
   * `popover`  = the floating ⚙️ panel (own footer, card chrome).
   * `inline`   = the bottom bar (no card chrome; footer rendered by the host
   *              so the bar can keep chips + 💾 in one line).
   */
  variant?: 'popover' | 'inline';
  /** Marks the DOM for the CDP verification scripts. */
  dataAttr?: string;
}

/** Built-in Catty has no CLI preset pool — use the configured provider catalogs. */
function buildBuiltinPresets(
  providers: ProviderConfig[],
  activeModelId?: string,
  current?: string,
  discoveryByProvider?: ReadonlyMap<string, ReadonlyArray<{ id: string; name?: string }>>,
): Preset[] {
  const map = new Map<string, string>();
  const add = (id?: string, name?: string) => {
    const trimmed = (id ?? '').trim();
    if (trimmed) map.set(trimmed, (name ?? '').trim() || trimmed);
  };
  for (const provider of providers ?? []) {
    if (provider.enabled === false) continue;
    add(provider.defaultModel);
    for (const id of Object.keys(provider.modelContextWindows ?? {})) add(id);
    // Models discovered from the provider's /models endpoint. A `custom`
    // provider has no curated presets, so without this the row shows exactly
    // one entry ("使用默认模型" + the default model id) — 2026-12-09 user report.
    for (const model of discoveryByProvider?.get(provider.id) ?? []) add(model.id, model.name);
    try {
      for (const model of seedProviderModelCatalog(provider).models ?? []) {
        add(model.id, model.name);
      }
    } catch {
      /* provider config may be incomplete — skip its seed */
    }
  }
  add(activeModelId);
  add(current);
  return [...map.entries()].map(([id, name]) => ({ id, name }));
}

/**
 * The editor itself. `AgentModelConfigPanel` / `AgentModelConfigList` are thin
 * shells that decide the chrome; all state, sync and save logic lives here so
 * the popover and the bottom bar can never drift apart.
 */
const AgentModelConfigEditor: React.FC<AgentModelConfigListProps> = ({
  t,
  agentOptions,
  externalAgents,
  providers,
  activeModelId,
  onSave,
  onReset,
  applyAll = true,
  onSaved,
  variant = 'popover',
}) => {
  const { detectedIds } = useAgentDetection();
  const [models, setModels] = useState<Record<string, string>>(() => readGlobalAgentModels());
  const [draft, setDraft] = useState<Record<string, string>>(() => readGlobalAgentModels());
  // Rows the user touched locally are not overwritten by live sync events.
  const dirtyRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const sync = () => {
      const latest = readGlobalAgentModels();
      setModels(latest);
      setDraft((prev) => {
        const next = { ...prev };
        for (const [id, model] of Object.entries(latest)) {
          if (!dirtyRef.current.has(id)) next[id] = model;
        }
        for (const id of Object.keys(prev)) {
          if (!dirtyRef.current.has(id) && !(id in latest)) next[id] = '';
        }
        return next;
      });
    };
    sync();
    return subscribeGlobalAgentModels(sync);
  }, []);

  const dynamicModelsVersion = useDynamicAgentModelsVersion();

  // Discovered provider models live in the same process-wide catalog cache the
  // composer 🤖 picker uses. Read it here (cache only — the composer owns the
  // network fetch) and re-read whenever a discovery publishes new models, so
  // the Catty row lists as many models as its provider actually offers.
  const providerCatalogVersion = useSyncExternalStore(
    subscribeProviderModelCatalog,
    getProviderModelCatalogVersion,
    () => 0,
  );
  const discoveryByProvider = useMemo(() => {
    const map = new Map<string, ReadonlyArray<{ id: string; name?: string }>>();
    for (const provider of providers ?? []) {
      const discovered = readCachedProviderModelCatalog(provider);
      if (discovered && discovered.length > 0) map.set(provider.id, discovered);
    }
    return map;
    // providerCatalogVersion pins the map to the live cache contents; the cache
    // is a module-level Map, so `providers` alone would go stale (and a failed
    // discovery also publishes a version bump, hence the seeded entries above).
  }, [providers, providerCatalogVersion]);

  // Defensive read-through: if a publish arrived but the memo above kept an
  // empty map (stale providers reference), still surface what the provider
  // reported so the Catty row never silently degrades to a single entry.
  if (providerCatalogVersion > 0 && discoveryByProvider.size === 0) {
    for (const provider of providers ?? []) {
      const discovered = readCachedProviderModelCatalog(provider);
      if (discovered && discovered.length > 0) discoveryByProvider.set(provider.id, discovered);
    }
  }

  const rows = useMemo(() => {
    // Model rows are only meaningful for agents the app actually detected.
    // catalogOnly placeholders (full-catalog fallback) are selectable in the
    // switcher but cannot run, so they must not appear here (2026-12-07).
    const detectedOptions = agentOptions.filter(
      (option) => canJoinSquad(option.id, externalAgents, detectedIds),
    );
    return detectedOptions.map((option) => {
      const agent = externalAgents.find((item) => item.id === option.id);
      const presets: Preset[] = agent
        ? getAgentModelPresets(agent.command, getExternalAgentSdkBackend(agent))
        : buildBuiltinPresets(providers, activeModelId, draft[option.id], discoveryByProvider);
      const current = draft[option.id] || '';
      const hasCurrentOption = !!current && presets.some((preset) => preset.id === current);
      return {
        id: option.id,
        name: option.name,
        builtin: option.builtin,
        presets,
        current,
        hasCurrentOption,
      };
    });
  }, [agentOptions, externalAgents, providers, activeModelId, draft, dynamicModelsVersion, detectedIds, discoveryByProvider]);

  const configuredCount = useMemo(
    () => rows.filter((row) => !!models[row.id]).length,
    [rows, models],
  );

  const setRow = (id: string, modelId: string) => {
    dirtyRef.current.add(id);
    setDraft((prev) => ({ ...prev, [id]: modelId }));
  };

  const applyAllRows = () => {
    const source = rows.find((row) => !!draft[row.id])?.id;
    if (!source) {
      toast.info(t('aiWorkbench.modelConfigNeedPick'));
      return;
    }
    const modelId = draft[source];
    for (const row of rows) dirtyRef.current.add(row.id);
    setDraft(Object.fromEntries(rows.map((row) => [row.id, modelId])));
  };

  const resetDefaults = () => {
    for (const row of rows) dirtyRef.current.add(row.id);
    setDraft(Object.fromEntries(rows.map((row) => [row.id, ''])));
    onReset();
  };

  const save = () => {
    const patch = Object.fromEntries(rows.map((row) => [row.id, draft[row.id] || '']));
    writeGlobalAgentModels(patch);
    dirtyRef.current.clear();
    const latest = readGlobalAgentModels();
    setModels(latest);
    setDraft({ ...Object.fromEntries(rows.map((row) => [row.id, ''])), ...latest });
    const savedCount = Object.values(patch).filter((value) => !!value).length;
    toast.success(t('aiWorkbench.modelConfigSaved', { n: String(savedCount) }));
    onSave();
    onSaved?.(savedCount);
  };

  const isPopup = variant === 'popover';

  return (
    <div
      data-ai-workbench-model-config-menu={isPopup ? 'true' : undefined}
      data-ai-workbench-model-config-inline={isPopup ? undefined : 'true'}
      className={
        isPopup
          ? 'w-[380px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-border bg-background shadow-lg'
          : 'w-full min-w-0'
      }
    >
      {isPopup && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <span className="text-sm">⚙️</span>
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
            {t('aiWorkbench.modelConfigTitle')}
          </span>
          <span
            className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
            data-model-config-count={String(configuredCount)}
          >
            {configuredCount}
          </span>
        </div>
      )}

      {isPopup && (
        <div className="px-3 pt-2 text-[10.5px] leading-snug text-muted-foreground">
          {t('aiWorkbench.modelConfigHint')}
        </div>
      )}

      <div
        className={
          isPopup
            ? 'max-h-[280px] overflow-y-auto px-3 py-2'
            : 'w-full'
        }
        data-ai-workbench-model-config-rows={isPopup ? undefined : 'true'}
      >
        {rows.length === 0 ? (
          <p className="py-1 text-[11px] text-muted-foreground/70" data-model-config-empty="true">
            {t('agentModels.empty')}
          </p>
        ) : (
          <div className={isPopup ? 'space-y-1.5' : 'grid w-full grid-cols-1 gap-1 sm:grid-cols-2'}>
            {rows.map((row) => (
              <div
                key={row.id}
                className={
                  isPopup
                    ? 'flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2 py-1.5'
                    : 'flex min-w-0 items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 py-0.5 pl-1.5 pr-1'
                }
                data-model-config-row={row.id}
                title={row.builtin ? t('aiWorkbench.modelConfigBuiltin') : row.name}
              >
                <AgentIdIconBadge agentId={row.id} name={row.name} className="shrink-0 opacity-90" />
                <span
                  className={
                    isPopup
                      ? 'w-[92px] shrink-0 truncate text-[11px] font-medium text-foreground'
                      : 'max-w-[104px] shrink-0 truncate text-[11px] font-medium text-foreground'
                  }
                  title={row.name}
                >
                  {row.name}
                </span>
                {row.builtin && isPopup && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                    {t('aiWorkbench.modelConfigBuiltin')}
                  </span>
                )}
                <AgentModelPicker
                  presets={row.presets}
                  current={row.current}
                  onChange={(value) => setRow(row.id, value)}
                  defaultLabel={t('aiWorkbench.modelConfigDefault')}
                  emptyText={t('agentModels.noMatch')}
                  ariaLabel={row.name}
                  dataAttrName="data-model-config-select"
                  dataId={row.id}
                  className={
                    isPopup
                      ? 'min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-background px-1.5 py-1 text-[10.5px] outline-none focus:border-primary/50'
                      : 'min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-background px-1.5 py-0.5 text-[10.5px] outline-none focus:border-primary/50'
                  }
                  title={row.presets.length === 0 ? t('aiWorkbench.modelConfigNoModels') : undefined}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {isPopup && (
        <div className="flex items-center gap-2 border-t border-border bg-muted/40 px-3 py-2">
          {applyAll && (
            <button
              type="button"
              onClick={applyAllRows}
              disabled={rows.length === 0}
              className="rounded-md border border-border px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
              title={t('aiWorkbench.modelConfigApplyAll')}
              data-model-config-apply-all="true"
            >
              👑 {t('aiWorkbench.modelConfigApplyAll')}
            </button>
          )}
          <button
            type="button"
            onClick={resetDefaults}
            disabled={rows.length === 0}
            className="rounded-md border border-border px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            data-model-config-reset="true"
          >
            🔄 {t('aiWorkbench.modelConfigReset')}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={rows.length === 0}
            className="ml-auto rounded-md bg-primary px-3 py-1 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            data-model-config-save="true"
          >
            💾 {t('aiWorkbench.modelConfigSave')}
          </button>
        </div>
      )}
    </div>
  );
};

/** Inline (chrome-less) form used by the bottom bar under the composer. */
export const AgentModelConfigList: React.FC<AgentModelConfigListProps> = (props) => (
  <AgentModelConfigEditor {...props} variant="inline" />
);

/** The floating ⚙️ popover on the second toolbar row. */
export const AgentModelConfigPanel: React.FC<AgentModelConfigPanelProps> = ({
  t,
  agentOptions,
  externalAgents,
  providers,
  activeModelId,
  onClose,
}) => (
  <AgentModelConfigEditor
    t={t}
    agentOptions={agentOptions}
    externalAgents={externalAgents}
    providers={providers}
    activeModelId={activeModelId}
    onSave={noop}
    onReset={noop}
    variant="popover"
  />
);
