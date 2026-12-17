/**
 * workbenchSquadRoles — pure derivation of "current working combination".
 *
 * Turns the shared hostCollab squad config + current assistant mode into a
 * compact list of roles (host / executors / single agent) with their models,
 * which the composer footer renders so a task always shows WHO does WHAT with
 * WHICH model. Framework-free so it can be unit-tested with node:test.
 */
import type { AiAssistantMode } from '../../application/state/supervisorLayoutPrefs';

export type SquadRoleKind = 'host' | 'executor' | 'solo';

export interface SquadRole {
  /** Stable key for React lists and CDP assertions. */
  key: string;
  kind: SquadRoleKind;
  /** Role emoji (colored, per user preference). */
  emoji: string;
  /** Human-readable role label. */
  roleLabel: string;
  agentId: string;
  agentName: string;
  agentEmoji: string;
  modelLabel: string;
  /** Parallel instance count for the same agent id. */
  count: number;
  /** Host also owns review / integrate in collab flow. */
  extraDuty?: string;
}

export interface SquadRoleLabels {
  host: string;
  executor: string;
  solo: string;
  hostDuty: string;
  defaultModel: string;
  autoSquad: string;
}

export interface BuildSquadRolesInput {
  mode: AiAssistantMode;
  currentAgentId: string;
  currentModelLabel: string;
  hostAgentId: string;
  executorAgentIds: string[];
  hostModelId?: string;
  executorModels?: Record<string, string>;
  autoSquad?: boolean;
  labels: SquadRoleLabels;
  agentNameOf: (id: string) => string;
  /** Legacy emoji provider; optional now that the UI renders official icons. */
  agentEmojiOf?: (id: string) => string;
  /** Resolve a stored model id to a display name; empty -> default label. */
  modelNameOf: (modelId: string | undefined, agentId: string) => string;
}

/**
 * - collab / supervisor with a configured squad: 🎤 host + ⚡ executors.
 * - smart / auto with a configured squad: still show it (smart may route into
 *   supervisor / collab, so the same combination is what will be dispatched).
 * - no squad (default direct chat): 🎯 single executor = current agent.
 */
export function buildSquadRoles(input: BuildSquadRolesInput): SquadRole[] {
  const {
    mode, currentAgentId, currentModelLabel, hostAgentId, executorAgentIds,
    hostModelId, executorModels, autoSquad, labels,
    agentNameOf, agentEmojiOf, modelNameOf,
  } = input;

  const counts = new Map<string, number>();
  for (const id of executorAgentIds) {
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const hasSquad = !!hostAgentId || counts.size > 0;

  if (!hasSquad) {
    // 🪄 Auto squad: the host picks executors at runtime, so no fixed roster.
    if (autoSquad) {
      return [{
        key: 'auto-squad',
        kind: 'solo',
        emoji: '🪄',
        roleLabel: labels.autoSquad,
        agentId: currentAgentId,
        agentName: agentNameOf(currentAgentId),
        agentEmoji: agentEmojiOf?.(currentAgentId) ?? '',
        modelLabel: currentModelLabel || labels.defaultModel,
        count: 1,
      }];
    }
    return [{
      key: 'solo',
      kind: 'solo',
      emoji: '🎯',
      roleLabel: labels.solo,
      agentId: currentAgentId,
      agentName: agentNameOf(currentAgentId),
      agentEmoji: agentEmojiOf?.(currentAgentId) ?? '',
      modelLabel: currentModelLabel || labels.defaultModel,
      count: 1,
    }];
  }

  const roles: SquadRole[] = [];
  if (hostAgentId) {
    roles.push({
      key: 'host',
      kind: 'host',
      emoji: '🎤',
      roleLabel: labels.host,
      agentId: hostAgentId,
      agentName: agentNameOf(hostAgentId),
      agentEmoji: agentEmojiOf?.(hostAgentId) ?? '',
      modelLabel: hostModelId
        ? modelNameOf(hostModelId, hostAgentId)
        : (currentModelLabel || labels.defaultModel),
      count: 1,
      extraDuty: (mode === 'collab' || mode === 'supervisor') ? labels.hostDuty : undefined,
    });
  }

  for (const [id, count] of counts) {
    roles.push({
      key: `executor-${id}`,
      kind: 'executor',
      emoji: '⚡',
      roleLabel: labels.executor,
      agentId: id,
      agentName: agentNameOf(id),
      agentEmoji: agentEmojiOf?.(id) ?? '',
      modelLabel: executorModels?.[id]
        ? modelNameOf(executorModels[id], id)
        : labels.defaultModel,
      count,
    });
  }

  return roles;
}
