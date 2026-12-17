import type { ExternalAgentConfig } from "../../infrastructure/ai/types";
import { getExternalAgentSdkBackend } from "../../infrastructure/ai/managedAgents";

export function findEnabledExternalAgent(
  agents: ExternalAgentConfig[],
  agentId: string,
): ExternalAgentConfig | undefined {
  return agents.find((agent) =>
    agent.id === agentId &&
    agent.enabled &&
    agent.available !== false &&
    Boolean(getExternalAgentSdkBackend(agent)));
}

export function canSendWithAgent(
  agentId: string,
  agents: ExternalAgentConfig[],
): boolean {
  return agentId === "catty" || Boolean(findEnabledExternalAgent(agents, agentId));
}

/**
 * Squad / collaborator dispatch (and every agent list UI as of 2026-12-07)
 * is stricter than the raw send guard.
 *
 * The full-catalog fallback (2026-12-06) keeps every known CLI in derived
 * state as a `catalogOnly: true` placeholder so Settings can show/enable it,
 * but a squad actually hands work to its members — and so does the agent
 * switcher / @mention picker, since selecting an undetected CLI would just
 * fail at send time. All of them list Catty (built-in) plus agents that are
 * enabled AND truly detected by the main-process CLI probe.
 *
 * IMPORTANT (2026-12-07): `catalogOnly` means "no stored config", NOT "not
 * installed". A CLI that is installed but was never opened in Settings (e.g.
 * DeepSeek Harness / Kimi) remains `catalogOnly` yet is fully runnable. So when
 * the live probe result is available (`detectedIds`) it is authoritative; only
 * before the probe settles do we fall back to the conservative `!catalogOnly`
 * check to keep placeholders hidden on first paint.
 */
export function canJoinSquad(
  agentId: string,
  agents: ExternalAgentConfig[],
  detectedIds?: ReadonlySet<string> | null,
): boolean {
  if (agentId === "catty") return true;
  const found = agents.find((agent) =>
    agent.id === agentId &&
    agent.enabled &&
    Boolean(getExternalAgentSdkBackend(agent)));
  if (!found) return false;
  if (found.manuallyDisabled) return false;
  // A live probe is authoritative. Cursor can be installed but not logged in,
  // so its stored config may be `available:false`; the squad editor must still
  // show it because the user explicitly enabled a detected runtime.
  if (detectedIds?.has(agentId)) return true;
  if (found.catalogOnly) return false;
  return found.available !== false;
}
