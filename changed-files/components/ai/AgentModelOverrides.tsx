/**
 * AgentModelOverrides — per-agent model overrides, mounted INSIDE the agent
 * selector dropdown (below the composer / in the panel header), in the squad
 * popover and in the collab console.
 *
 * 2026-12-06: all mounts now read/write the GLOBAL per-agent model config
 * (infrastructure/ai/globalAgentModels.ts), which is the same source the
 * composer model picker, the AI side panel and the new welcome-page
 * "模型配置" panel use. Writes land in BOTH `agentModelMap` (normal/smart/
 * supervisor/autonomous send paths) and `hostCollab.executorModels` (collab
 * mode), and broadcast events so every mounted selector refreshes immediately.
 * No React context needed — useAIState re-reads the map from the storage event.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getExternalAgentSdkBackend } from '../../infrastructure/ai/managedAgents';
import { getAgentModelPresets } from '../../infrastructure/ai/types';
import { canJoinSquad } from './agentSendEligibility';
import { useAgentDetection } from '../../application/state/agentDetectionStore';
import { useDynamicAgentModelsVersion } from '../../infrastructure/ai/externalModelCatalog';
import { AgentModelPicker } from './AgentModelPicker';
import { AgentEffortPicker } from './AgentEffortPicker';
import { useAgentEffort } from './useAgentEffort';
import { modelDisplayLabel } from './modelPickerOptions';
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import {
  HOST_COLLAB_CONFIG_CHANGED_EVENT,
  readHostCollabConfig,
  writeHostCollabConfig,
  type HostCollabConfig,
} from '../../infrastructure/ai/hostCollab';
import {
  AGENT_MODEL_OVERRIDES_EVENT,
  readGlobalAgentModels,
  subscribeGlobalAgentModels,
  writeGlobalAgentModel,
  writeGlobalAgentModels,
} from '../../infrastructure/ai/globalAgentModels';
import { toast } from '../ui/toast';

// Keep the original import path working for WorkbenchSquadBar / diag scripts.
export { AGENT_MODEL_OVERRIDES_EVENT };

type Translate = (key: string, params?: Record<string, string>) => string;

export interface AgentModelOverridesProps {
  t: Translate;
  externalAgents: ExternalAgentConfig[];
  /** Optional id filter; defaults to every enabled external CLI agent plus
   *  any executor id already stored in the shared config. */
  agentIds?: string[];
  className?: string;
}

/**
 * SquadHostPicker — lead-agent selector for the shared squad config
 * (`hostCollab.hostAgentId`).
 *
 * 2026-12-09 (user): the lead's MODEL is no longer picked here. The lead agent
 * is just one of the agents configured in the "Agent + model" row / bottom bar,
 * so its model always follows that one global setting — having a second
 * "主持模型" select in the squad popover meant configuring the same thing twice
 * and letting the two drift apart. `hostCollab.hostModelId` is therefore
 * cleared on every render of this picker and never written again; the collab
 * runner resolves the host model from the global per-agent map at run time.
 */
export const SquadHostPicker: React.FC<{
  t: Translate;
  externalAgents: ExternalAgentConfig[];
  className?: string;
  /** 'stacked' (default) keeps the original label-left/select-right row;
   *  'inline' renders a single compact chip for dense popovers. */
  variant?: 'stacked' | 'inline';
}> = ({ t, externalAgents, className, variant = 'stacked' }) => {
  const { detectedIds } = useAgentDetection();
  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const [config, setConfig] = useState<HostCollabConfig>(() => readHostCollabConfig());
  const [hostModelId, setHostModelId] = useState('');

  const eligible = useMemo(
    () =>
      (externalAgents ?? []).filter((agent) =>
        canJoinSquad(agent.id, externalAgents ?? [], detectedIds),
      ),
    [externalAgents, detectedIds],
  );

  const hostAgent = useMemo(
    () => eligible.find((agent) => agent.id === config.hostAgentId),
    [eligible, config.hostAgentId],
  );

  // The lead agent's model lives in the GLOBAL per-agent map (the same place
  // the bottom bar writes it). Re-read it whenever the config or the model map
  // changes so the picker always shows what will actually run.
  useEffect(() => {
    const refresh = () => {
      const currentConfig = readHostCollabConfig();
      setConfig(currentConfig);
      const currentHost = eligible.find((agent) => agent.id === currentConfig.hostAgentId);
      setHostModelId(currentHost ? (readGlobalAgentModels()[currentHost.id] || '') : '');
    };
    refresh();
    window.addEventListener(HOST_COLLAB_CONFIG_CHANGED_EVENT, refresh);
    window.addEventListener(AGENT_MODEL_OVERRIDES_EVENT, refresh);
    return () => {
      window.removeEventListener(HOST_COLLAB_CONFIG_CHANGED_EVENT, refresh);
      window.removeEventListener(AGENT_MODEL_OVERRIDES_EVENT, refresh);
    };
  }, [eligible]);

  const hostPresets = useMemo(() => {
    if (!hostAgent) return [];
    return getAgentModelPresets(hostAgent.command, getExternalAgentSdkBackend(hostAgent));
  }, [hostAgent, dynamicModelsVersion]);

  // Legacy `hostModelId` duplicated the bottom-bar setting — drop it so it can
  // never override the global choice again.
  useEffect(() => {
    if (!config.hostModelId) return;
    writeHostCollabConfig({ ...readHostCollabConfig(), hostModelId: undefined });
    setConfig(readHostCollabConfig());
  }, [config.hostModelId]);

  const setHost = (id: string) => {
    writeHostCollabConfig({
      ...readHostCollabConfig(),
      hostAgentId: id,
      // Lead switched: the old lead model id does not belong to the new one.
      hostModelId: undefined,
    });
    setConfig(readHostCollabConfig());
  };

  const setHostModel = (modelId: string) => {
    if (hostAgent) {
      writeGlobalAgentModel(hostAgent.id, modelId);
    }
  };

  const hostModelLabel = useMemo(() => {
    if (!hostModelId) return t('collab.console.hostModelDefault');
    return modelDisplayLabel(hostModelId, hostPresets);
  }, [hostModelId, hostPresets, t]);

  const hostEffort = useAgentEffort(hostAgent?.id ?? '');
  const hostModelPicker = hostAgent ? (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <AgentModelPicker
        presets={hostPresets}
        current={hostModelId}
        onChange={setHostModel}
        defaultLabel={t('collab.console.hostModelDefault')}
        emptyText={t('agentModels.noMatch')}
        ariaLabel={t('aiWorkbench.squadHostModel')}
        dataAttrName="data-squad-host-model-select"
        dataId={hostAgent.id}
        className="min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-background px-1 py-0.5 text-[10.5px] outline-none"
      />
      <AgentEffortPicker
        agentId={hostAgent.id}
        modelId={hostModelId}
        presets={hostPresets}
        current={hostEffort}
        onChange={() => undefined}
        defaultLabel={t('agentModels.effortDefault')}
        ariaLabel={t('agentModels.effortLabel')}
        title={t('agentModels.effortLabel')}
        className="w-[86px] shrink-0 cursor-pointer rounded-md border border-border bg-background px-1 py-0.5 text-[10.5px] outline-none"
      />
    </div>
  ) : null;

  const select = (
    <select
      value={config.hostAgentId}
      onChange={(event) => setHost(event.target.value)}
      className="min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-background px-1 py-0.5 text-[10.5px] outline-none"
      data-squad-host-select="true"
      title={hostModelLabel ? `${t('aiWorkbench.squadHostModel')}: ${hostModelLabel}` : undefined}
    >
      <option value="">{t('aiWorkbench.squadEmptyHost')}</option>
      <option value="catty">{t('ai.defaultAgent.catty')}</option>
      {eligible.map((agent) => (
        <option key={agent.id} value={agent.id}>{agent.name}</option>
      ))}
    </select>
  );

  if (variant === 'inline') {
    return (
      <div className={className} data-squad-host-picker="true">
        <div
          className="flex items-center gap-1 rounded-md border border-border bg-background/70 px-1.5 py-1"
          data-squad-host-agent="true"
        >
          <span className="shrink-0 text-[10px] text-muted-foreground">👑</span>
          {select}
          {hostModelLabel && hostAgent && (
            <span
              className="max-w-[92px] shrink-0 truncate text-[9.5px] text-muted-foreground"
              title={`${t('aiWorkbench.squadHostModel')}: ${hostModelLabel}`}
              data-squad-host-model="true"
            >
              · {hostModelLabel}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={className} data-squad-host-picker="true">
      <div className="flex items-center gap-2 py-1" data-squad-host-agent="true">
        <span className="shrink-0 text-[10.5px] text-muted-foreground">👑 {t('aiWorkbench.squadHost')}</span>
        {select}
      </div>
      {hostAgent && (
        <div className="flex items-center gap-2 py-1" data-squad-host-model="true">
          <span className="shrink-0 text-[10.5px] text-muted-foreground">{t('aiWorkbench.squadHostModel')}</span>
          {hostModelPicker}
        </div>
      )}
    </div>
  );
};

export const AgentModelOverrides: React.FC<AgentModelOverridesProps> = ({
  t,
  externalAgents,
  agentIds,
  className,
}) => {
  const { detectedIds } = useAgentDetection();
  const [models, setModels] = useState<Record<string, string>>(() => readGlobalAgentModels());
  const [config, setConfig] = useState<HostCollabConfig>(() => readHostCollabConfig());

  const refresh = useCallback(() => {
    setModels(readGlobalAgentModels());
    setConfig(readHostCollabConfig());
  }, []);

  // Re-read on mount (the dropdown is mounted only while open) and follow
  // writes from any other surface: welcome config panel, composer model chip,
  // AI side panel picker, squad popover, collab console, other windows.
  useEffect(() => {
    refresh();
    return subscribeGlobalAgentModels(refresh);
  }, [refresh]);

  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const rows = useMemo(() => {
    // Only agents that are actually detected + enabled may get a model row.
    // The full-catalog fallback keeps undetected CLIs as `catalogOnly` placeholders
    // so they stay selectable in the agent switcher, but they cannot run here —
    // showing a model picker for them is misleading (2026-12-07).
    const detected = (externalAgents ?? []).filter(
      (agent) => canJoinSquad(agent.id, externalAgents ?? [], detectedIds),
    );
    const detectedAgentIds = new Set(detected.map((agent) => agent.id));
    const ids = agentIds
      ? agentIds.filter((id) => detectedAgentIds.has(id))
      : [
          ...new Set([
            ...detected.map((agent) => agent.id),
            ...config.executorAgentIds,
            ...Object.keys(models),
          ]),
        ].filter((id) => detectedAgentIds.has(id));
    return ids
      .map((id) => {
        const agent = detected.find((item) => item.id === id);
        const presets = agent
          ? getAgentModelPresets(agent.command, getExternalAgentSdkBackend(agent))
          : [];
        const current = models[id] || '';
        // A model written by "👑 apply host model to all" (or restored from an
        // older config) may not be in this CLI's preset pool — render it as an
        // extra option so the controlled picker can show it instead of silently
        // falling back to the first option.
        const hasCurrentOption = !!current && presets.some((preset) => preset.id === current);
        return { id, name: agent?.name || agent?.command || id, presets, current, hasCurrentOption };
      });
    // NOTE: do NOT drop rows whose preset pool is empty. `detected` is derived
    // from `externalAgents` and never contains the built-in Catty, so filtering
    // on presets never hid a builtin — it only hid *real, detected* CLIs that
    // simply have no static model catalog (e.g. Kimi CLI / Qwen Code). Such a
    // row is still meaningful: its empty option means "use the CLI default",
    // and hiding it makes the squad look like it is missing an executor.
  }, [externalAgents, agentIds, models, config.executorAgentIds, dynamicModelsVersion, detectedIds]);

  const setModel = (id: string, modelId: string) => {
    writeGlobalAgentModel(id, modelId);
    refresh();
  };

  const applyHostModelToAll = () => {
    // The lead agent's model is whatever the GLOBAL per-agent map says for
    // `hostCollab.hostAgentId`. `hostCollab.hostModelId` is legacy and always
    // cleared, so reading it is what made every executor fall back to
    // "CLI 默认模型" instead of the lead's real model.
    const hostAgentId = config.hostAgentId;
    const hostModelId = hostAgentId ? (models[hostAgentId] || '') : '';
    if (!hostAgentId || !hostModelId) {
      toast.error(t('collab.console.hostModelMissing', { defaultValue: '请先为主持 Agent 选择模型' }));
      return;
    }
    const targets = rows.map((row) => row.id);
    if (targets.length === 0) return;
    writeGlobalAgentModels(Object.fromEntries(targets.map((id) => [id, hostModelId])));
    refresh();
    toast.success(t('collab.console.executorModelsApplied', { n: String(targets.length) }));
  };

  return (
    <div className={className} data-agent-model-overrides="true">
      <div className="mb-1 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
          🤖 {t('collab.console.executorModelsLabel')}
        </span>
        <button
          type="button"
          onClick={applyHostModelToAll}
          disabled={rows.length === 0}
          className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          title={t('collab.console.executorModelsApplyHint')}
          data-agent-model-apply="true"
        >
          👑 {t('collab.console.executorModelsApply')}
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="text-[10px] leading-snug text-muted-foreground/70" data-agent-model-empty="true">
          {t('agentModels.empty')}
        </p>
      ) : (
        <div className="space-y-1">
          {rows.map((row) => (
            <AgentModelOverrideRow
              key={row.id}
              row={row}
              t={t}
              setModel={setModel}
            />
          ))}
        </div>
      )}
      <p className="mt-1 text-[10px] leading-snug text-muted-foreground/70">
        {t('agentModels.hint')}
      </p>
    </div>
  );
};

interface AgentModelOverrideRowProps {
  row: {
    id: string;
    name: string;
    presets: ReturnType<typeof getAgentModelPresets>;
    current: string;
    hasCurrentOption: boolean;
  };
  t: Translate;
  setModel: (id: string, modelId: string) => void;
}

const AgentModelOverrideRow: React.FC<AgentModelOverrideRowProps> = ({ row, t, setModel }) => {
  const effort = useAgentEffort(row.id);
  return (
    <div className="flex items-center gap-1.5" data-agent-model-row={row.id}>
      <span className="w-16 shrink-0 truncate text-[10.5px] text-muted-foreground" title={row.name}>
        {row.name}
      </span>
      <AgentModelPicker
        presets={row.presets}
        current={row.current}
        onChange={(value) => setModel(row.id, value)}
        defaultLabel={t('collab.console.hostModelDefault')}
        emptyText={t('agentModels.noMatch')}
        ariaLabel={row.name}
        dataAttrName="data-agent-model-select"
        dataId={row.id}
        className="min-w-0 flex-1 cursor-pointer rounded-md border border-border bg-background px-1 py-0.5 text-[10.5px] outline-none"
      />
      <AgentEffortPicker
        agentId={row.id}
        modelId={row.current}
        presets={row.presets}
        current={effort}
        onChange={() => undefined}
        defaultLabel={t('agentModels.effortDefault')}
        ariaLabel={t('agentModels.effortLabel')}
        title={t('agentModels.effortLabel')}
        className="w-[78px] shrink-0 cursor-pointer rounded-md border border-border bg-background px-1 py-0.5 text-[10.5px] outline-none"
      />
    </div>
  );
};
