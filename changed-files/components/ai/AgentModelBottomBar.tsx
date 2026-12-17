/**
 * AgentModelBottomBar — the LAST row of the welcome page's bottom toolbar:
 * every detected agent together with the model it currently runs
 * (2026-12-09 user request: "把这个显示到页面的最下方").
 *
 * Collapsed (default): ONE horizontally scrolling line of `Agent · model`
 * chips — the models are readable at a glance without spending vertical
 * space, and the row sits under `Working folder · squad · permission` as a
 * hairline-separated footer line. Expanded: the shared per-agent model editor
 * opens right beneath the chips, growing downward instead of pushing the
 * composer around. Edits go through the same `globalAgentModels` store as the
 * agent-menu editor, so both stay in sync.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AgentModelConfigList } from './AgentModelConfigPanel';
import { useAgentDetection } from '../../application/state/agentDetectionStore';
import { canJoinSquad } from './agentSendEligibility';
import { readGlobalAgentModels, subscribeGlobalAgentModels } from '../../infrastructure/ai/globalAgentModels';
import { useDynamicAgentModelsVersion } from '../../infrastructure/ai/externalModelCatalog';
import type { ExternalAgentConfig, ProviderConfig } from '../../infrastructure/ai/types';

type Translate = (key: string, params?: Record<string, string>) => string;
type AgentOption = {
  id: string;
  name: string;
  builtin: boolean;
  icon?: unknown;
  command?: string;
};

export interface AgentModelBottomBarProps {
  t: Translate;
  agentOptions: AgentOption[];
  externalAgents: ExternalAgentConfig[];
  providers: ProviderConfig[];
  activeModelId?: string;
}

export const AgentModelBottomBar: React.FC<AgentModelBottomBarProps> = ({
  t,
  agentOptions,
  externalAgents,
  providers,
  activeModelId,
}) => {
  const [open, setOpen] = useState(false);
  const { detectedIds } = useAgentDetection();
  const dynamicModelsVersion = useDynamicAgentModelsVersion();

  const [stored, setStored] = useState<Record<string, string>>(() => readGlobalAgentModels());
  useEffect(() => {
    const sync = () => setStored(readGlobalAgentModels());
    sync();
    return subscribeGlobalAgentModels(sync);
  }, []);

  const chips = useMemo(
    () => agentOptions
      .filter((option) => canJoinSquad(option.id, externalAgents, detectedIds))
      .map((option) => {
        const agent = externalAgents.find((item) => item.id === option.id);
        const storedModel = stored[option.id] || '';
        // Built-in Catty has no CLI preset pool: when the user never pinned a
        // model for it the effective one is the provider default. Show that
        // instead of the bare "使用默认模型" placeholder so the chip is as
        // informative as the CLIs' "provider/model" chips (2026-12-09).
        if (!agent && !storedModel) {
          const provider = providers.find((item) => item.enabled) ?? providers[0];
          const fallbackModel = provider?.defaultModel?.trim() ?? '';
          if (fallbackModel) {
            return {
              id: option.id,
              name: option.name,
              model: provider?.name ? `${provider.name} · ${fallbackModel}` : fallbackModel,
              explicit: false,
            };
          }
        }
        return { id: option.id, name: option.name, model: storedModel, explicit: !!storedModel };
      }),
    // dynamicModelsVersion keeps the list fresh when a CLI is installed /
    // removed without a full re-mount.
    [agentOptions, externalAgents, detectedIds, stored, dynamicModelsVersion, providers],
  );

  return (
    <div
      data-ai-workbench-agent-model-bar="true"
      data-ai-workbench-agent-model-bar-open={open ? 'true' : 'false'}
      className={open
        ? 'rounded-lg border border-border/70 bg-background/60 px-1.5 py-1'
        : 'border-t border-border/50 pt-1.5'}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-ai-workbench-agent-model-bar-toggle="true"
          onClick={() => setOpen((prev) => !prev)}
          className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.agentModelBarToggle')}
          aria-expanded={open}
        >
          <span className="shrink-0">🎛️</span>
          <span className="truncate font-medium">{t('aiWorkbench.agentModelBarTitle')}</span>
          <span className="shrink-0">{open ? '▴' : '▾'}</span>
        </button>
        <span className="h-3 w-px shrink-0 bg-border" />
        {chips.length > 0 ? (
          <div
            data-ai-workbench-agent-model-bar-chips="true"
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {chips.map((chip) => (
              <span
                key={chip.id}
                data-ai-workbench-agent-model-bar-chip={chip.id}
                data-ai-workbench-agent-model-bar-chip-explicit={chip.explicit ? 'true' : 'false'}
                className="flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-background px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
                title={`${chip.name} · ${chip.model || t('aiWorkbench.modelConfigDefault')}`}
              >
                <span className="shrink-0 font-medium text-foreground">{chip.name}</span>
                <span className="shrink-0">·</span>
                <span className="max-w-[150px] truncate">{chip.model || t('aiWorkbench.modelConfigDefault')}</span>
              </span>
            ))}
          </div>
        ) : (
          <div className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground/80">
            {t('aiWorkbench.agentModelBarCompactHint')}
          </div>
        )}
        {open && (
          <button
            type="button"
            data-ai-workbench-agent-model-bar-collapse="true"
            onClick={() => setOpen(false)}
            className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('aiWorkbench.agentModelBarCollapse')}
          </button>
        )}
      </div>

      {open && (
        <div className="mt-1.5 border-t border-border/60 pt-1.5" data-ai-workbench-agent-model-bar-editor="true">
          <AgentModelConfigList
            t={t}
            agentOptions={agentOptions}
            externalAgents={externalAgents}
            providers={providers}
            activeModelId={activeModelId}
            onSave={() => setStored(readGlobalAgentModels())}
            onReset={() => setStored(readGlobalAgentModels())}
            applyAll
          />
        </div>
      )}
    </div>
  );
};
