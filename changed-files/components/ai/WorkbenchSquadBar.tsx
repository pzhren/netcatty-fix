/**
 * WorkbenchSquadBar — "当前工作组合" summary under the chat composer.
 *
 * Shows which Agents take which roles (🎤 host / ⚡ executors / 🎯 solo) and
 * which model each one uses, so a task always makes its working combination
 * explicit. Fully self-contained: reads AIConfigContext + hostCollab config
 * and follows every config/mode change event, so a memoized parent cannot
 * leave it stale. Only rendered for the AI workbench (see `workbenchSquadBar`).
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { AI_ASSISTANT_MODE_STORAGE_KEY, isAiAssistantMode, type AiAssistantMode } from '../../application/state/supervisorLayoutPrefs';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import { AIConfigContext } from '../terminalLayer/TerminalLayerSupport';
import { getExternalAgentSdkBackend } from '../../infrastructure/ai/managedAgents';
import { getAgentModelPresets } from '../../infrastructure/ai/types';
import { useDynamicAgentModelsVersion } from '../../infrastructure/ai/externalModelCatalog';
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import {
  readHostCollabConfig,
  HOST_COLLAB_CONFIG_CHANGED_EVENT,
  type HostCollabConfig,
} from '../../infrastructure/ai/hostCollab';
import { AGENT_MODEL_OVERRIDES_EVENT } from './AgentModelOverrides';
import { AgentIdIconBadge } from './AgentIconBadge';
import { buildSquadRoles, type SquadRole } from './workbenchSquadRoles';

type Translate = (key: string, params?: Record<string, string>) => string;

const MODE_META: Record<AiAssistantMode, { emoji: string; labelKey: string }> = {
  smart: { emoji: '🧠', labelKey: 'supervisor.side.modeSmart' },
  auto: { emoji: '👁️', labelKey: 'supervisor.side.modeAuto' },
  supervisor: { emoji: '🚀', labelKey: 'supervisor.side.modeSupervisor' },
  collab: { emoji: '🤝', labelKey: 'supervisor.side.modeCollab' },
};

function readCurrentMode(): AiAssistantMode {
  try {
    const shared = localStorageAdapter.readString(AI_ASSISTANT_MODE_STORAGE_KEY);
    if (isAiAssistantMode(shared)) return shared;
  } catch {
    /* ignore */
  }
  return 'auto';
}

const ROLE_STYLE: Record<SquadRole['kind'], string> = {
  host: 'border-violet-400/40 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  executor: 'border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  solo: 'border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
};

export const WorkbenchSquadBar: React.FC<{ className?: string }> = ({ className }) => {
  const { t } = useI18n();
  const aiConfig = useContext(AIConfigContext);
  const [config, setConfig] = useState<HostCollabConfig>(() => readHostCollabConfig());
  const [mode, setMode] = useState<AiAssistantMode>(() => readCurrentMode());

  // Follow every writer: squad popover, collab console, model overrides,
  // other windows (storage) and the shared assistant-mode strip.
  useEffect(() => {
    const refreshConfig = () => setConfig(readHostCollabConfig());
    const onMode = (event: Event) => {
      const next = (event as CustomEvent<{ mode?: AiAssistantMode }>).detail?.mode;
      if (isAiAssistantMode(next)) setMode(next);
    };
    window.addEventListener(HOST_COLLAB_CONFIG_CHANGED_EVENT, refreshConfig);
    window.addEventListener(AGENT_MODEL_OVERRIDES_EVENT, refreshConfig);
    window.addEventListener('netcatty:local-storage-adapter-changed', refreshConfig);
    window.addEventListener('netcatty:assistant-mode', onMode);
    window.addEventListener('storage', refreshConfig);
    return () => {
      window.removeEventListener(HOST_COLLAB_CONFIG_CHANGED_EVENT, refreshConfig);
      window.removeEventListener(AGENT_MODEL_OVERRIDES_EVENT, refreshConfig);
      window.removeEventListener('netcatty:local-storage-adapter-changed', refreshConfig);
      window.removeEventListener('netcatty:assistant-mode', onMode);
      window.removeEventListener('storage', refreshConfig);
    };
  }, []);

  const externalAgents: ExternalAgentConfig[] = aiConfig?.externalAgents ?? [];
  const currentAgentId = aiConfig?.defaultAgentId || 'catty';

  const agentNameOf = useCallback((id: string) => {
    if (id === 'catty') return t('ai.defaultAgent.catty');
    return externalAgents.find((agent) => agent.id === id)?.name || id;
  }, [externalAgents, t]);

  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const modelNameOf = useCallback((modelId: string | undefined, agentId: string): string => {
    if (!modelId) return t('collab.console.hostModelDefault');
    const agent = externalAgents.find((item) => item.id === agentId);
    if (agent) {
      const presets = getAgentModelPresets(agent.command, getExternalAgentSdkBackend(agent));
      const hit = presets.find((preset) => preset.id === modelId);
      if (hit?.name) return hit.name;
    }
    return modelId;
  }, [externalAgents, t, dynamicModelsVersion]);

  const currentModelLabel = useMemo(() => {
    const map = aiConfig?.agentModelMap ?? {};
    const modelId = map[currentAgentId] || aiConfig?.activeModelId || '';
    return modelId ? modelNameOf(modelId, currentAgentId) : t('collab.console.hostModelDefault');
  }, [aiConfig?.agentModelMap, aiConfig?.activeModelId, currentAgentId, modelNameOf, t]);

  const roles = useMemo(() => buildSquadRoles({
    mode,
    currentAgentId,
    currentModelLabel,
    hostAgentId: config.hostAgentId || '',
    executorAgentIds: config.executorAgentIds || [],
    hostModelId: config.hostModelId,
    executorModels: config.executorModels,
    autoSquad: config.autoSquad,
    labels: {
      host: t('aiWorkbench.squadHost'),
      executor: t('aiWorkbench.squadExecutors'),
      solo: t('aiWorkbench.squadBarSolo'),
      hostDuty: t('aiWorkbench.squadBarHostDuty'),
      defaultModel: t('collab.console.hostModelDefault'),
      autoSquad: t('aiWorkbench.squadModeAuto'),
    },
    agentNameOf,
    modelNameOf,
  }), [mode, currentAgentId, currentModelLabel, config, agentNameOf, modelNameOf, t]);

  const modeMeta = MODE_META[mode] ?? MODE_META.auto;

  return (
    <div
      data-ai-workbench-squad-bar="true"
      className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 pt-1 text-[11px] ${className ?? ''}`}
    >
      <span className="shrink-0 font-medium text-foreground/75" data-ai-workbench-squad-bar-title="true">
        🧩 {t('aiWorkbench.squadBarTitle')}
      </span>
      <span
        className="shrink-0 rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
        data-ai-workbench-squad-bar-mode={mode}
        title={t(modeMeta.labelKey)}
      >
        {modeMeta.emoji} {t(modeMeta.labelKey)}
      </span>
      <span className="min-w-0 flex-1" />
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        {roles.map((role) => (
          <span
            key={role.key}
            data-ai-workbench-squad-role={role.kind}
            data-ai-workbench-squad-agent={role.agentId}
            data-ai-workbench-squad-model={role.modelLabel}
            title={`${role.roleLabel} · ${role.agentName}${role.count > 1 ? ` ×${role.count}` : ''} · ${t('aiWorkbench.squadBarModel')}: ${role.modelLabel}${role.extraDuty ? ` · ${role.extraDuty}` : ''}`}
            className={`inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 leading-tight ${ROLE_STYLE[role.kind]}`}
          >
            <span className="shrink-0">{role.emoji} {role.roleLabel}</span>
            <span className="shrink-0 opacity-60">·</span>
            <AgentIdIconBadge agentId={role.agentId} name={role.agentName} className="shrink-0 opacity-90" />
            <span className="truncate font-medium">{role.agentName}</span>
            {role.count > 1 && <span className="shrink-0 rounded bg-background/60 px-1">×{role.count}</span>}
            <span className="shrink-0 opacity-60">·</span>
            <span className="truncate opacity-80" data-ai-workbench-squad-model-text="true">{role.modelLabel}</span>
            {role.extraDuty && <span className="shrink-0 opacity-60">· {role.extraDuty}</span>}
          </span>
        ))}
      </div>
    </div>
  );
};
