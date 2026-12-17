/**
 * Settings → AI → Agents enable/disable support.
 *
 * The full agent catalog (2026-12-06) shows every known CLI even when it was
 * not detected. Disabling an agent therefore has to turn the *virtual*
 * placeholder into a real persisted config — otherwise the catalog merge would
 * immediately re-add an enabled placeholder. `manuallyDisabled` marks an
 * explicit user choice so re-detection never silently re-enables the agent.
 */
import type { ExternalAgentConfig } from '../../../../infrastructure/ai/types';
import { AGENT_CATALOG, buildCatalogAgent, mergeAgentCatalog } from '../../../../infrastructure/ai/agentCatalog';
import { matchesManagedAgentConfig, type ManagedAgentKey } from '../../../../infrastructure/ai/managedAgents';
import { AGENT_DEFAULTS } from './types';

/** Prefer the canonical `discovered_<key>` entry, then any equivalent config. */
export function findManagedAgentConfig(
  agents: readonly ExternalAgentConfig[] | null | undefined,
  key: ManagedAgentKey,
): ExternalAgentConfig | undefined {
  const list = Array.isArray(agents) ? agents : [];
  return list.find((agent) => agent.id === `discovered_${key}`)
    ?? list.find((agent) => matchesManagedAgentConfig(agent, key));
}

function catalogDefaults(key: ManagedAgentKey): Partial<ExternalAgentConfig> {
  const entry = AGENT_CATALOG.find((item) => item.key === key);
  if (entry) {
    const { catalogOnly: _virtual, ...real } = buildCatalogAgent(entry);
    return real;
  }
  const defaults = AGENT_DEFAULTS[key];
  return defaults
    ? { ...defaults, id: `discovered_${key}`, command: key }
    : { id: `discovered_${key}`, name: key, command: key };
}

/**
 * Persist the user's enable choice for one managed CLI.
 * `detected` should reflect the current probe result; it only refreshes the
 * `available` hint and never overrides the enable choice itself.
 */
export function setManagedAgentEnabled(
  agents: readonly ExternalAgentConfig[] | null | undefined,
  key: ManagedAgentKey,
  enabled: boolean,
  detected = false,
): ExternalAgentConfig[] {
  const list = Array.isArray(agents) ? agents : [];
  const next = {
    ...catalogDefaults(key),
    ...(findManagedAgentConfig(list, key) ?? {}),
    id: `discovered_${key}`,
    command: findManagedAgentConfig(list, key)?.command || catalogDefaults(key).command || key,
    enabled,
    ...(detected || (findManagedAgentConfig(list, key)?.available ?? false)
      ? { available: true }
      : {}),
  } as ExternalAgentConfig;
  delete next.catalogOnly;
  if (enabled) {
    delete next.manuallyDisabled;
  } else {
    next.manuallyDisabled = true;
  }
  const existing = findManagedAgentConfig(list, key);
  if (!existing) return [...list, next];
  return list.map((agent) => (agent === existing || matchesManagedAgentConfig(agent, key) ? next : agent));
}

/** Effective enabled state after the full-catalog fallback is applied. */
export function isManagedAgentEnabled(
  agents: readonly ExternalAgentConfig[] | null | undefined,
  key: ManagedAgentKey,
): boolean {
  const found = findManagedAgentConfig(mergeAgentCatalog(agents), key);
  return !!found && found.enabled !== false && found.manuallyDisabled !== true;
}
