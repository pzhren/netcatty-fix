/**
 * Preset multi-agent squads — pure data + builder, no React / DOM deps so the
 * cross-family invariant can be regression-tested in a plain node:test.
 *
 * Design contract (multi-agent framework v4): the reviewer must be a different
 * model family from BOTH the lead and the executor. Every preset below is
 * validated against checkFamilyConstraints in agentPresets.test.ts.
 */

import type {
  AgentProfile,
  AgentRoleKey,
} from './agentProfiles';
import type { ExternalAgentConfig } from './types';

export interface AgentPreset {
  id: string;
  emoji: string;
  /** Role → required sdkBackend of the agent that fills it. */
  roles: Partial<Record<AgentRoleKey, string>>;
}

/** Lead / reviewer / executor always use three distinct families. */
export const AGENT_PRESETS: readonly AgentPreset[] = [
  // Codex plans, Claude reviews, DSH executes, Claude watches.
  { id: 'classic', emoji: '🤝', roles: { lead: 'codex', reviewer: 'claude', executor: 'dsh', monitor: 'claude' } },
  // Same cross-family core, without the optional monitor.
  { id: 'minimal', emoji: '⚡', roles: { lead: 'codex', reviewer: 'claude', executor: 'dsh' } },
  // Claude leads, Codex reviews, DSH executes.
  { id: 'claudeLead', emoji: '🧠', roles: { lead: 'claude', reviewer: 'codex', executor: 'dsh' } },
  // Rotated: DSH reviews and Claude executes (still three distinct families).
  { id: 'mixed', emoji: '🌐', roles: { lead: 'codex', reviewer: 'dsh', executor: 'claude', monitor: 'codex' } },
] as const;

/** Backends available among enabled external agents. */
export function availableBackends(externalAgents: readonly ExternalAgentConfig[]): Set<string> {
  const set = new Set<string>();
  for (const agent of externalAgents) {
    if (agent.enabled !== false && agent.sdkBackend) set.add(agent.sdkBackend);
  }
  return set;
}

/** Presets whose every required backend has a matching enabled agent. */
export function eligiblePresets(
  externalAgents: readonly ExternalAgentConfig[],
): readonly AgentPreset[] {
  const backends = availableBackends(externalAgents);
  return AGENT_PRESETS.filter((preset) =>
    Object.values(preset.roles).every((backend) => backends.has(backend)),
  );
}

/**
 * Build the profiles a preset produces. `labelFor(role)` supplies the localized
 * role label used in the display name. Roles whose backend has no agent are
 * skipped; a preset is applied only when at least one profile is produced.
 */
export function buildPresetProfiles(
  preset: AgentPreset,
  externalAgents: readonly ExternalAgentConfig[],
  labelFor: (role: AgentRoleKey) => string,
  stamp: string = Date.now().toString(36),
): AgentProfile[] {
  const entries: AgentProfile[] = [];
  for (const [role, backend] of Object.entries(preset.roles) as Array<[AgentRoleKey, string]>) {
    const agent = externalAgents.find(
      (item) => item.enabled !== false && item.sdkBackend === backend,
    );
    if (!agent) continue;
    entries.push({
      id: `profile_${stamp}_${role}`,
      displayName: `${preset.emoji} ${agent.name} · ${labelFor(role)}`,
      role,
      agentRef: agent.id,
      family: agent.sdkBackend || undefined,
    });
  }
  return entries;
}
