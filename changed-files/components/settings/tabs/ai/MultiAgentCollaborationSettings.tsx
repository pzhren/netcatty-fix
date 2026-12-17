/**
 * 多 Agent 协作配置（Settings → AI → 多 Agent 协作）。
 * 管理 AgentProfile 列表（角色 / agent / 模型 / 权限）与 SupervisorProfile（中枢大脑）。
 * 数据层：application/state/supervisorProfiles.ts（localStorage 持久化 + 跨窗口同步）。
 * 纯校验：infrastructure/ai/agentProfiles.ts。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Crown, Plus, Trash2, Users, Wand2 } from 'lucide-react';

import type { ExternalAgentConfig } from '../../../../infrastructure/ai/types';
import { getAgentModelPresets } from '../../../../infrastructure/ai/types';
import { useDynamicAgentModelsVersion } from '../../../../infrastructure/ai/externalModelCatalog';
import {
  type AgentPreset,
  AGENT_PRESETS,
  buildPresetProfiles,
  eligiblePresets,
} from '../../../../infrastructure/ai/agentPresets';
import {
  AGENT_ROLES,
  type AgentPermissionMode,
  type AgentProfile,
  type AgentRoleKey,
  type SupervisorProfile,
  checkFamilyConstraints,
  normalizeAgentProfiles,
  resolveRoleCoverage,
} from '../../../../infrastructure/ai/agentProfiles';
import {
  useAgentProfiles,
  useSupervisorProfile,
} from '../../../../application/state/supervisorProfiles';
import { useI18n } from '../../../../application/i18n/I18nProvider';
import { toast } from '../../../ui/toast';
import { Button } from '../../../ui/button';
import { cn } from '../../../../lib/utils';
import {
  SettingCard,
  SettingRow,
  SettingsSection,
  Select,
} from '../../settings-ui';

const inputClassName =
  'h-8 rounded-md border border-input bg-background px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/**
 * Text field with a local, uncommitted draft: changes are written only on blur
 * or Enter, and Escape reverts. Persisting on every keystroke used to push the
 * value through normalize + a deferred storage-change event before the next
 * key arrived, which overwrote the caret while clearing/renaming (and broke
 * IME composition). Keeping the draft local makes editing deterministic.
 */
export const DraftTextInput: React.FC<{
  value: string;
  onCommit: (next: string) => void;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}> = ({ value, onCommit, className, placeholder, ariaLabel }) => {
  const [draft, setDraft] = React.useState<string | null>(null);
  const draftRef = React.useRef<string | null>(null);

  const commit = () => {
    const next = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (next !== null && next !== value) onCommit(next);
  };

  const cancel = () => {
    draftRef.current = null;
    setDraft(null);
  };

  return (
    <input
      type="text"
      value={draft ?? value}
      onChange={(event) => {
        draftRef.current = event.target.value;
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
          event.currentTarget.blur();
        }
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={className}
    />
  );
};

/** Family used for the cross-family constraint: sdkBackend of the referenced agent, 'catty' for builtin. */
function resolveProfileFamily(agentRef: string, externalAgents: ExternalAgentConfig[]): string | undefined {
  if (agentRef === 'catty') return 'catty';
  return externalAgents.find((agent) => agent.id === agentRef)?.sdkBackend || undefined;
}

const ROLE_LABEL_KEY: Record<AgentRoleKey, string> = {
  lead: 'settings.multiAgent.role.lead',
  reviewer: 'settings.multiAgent.role.reviewer',
  executor: 'settings.multiAgent.role.executor',
  monitor: 'settings.multiAgent.role.monitor',
};

/** Signature detail (unslop redesign 2026-12-03): one emoji anchor + one muted
 *  colour dot per role, reused on every member card across the panel. */
const ROLE_EMOJI: Record<AgentRoleKey, string> = {
  lead: '👑',
  reviewer: '🛡️',
  executor: '🔧',
  monitor: '📡',
};

const ROLE_DOT_COLOR: Record<AgentRoleKey, string> = {
  lead: '#2563eb',
  reviewer: '#d97706',
  executor: '#16a34a',
  monitor: '#8b5cf6',
};

/** Compact mono id for the agent badge: "discovered_codex" → "codex". */
const shortAgentRef = (ref: string) => ref.replace(/^discovered_/, '') || ref;

const MultiAgentCollaborationSettings: React.FC<{
  externalAgents: ExternalAgentConfig[];
  /** 'panel' renders compactly for the supervisor console; 'settings' for the settings page. */
  variant?: 'settings' | 'panel';
}> = ({ externalAgents, variant = 'settings' }) => {
  // The supervisor side panel uses 11px copy throughout; role/model editors
  // must not fall back to the settings page's 14px form controls.
  const compact = variant === 'panel';
  const { t } = useI18n();
  const { profiles, save } = useAgentProfiles();
  const { profile: supervisorProfile, save: saveSupervisorProfile } = useSupervisorProfile();

  const enabledAgentOptions = useMemo(
    () =>
      externalAgents
        .filter((agent) => agent.enabled !== false)
        .map((agent) => ({ value: agent.id, label: agent.name })),
    [externalAgents],
  );

  const agentRefOptions = useMemo(
    () => [{ value: 'catty', label: t('settings.multiAgent.agent.catty') }, ...enabledAgentOptions],
    [enabledAgentOptions, t],
  );

  const coverage = useMemo(() => resolveRoleCoverage(profiles), [profiles]);
  // Highlight the preset chip whose role→agent mapping exactly matches the
  // current squad (applyPreset replaces the squad wholesale, so exact equality
  // on resolved role→agentRef is the right predicate).
  const activePresetId = useMemo(() => {
    if (profiles.length === 0) return null;
    const profileRoleMap = new Map(profiles.map((entry) => [entry.role, entry.agentRef]));
    for (const preset of AGENT_PRESETS) {
      const expected = new Map<string, string>();
      let matched = true;
      for (const [role, backend] of Object.entries(preset.roles) as Array<[AgentRoleKey, string]>) {
        const agent = externalAgents.find(
          (item) => item.enabled !== false && item.sdkBackend === backend,
        );
        if (!agent || profileRoleMap.get(role) !== agent.id) { matched = false; break; }
        expected.set(role, agent.id);
      }
      if (matched && expected.size === profileRoleMap.size) return preset.id;
    }
    return null;
  }, [profiles, externalAgents]);
  const violations = useMemo(() => checkFamilyConstraints(coverage), [coverage]);

  // Panel collapse levels (supervisor side panel only). Both default to
  // collapsed so the settings block stays compact (2026-12-02 user request);
  // pure component state — reopening the settings section starts closed.
  // The roster (unslop redesign) expands one member card at a time.
  const [panelOpen, setPanelOpen] = useState(false);
  const [expandedMember, setExpandedMember] = useState<string | null>(null);

  // Keep the hub selection valid when the referenced profile disappears.
  useEffect(() => {
    if (supervisorProfile.kind === 'agent' && !profiles.some((entry) => entry.id === supervisorProfile.profileId)) {
      saveSupervisorProfile({ kind: 'catty' });
    }
  }, [profiles, supervisorProfile, saveSupervisorProfile]);

  const updateProfile = (id: string, patch: Partial<AgentProfile>) => {
    const next = profiles.map((entry) => {
      if (entry.id !== id) return entry;
      const merged = { ...entry, ...patch };
      if (patch.agentRef !== undefined) {
        const family = resolveProfileFamily(merged.agentRef, externalAgents);
        if (family) merged.family = family;
        else delete merged.family;
      }
      return merged;
    });
    save(next);
  };

  const addProfile = () => {
    const id = `profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const entry: AgentProfile = {
      id,
      displayName: t('settings.multiAgent.newProfileName'),
      role: 'executor',
      agentRef: 'catty',
      family: 'catty',
    };
    save(normalizeAgentProfiles([...profiles, entry]));
  };

  const removeProfile = (id: string) => {
    save(profiles.filter((entry) => entry.id !== id));
  };

  // Copy the lead (主持) profile's model override to every other member.
  // When the lead has no override, all overrides are cleared so the squad
  // falls back to each CLI's default model together.
  const leadProfile = profiles.find((entry) => entry.role === 'lead') ?? null;
  const applyLeadModelToAll = () => {
    if (!leadProfile) return;
    const modelId = leadProfile.modelId;
    save(profiles.map((entry) => (entry.id === leadProfile.id ? entry : { ...entry, modelId })));
    toast.success(t('settings.multiAgent.applyHostModelDone', { count: String(profiles.length - 1) }));
  };

  // Model presets for a profile's referenced agent — the dropdown lists real
  // options instead of a free-text id field. Catty has no static presets
  // (provider-managed), so it keeps the free-text fallback.
  const modelOptionsFor = (agentRef: string): Array<{ value: string; label: string }> => {
    if (agentRef === 'catty') return [];
    const agent = externalAgents.find((item) => item.id === agentRef);
    if (!agent) return [];
    return getAgentModelPresets(agent.command, agent.sdkBackend).map((preset) => ({
      value: preset.id,
      label: preset.name ? `${preset.name} · ${preset.id}` : preset.id,
    }));
  };

  // Presets are offered only when every required backend has a matching agent.
  // Gateway-provided model catalogs are published asynchronously; subscribing
  // re-renders this form so modelOptionsFor() sees the full list.
  const dynamicModelsVersion = useDynamicAgentModelsVersion();
  const availablePresets = useMemo(() => eligiblePresets(externalAgents), [externalAgents, dynamicModelsVersion]);

  const applyPreset = (preset: AgentPreset) => {
    const entries = buildPresetProfiles(preset, externalAgents, (role) => t(ROLE_LABEL_KEY[role]));
    if (!entries.length) return;
    // Replacing the squad wholesale keeps presets predictable (idempotent).
    save(normalizeAgentProfiles(entries));
  };

  const hubOptions = useMemo(
    () => [
      { value: 'catty', label: t('settings.multiAgent.hub.catty') },
      ...profiles.map((entry) => ({
        value: entry.id,
        label: `${entry.displayName.trim() || t('settings.multiAgent.unnamedProfile')} · ${t(ROLE_LABEL_KEY[entry.role])}`,
      })),
    ],
    [profiles, t],
  );

  const hubValue = supervisorProfile.kind === 'agent' ? supervisorProfile.profileId ?? 'catty' : 'catty';

  const onHubChange = (value: string) => {
    const next: SupervisorProfile =
      value === 'catty' ? { kind: 'catty' } : { kind: 'agent', profileId: value };
    saveSupervisorProfile(next);
  };

  // Overview — presets / warnings. Role coverage is merged into the member
  // card headers in the panel (no duplicate chip row); the settings page keeps
  // the chips because it has no roster header to carry them.
  const overview = (
    <>
      {/* One-click preset squads — quiet small buttons; the long composition
          lives in the tooltip, not in the label (unslop copy pass). */}
      {availablePresets.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Wand2 size={11} className="text-muted-foreground/70" />
            {t('settings.multiAgent.presets.title')}
          </div>
          <div className="flex flex-wrap gap-1">
            {availablePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-multi-agent-preset={preset.id}
                onClick={() => applyPreset(preset)}
                title={t(`settings.multiAgent.preset.${preset.id}`)}
                className={
                  preset.id === activePresetId
                    ? 'inline-flex items-center gap-1 rounded-md border border-primary/55 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors'
                    : 'inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground/85 transition-colors hover:border-primary/50 hover:text-primary'
                }
                aria-pressed={preset.id === activePresetId}
              >
                <span aria-hidden>{preset.emoji}</span>
                {t(`settings.multiAgent.presetShort.${preset.id}`)}
                <span className="text-[10px] text-muted-foreground/70">{t('settings.multiAgent.preset.rolesCount', { count: String(Object.keys(preset.roles).length) })}</span>
              </button>
            ))}
          </div>
          <p className="text-[10px] leading-snug text-muted-foreground/70">{t('settings.multiAgent.presets.hint')}</p>
        </div>
      ) : null}

      {/* Role coverage chips — settings page only (panel merges them into the
          member card headers). Quiet hairline + a colour dot, no green pills. */}
      {variant === 'settings' ? (
        <div className="flex flex-wrap gap-1">
          {AGENT_ROLES.map((role) => {
            const holder = coverage[role];
            const label = t(ROLE_LABEL_KEY[role]);
            return (
              <span
                key={role}
                data-multi-agent-role-chip={role}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: holder ? ROLE_DOT_COLOR[role] : 'transparent', border: holder ? 'none' : '1px solid currentColor' }} />
                {label}: {holder ? (holder.displayName.trim() || t('settings.multiAgent.unnamedProfile')) : t('settings.multiAgent.notSet')}
              </span>
            );
          })}
        </div>
      ) : null}

      {profiles.length === 0 ? (
        <p className="text-[11px] text-amber-500">{t('settings.multiAgent.emptyHint')}</p>
      ) : null}
      {violations.length > 0 ? (
        <div className="space-y-1">
          {violations.map((violation) => (
            <p key={`${violation.leftProfileId}-${violation.rightProfileId}`} className="text-[11px] text-amber-500">
              ⚠ {t('settings.multiAgent.familyViolation', { reason: violation.reason })}
            </p>
          ))}
        </div>
      ) : null}
    </>
  );

  // Hub picker — full SettingRow on the settings page, a tight stacked row in
  // the narrow supervisor side panel.
  const hubRow = variant === 'panel' ? (
    <label className="block" data-multi-agent-hub="true">
      <span className={cn('text-[10px] font-medium text-muted-foreground', compact && 'text-[11px]')}>{t('settings.multiAgent.hub.title')}</span>
      <Select value={hubValue} options={hubOptions} onChange={onHubChange} compact={compact} className="mt-0.5 w-full" />
    </label>
  ) : (
    <SettingRow label={t('settings.multiAgent.hub.title')} description={t('settings.multiAgent.hub.description')}>
      <Select value={hubValue} options={hubOptions} onChange={onHubChange} compact={compact} className="w-72" />
    </SettingRow>
  );

  // Per-role editors (name / role / agent / model / permission) — the bulk of
  // the block; collapsed by default in the panel so it stays compact.
  const roleEditors = (
    <>
      {profiles.length > 0 ? (
        <div className="space-y-1.5">
          {profiles.map((entry) => (
            <div key={entry.id} className="rounded-md border border-border/60 p-2 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <DraftTextInput
                  value={entry.displayName}
                  onCommit={(name) => updateProfile(entry.id, { displayName: name })}
                  className={cn(inputClassName, 'h-7 flex-1', compact && 'px-2 text-[11px]')}
                  placeholder={t('settings.multiAgent.field.namePlaceholder')}
                  ariaLabel={t('settings.multiAgent.field.name')}
                />
                <Button variant="ghost" size="sm" onClick={() => removeProfile(entry.id)} aria-label={t('settings.multiAgent.deleteProfile')}>
                  <Trash2 size={13} className="text-muted-foreground" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5">
                  <span className={cn('text-[10px] text-muted-foreground', compact && 'text-[11px]')}>{t('settings.multiAgent.field.role')}</span>
                  <Select
                    value={entry.role}
                    options={AGENT_ROLES.map((role) => ({ value: role, label: t(ROLE_LABEL_KEY[role]) }))}
                    onChange={(value) => updateProfile(entry.id, { role: value as AgentRoleKey })}
                    compact={compact}
                    className="w-full"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className={cn('text-[10px] text-muted-foreground', compact && 'text-[11px]')}>{t('settings.multiAgent.field.agent')}</span>
                  <Select
                    value={entry.agentRef}
                    options={agentRefOptions}
                    onChange={(value) => updateProfile(entry.id, { agentRef: value })}
                    compact={compact}
                    className="w-full"
                  />
                </label>
                <label className="space-y-0.5" data-multi-agent-field="model">
                  <span className={cn('text-[10px] text-muted-foreground', compact && 'text-[11px]')}>{t('settings.multiAgent.field.model')}</span>
                  {(() => {
                    const modelOptions = modelOptionsFor(entry.agentRef);
                    if (modelOptions.length === 0) {
                      return (
                        <DraftTextInput
                          value={entry.modelId ?? ''}
                          onCommit={(model) => updateProfile(entry.id, { modelId: model || undefined })}
                          placeholder={t('settings.multiAgent.field.modelPlaceholder')}
                          ariaLabel={t('settings.multiAgent.field.model')}
                          className={cn(inputClassName, 'h-7 w-full font-mono', compact && 'px-2 text-[11px]')}
                        />
                      );
                    }
                    const options = entry.modelId && !modelOptions.some((o) => o.value === entry.modelId)
                      ? [{ value: entry.modelId, label: entry.modelId }, ...modelOptions]
                      : modelOptions;
                    return (
                      <Select
                        value={entry.modelId ?? '__none__'}
                        options={[{ value: '__none__', label: t('settings.multiAgent.field.modelDefault') }, ...options]}
                        onChange={(value) =>
                          updateProfile(entry.id, { modelId: value === '__none__' ? undefined : value })
                        }
                        compact={compact}
                        className="w-full font-mono"
                      />
                    );
                  })()}
                </label>
                <label className="space-y-0.5">
                  <span className={cn('text-[10px] text-muted-foreground', compact && 'text-[11px]')}>{t('settings.multiAgent.field.permission')}</span>
                  <Select
                    value={entry.permissionMode ?? '__default__'}
                    options={[
                      { value: '__default__', label: t('settings.multiAgent.permission.default') },
                      { value: 'readonly', label: t('settings.multiAgent.permission.readonly') },
                      { value: 'confirm', label: t('settings.multiAgent.permission.confirm') },
                      { value: 'auto', label: t('settings.multiAgent.permission.auto') },
                    ]}
                    onChange={(value) =>
                      updateProfile(entry.id, {
                        permissionMode: value === '__default__' ? undefined : (value as AgentPermissionMode),
                      })
                    }
                    compact={compact}
                    className="w-full"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={addProfile} className={cn('h-7 px-2 text-xs', compact && 'text-[11px]')}>
          <Plus size={12} className="mr-1" />
          {t('settings.multiAgent.addProfile')}
        </Button>
        {/* One-click: copy the lead (主持) profile's model to every other member —
            keeps squad setup simple instead of per-member model picking. */}
        <Button
          variant="outline"
          size="sm"
          onClick={applyLeadModelToAll}
          disabled={!leadProfile}
          className={cn('h-7 px-2 text-xs', compact && 'text-[11px]')}
          data-multi-agent-apply-host-model="true"
        >
          <Crown size={12} className="mr-1" />
          {t('settings.multiAgent.applyHostModel')}
        </Button>
      </div>
    </>
  );

  if (variant === 'panel') {
    // Collapsed summary: the configured holders ("Codex CLI · Claude Code · …")
    // so the closed panel still says who is on the squad.
    const squadSummary = AGENT_ROLES
      .map((role) => coverage[role])
      .filter(Boolean)
      .map((holder) => holder!.displayName.trim() || t('settings.multiAgent.unnamedProfile'))
      .join(' · ');

    // Unslop roster: one member card per profile. The collapsed header carries
    // everything at a glance (emoji anchor, name, role tag, agent-id badge);
    // expanding reveals the compact field grid. One card open at a time.
    const roster = (
      <div className="flex flex-col gap-1" data-multi-agent-roster="true">
        {profiles.map((entry) => {
          const isOpen = expandedMember === entry.id;
          const agentName = entry.agentRef === 'catty'
            ? t('settings.multiAgent.agent.catty')
            : externalAgents.find((item) => item.id === entry.agentRef)?.name || shortAgentRef(entry.agentRef);
          return (
            <div
              key={entry.id}
              className="rounded-md border border-border/60 bg-card"
              data-multi-agent-member={entry.id}
            >
              <button
                type="button"
                onClick={() => setExpandedMember((current) => (current === entry.id ? null : entry.id))}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/40',
                  isOpen && 'bg-muted/40',
                )}
                data-multi-agent-member-toggle={entry.id}
                aria-expanded={isOpen}
              >
                <span aria-hidden className="text-[12px] leading-none">{ROLE_EMOJI[entry.role]}</span>
                <span className="truncate text-[11px] font-medium text-foreground">
                  {entry.displayName.trim() || t('settings.multiAgent.unnamedProfile')}
                </span>
                <span className="rounded border border-border bg-muted/50 px-1 py-px text-[9px] text-muted-foreground">
                  {t(ROLE_LABEL_KEY[entry.role])}
                </span>
                <span className="ml-auto flex min-w-0 items-center gap-1 font-mono text-[10px] text-muted-foreground/80">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: ROLE_DOT_COLOR[entry.role] }}
                  />
                  <span className="truncate">{shortAgentRef(entry.agentRef) === 'catty' ? 'catty' : agentName}</span>
                </span>
                <ChevronDown size={11} className={cn('shrink-0 text-muted-foreground/60 transition-transform', !isOpen && '-rotate-90')} />
              </button>
              {isOpen && (
                <div className="border-t border-border/50 p-2" data-multi-agent-member-body={entry.id}>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">{t('settings.multiAgent.field.name')}</span>
                      <DraftTextInput
                        value={entry.displayName}
                        onCommit={(name) => updateProfile(entry.id, { displayName: name })}
                        className={cn(inputClassName, 'h-7 w-full px-2 text-[11px]')}
                        placeholder={t('settings.multiAgent.field.namePlaceholder')}
                        ariaLabel={t('settings.multiAgent.field.name')}
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">{t('settings.multiAgent.field.role')}</span>
                      <Select
                        value={entry.role}
                        options={AGENT_ROLES.map((role) => ({ value: role, label: t(ROLE_LABEL_KEY[role]) }))}
                        onChange={(value) => updateProfile(entry.id, { role: value as AgentRoleKey })}
                        compact={compact}
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">{t('settings.multiAgent.field.agent')}</span>
                      <Select
                        value={entry.agentRef}
                        options={agentRefOptions}
                        onChange={(value) => updateProfile(entry.id, { agentRef: value })}
                        compact={compact}
                        className="w-full"
                      />
                    </label>
                    <label className="space-y-0.5" data-multi-agent-field="model">
                      <span className="text-[10px] text-muted-foreground">{t('settings.multiAgent.field.model')}</span>
                      {(() => {
                        const modelOptions = modelOptionsFor(entry.agentRef);
                        if (modelOptions.length === 0) {
                          return (
                            <DraftTextInput
                              value={entry.modelId ?? ''}
                              onCommit={(model) => updateProfile(entry.id, { modelId: model || undefined })}
                              placeholder={t('settings.multiAgent.field.modelPlaceholder')}
                              ariaLabel={t('settings.multiAgent.field.model')}
                              className={cn(inputClassName, 'h-7 w-full px-2 font-mono text-[11px]')}
                            />
                          );
                        }
                        const options = entry.modelId && !modelOptions.some((o) => o.value === entry.modelId)
                          ? [{ value: entry.modelId, label: entry.modelId }, ...modelOptions]
                          : modelOptions;
                        return (
                          <Select
                            value={entry.modelId ?? '__none__'}
                            options={[{ value: '__none__', label: t('settings.multiAgent.field.modelDefault') }, ...options]}
                            onChange={(value) =>
                              updateProfile(entry.id, { modelId: value === '__none__' ? undefined : value })
                            }
                            compact={compact}
                            className="w-full font-mono"
                          />
                        );
                      })()}
                    </label>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <label className="block" data-multi-agent-field="permission">
                        <span className="text-[10px] text-muted-foreground">{t('settings.multiAgent.field.permission')}</span>
                        <Select
                          value={entry.permissionMode ?? '__default__'}
                          options={[
                            { value: '__default__', label: t('settings.multiAgent.permission.default') },
                            { value: 'readonly', label: t('settings.multiAgent.permission.readonly') },
                            { value: 'confirm', label: t('settings.multiAgent.permission.confirm') },
                            { value: 'auto', label: t('settings.multiAgent.permission.auto') },
                          ]}
                          onChange={(value) =>
                            updateProfile(entry.id, {
                              permissionMode: value === '__default__' ? undefined : (value as AgentPermissionMode),
                            })
                          }
                          compact={compact}
                          className="mt-0.5 w-full"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() => { removeProfile(entry.id); setExpandedMember(null); }}
                      aria-label={t('settings.multiAgent.deleteProfile')}
                      title={t('settings.multiAgent.deleteProfile')}
                      className="mt-3.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );

    return (
      <div
        className="rounded-md border border-border/70"
        data-multi-agent-panel="true"
        data-multi-agent-panel-open={panelOpen ? 'true' : 'false'}
      >
        <button
          type="button"
          onClick={() => setPanelOpen((open) => !open)}
          className="flex w-full items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-accent/15"
          data-multi-agent-panel-toggle="true"
        >
          <ChevronDown size={12} className={cn('shrink-0 transition-transform', !panelOpen && '-rotate-90')} />
          <span aria-hidden className="leading-none">🤝</span>
          {t('settings.multiAgent.title')}
          {!panelOpen && (
            <span
              className="ml-auto max-w-[55%] truncate font-mono text-[10px] font-normal text-muted-foreground/70"
              title={squadSummary || undefined}
            >
              {squadSummary || t('settings.multiAgent.notSet')}
            </span>
          )}
        </button>
        {panelOpen && (
          <div className="flex flex-col gap-2 border-t border-border/40 px-2 py-2" data-multi-agent-panel-body="true">
            {overview}

            {/* Hub brain: one compact inline row above the roster. */}
            <div className="flex items-center gap-1.5" data-multi-agent-hub="true">
              <span className="shrink-0 text-[11px] text-muted-foreground">{t('settings.multiAgent.hub.title')}</span>
              <Select value={hubValue} options={hubOptions} onChange={onHubChange} compact={compact} className="ml-auto w-[58%]" />
            </div>

            {/* Roster: per-member cards, one expanded at a time. */}
            {profiles.length > 0 ? (
              roster
            ) : (
              <p className="text-[11px] text-amber-500">{t('settings.multiAgent.emptyHint')}</p>
            )}

            <div>
              <Button variant="outline" size="sm" onClick={addProfile} className="h-7 px-2 text-[11px]">
                <Plus size={12} className="mr-1" />
                {t('settings.multiAgent.addProfile')}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <SettingsSection anchorId="ai-multi-agent" title={t('settings.multiAgent.title')}>
      <SettingCard padded className="space-y-4">
        <div className="flex items-start gap-2">
          <Users size={15} className="mt-0.5 shrink-0 text-muted-foreground" />
          <p className="text-xs text-muted-foreground leading-5">{t('settings.multiAgent.description')}</p>
        </div>
        {overview}
        {hubRow}
        {roleEditors}
      </SettingCard>
    </SettingsSection>
  );
};

export default MultiAgentCollaborationSettings;
