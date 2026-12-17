/**
 * Full catalog of the external CLI agents Netcatty knows how to drive.
 *
 * Every work mode (smart / supervisor / autonomous / collaboration) exposes
 * this catalog by default. A CLI that is installed but fails an auth probe
 * (e.g. Cursor Agent CLI reporting `unauthenticated`) must still be visible
 * and selectable — detection is a hint, not a gate on the picker.
 *
 * Catalog entries are *virtual*: they live only in the derived React state and
 * are stripped before any localStorage write. As soon as Settings or discovery
 * writes a real ExternalAgentConfig for a backend, that real config wins and
 * the placeholder disappears.
 */
import type { ExternalAgentConfig, CursorAuthMode } from './types';
import { matchesManagedAgentConfig, type ManagedAgentKey } from './managedAgents';

export interface AgentCatalogEntry {
  key: ManagedAgentKey;
  name: string;
  icon: string;
  command: string;
  args: string[];
  cursorAuthMode?: CursorAuthMode;
}

/** Keep in sync with AGENT_DEFAULTS (settings) + ManagedAgentKey. */
export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  { key: 'codex', name: 'Codex CLI', icon: 'openai', command: 'codex', args: ['exec', '--full-auto', '--json', '{prompt}'] },
  { key: 'claude', name: 'Claude Code', icon: 'claude', command: 'claude', args: ['-p', '--output-format', 'text', '{prompt}'] },
  { key: 'copilot', name: 'GitHub Copilot CLI', icon: 'copilot', command: 'copilot', args: ['-p', '{prompt}'] },
  // The install shim is `cursor-agent` (bare `agent` collides with other CLIs).
  { key: 'cursor', name: 'Cursor', icon: 'cursor', command: 'cursor-agent', args: ['{prompt}'], cursorAuthMode: 'cli-login' },
  { key: 'codebuddy', name: 'CodeBuddy Code', icon: 'codebuddy', command: 'codebuddy', args: [] },
  { key: 'opencode', name: 'OpenCode', icon: 'opencode', command: 'opencode', args: [] },
  { key: 'grok', name: 'Grok Build', icon: 'grok', command: 'grok', args: [] },
  { key: 'dsh', name: 'DeepSeek Harness', icon: 'dsh', command: 'dsh', args: [] },
  { key: 'kimi', name: 'Kimi CLI', icon: 'kimi', command: 'kimi', args: [] },
  { key: 'qwen', name: 'Qwen Code', icon: 'qwen', command: 'qwen', args: [] },
  { key: 'zcode', name: 'ZCode', icon: 'zcode', command: 'zcode', args: [] },
] as const;

export function buildCatalogAgent(entry: AgentCatalogEntry): ExternalAgentConfig {
  return {
    id: `discovered_${entry.key}`,
    name: entry.name,
    command: entry.command,
    args: [...entry.args],
    icon: entry.icon,
    sdkBackend: entry.key,
    enabled: true,
    available: true,
    catalogOnly: true,
    ...(entry.cursorAuthMode ? { cursorAuthMode: entry.cursorAuthMode } : {}),
  };
}

/** True when a stored config already represents this backend. */
function hasStoredAgent(agents: readonly ExternalAgentConfig[], key: ManagedAgentKey): boolean {
  const id = `discovered_${key}`;
  return agents.some((agent) => agent.id === id || matchesManagedAgentConfig(agent, key));
}

/**
 * Merge persisted configs with the full catalog. Stored entries keep their
 * order and values (including `enabled: false` / `available: false`); missing
 * backends are appended as virtual placeholders.
 */
export function mergeAgentCatalog(stored: readonly ExternalAgentConfig[] | null | undefined): ExternalAgentConfig[] {
  const real = (Array.isArray(stored) ? stored : []).filter((agent) => !agent.catalogOnly);
  const out: ExternalAgentConfig[] = [...real];
  for (const entry of AGENT_CATALOG) {
    if (hasStoredAgent(real, entry.key)) continue;
    out.push(buildCatalogAgent(entry));
  }
  return out;
}

/** Remove virtual placeholders before persisting / syncing. */
export function stripCatalogOnly(agents: readonly ExternalAgentConfig[] | null | undefined): ExternalAgentConfig[] {
  return (Array.isArray(agents) ? agents : []).filter((agent) => !agent.catalogOnly);
}
