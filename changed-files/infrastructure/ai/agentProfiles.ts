/**
 * AgentProfile — one configurable instance of an external agent (or Catty)
 * bound to a collaboration role, plus the SupervisorProfile that selects the
 * hub brain. Pure data + helpers only; persistence wiring lives in
 * application/state so this module stays renderer/main agnostic.
 *
 * Design contract (multi-agent framework v4):
 * - Roles are policy labels, not hard-wired CLIs. Any ExternalAgentConfig
 *   entry (including multiple instances of the same CLI) can hold any role.
 * - `lead`  : planning + user-facing interface; writes acceptance criteria,
 *             never judges its own acceptance.
 * - `reviewer`: independent acceptance; read-only + test execution, issues
 *             verdicts (`pass` | `plan_defect` | `execution_defect`).
 * - `executor`: full tools, serial execution.
 * - `monitor`: optional, no write tools, stall alerts.
 * - Family constraint: lead / reviewer / executor must span at least two
 *   model families (`family` is derived from ExternalAgentConfig.sdkBackend
 *   at creation time and stored on the profile).
 */

export type AgentRoleKey = 'lead' | 'reviewer' | 'executor' | 'monitor';

export type AgentPermissionMode = 'readonly' | 'confirm' | 'auto';

export interface AgentProfile {
  /** Stable unique id, e.g. `profile_codex_lead`. */
  id: string;
  displayName: string;
  role: AgentRoleKey;
  /** ExternalAgentConfig.id the profile drives, or 'catty' for the built-in agent. */
  agentRef: string;
  /** Optional model override applied on top of the referenced agent config. */
  modelId?: string;
  /** Wire family (sdkBackend) snapshot for cross-family constraint checks. */
  family?: string;
  /** Optional permission tightening. Defaults come from the role. */
  permissionMode?: AgentPermissionMode;
}

export interface SupervisorProfile {
  /** 'catty' = built-in brain (default); 'agent' = a configured AgentProfile drives the hub. */
  kind: 'catty' | 'agent';
  /** Required when kind === 'agent': the AgentProfile.id acting as hub brain. */
  profileId?: string;
  /** Optional model override for the hub brain. */
  modelId?: string;
}

export const AGENT_ROLES: readonly AgentRoleKey[] = ['lead', 'reviewer', 'executor', 'monitor'];

/** Roles the pipeline cannot start without; monitor is optional. */
export const REQUIRED_ROLES: readonly AgentRoleKey[] = ['lead', 'reviewer', 'executor'];

export const DEFAULT_AGENT_PERMISSION_MODE: Record<AgentRoleKey, AgentPermissionMode> = {
  lead: 'readonly',
  reviewer: 'readonly',
  executor: 'auto',
  monitor: 'readonly',
};

export function isValidAgentRole(value: unknown): value is AgentRoleKey {
  return value === 'lead' || value === 'reviewer' || value === 'executor' || value === 'monitor';
}

export function getProfilePermissionMode(profile: Pick<AgentProfile, 'role' | 'permissionMode'>): AgentPermissionMode {
  return profile.permissionMode ?? DEFAULT_AGENT_PERMISSION_MODE[profile.role];
}

function clampText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Display names are user-authored text and must round-trip verbatim.
 * Do NOT trim or fall back to the id here: persistence normalizes on every
 * write, so an empty name mid-edit would immediately be replaced by the id
 * (making the name impossible to clear) and spaces would be swallowed.
 * Only length-clamp; an empty string is a legitimate (in-progress) value.
 */
function clampDisplayName(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * Normalize an arbitrary (e.g. imported JSON) value into an AgentProfile.
 * Returns null when the shape is unusable. Trims and length-clamps text,
 * coerces ids, drops unknown fields.
 */
export function normalizeAgentProfile(value: unknown): AgentProfile | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = clampText(raw.id, 80);
  const agentRef = clampText(raw.agentRef, 80);
  if (!id || !agentRef) return null;
  const roleRaw = raw.role;
  if (!isValidAgentRole(roleRaw)) return null;
  const profile: AgentProfile = {
    id,
    displayName: clampDisplayName(raw.displayName, 80),
    role: roleRaw,
    agentRef,
  };
  const modelId = clampText(raw.modelId, 120);
  if (modelId) profile.modelId = modelId;
  const family = clampText(raw.family, 40);
  if (family) profile.family = family;
  const permissionMode = raw.permissionMode;
  if (permissionMode === 'readonly' || permissionMode === 'confirm' || permissionMode === 'auto') {
    profile.permissionMode = permissionMode;
  }
  return profile;
}

/**
 * Normalize a profile list: drops invalid entries and duplicate ids.
 * Order is preserved (first occurrence wins for duplicate ids).
 */
export function normalizeAgentProfiles(value: unknown): AgentProfile[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: AgentProfile[] = [];
  for (const entry of value) {
    const profile = normalizeAgentProfile(entry);
    if (!profile || seen.has(profile.id)) continue;
    seen.add(profile.id);
    out.push(profile);
  }
  return out;
}

export interface RoleCoverage {
  readonly lead: AgentProfile | null;
  readonly reviewer: AgentProfile | null;
  readonly executor: AgentProfile | null;
  readonly monitor: AgentProfile | null;
}

export function resolveRoleCoverage(profiles: readonly AgentProfile[]): RoleCoverage {
  const pick = (role: AgentRoleKey): AgentProfile | null =>
    profiles.find((profile) => profile.role === role) ?? null;
  return { lead: pick('lead'), reviewer: pick('reviewer'), executor: pick('executor'), monitor: pick('monitor') };
}

export interface FamilyViolation {
  readonly leftProfileId: string;
  readonly rightProfileId: string;
  readonly reason: string;
}

function familyOf(profile: AgentProfile | null): string | null {
  return profile?.family || null;
}

/**
 * Validate the cross-family constraint: reviewer must differ from executor
 * (adversarial axis 1) and from lead (adversarial axis 2, so plan_defect
 * judgments stay neutral). Missing family metadata (e.g. 'catty' refs) is
 * tolerated — the check only fires when both sides declare a family.
 */
export function checkFamilyConstraints(coverage: RoleCoverage): FamilyViolation[] {
  const violations: FamilyViolation[] = [];
  const pairs: Array<[AgentProfile | null, AgentProfile | null, string]> = [
    [coverage.reviewer, coverage.executor, 'reviewer vs executor'],
    [coverage.reviewer, coverage.lead, 'reviewer vs lead'],
  ];
  for (const [left, right, label] of pairs) {
    const leftFamily = familyOf(left);
    const rightFamily = familyOf(right);
    if (!left || !right || !leftFamily || !rightFamily) continue;
    if (leftFamily === rightFamily) {
      violations.push({
        leftProfileId: left.id,
        rightProfileId: right.id,
        reason: `${label} share model family "${leftFamily}"`,
      });
    }
  }
  return violations;
}

export function normalizeSupervisorProfile(value: unknown): SupervisorProfile {
  if (typeof value !== 'object' || value === null) return { kind: 'catty' };
  const raw = value as Record<string, unknown>;
  const modelId = clampText(raw.modelId, 120);
  if (raw.kind === 'agent' && typeof raw.profileId === 'string' && raw.profileId.trim()) {
    const profile: SupervisorProfile = { kind: 'agent', profileId: raw.profileId.trim().slice(0, 80) };
    if (modelId) profile.modelId = modelId;
    return profile;
  }
  return modelId ? { kind: 'catty', modelId } : { kind: 'catty' };
}

/** Default profile set used to seed the settings UI before the user configures anything. */
export function createDefaultAgentProfiles(families: {
  lead: string;
  reviewer: string;
  executor: string;
  monitor?: string;
}): AgentProfile[] {
  const profiles: AgentProfile[] = [
    { id: 'profile_lead', displayName: 'Lead', role: 'lead', agentRef: families.lead },
    { id: 'profile_reviewer', displayName: 'Reviewer', role: 'reviewer', agentRef: families.reviewer },
    { id: 'profile_executor', displayName: 'Executor', role: 'executor', agentRef: families.executor },
  ];
  if (families.monitor) {
    profiles.push({ id: 'profile_monitor', displayName: 'Monitor', role: 'monitor', agentRef: families.monitor });
  }
  return profiles;
}
