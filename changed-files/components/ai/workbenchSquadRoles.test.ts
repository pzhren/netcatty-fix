/**
 * Unit tests for workbenchSquadRoles (node:test, framework-free).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSquadRoles } from './workbenchSquadRoles';
import type { SquadRoleLabels } from './workbenchSquadRoles';

const labels: SquadRoleLabels = {
  host: '主导',
  executor: '执行',
  solo: '单 Agent 执行',
  hostDuty: '拆解 · 审查 · 整合',
  defaultModel: 'CLI 默认模型',
  autoSquad: '自动（主持决定）',
};

const base = {
  mode: 'collab' as const,
  currentAgentId: 'catty',
  currentModelLabel: 'GPT-6.1-Luna',
  hostAgentId: 'catty',
  executorAgentIds: ['codex', 'claude'],
  labels,
  agentNameOf: (id: string) => ({ catty: 'Catty', codex: 'Codex', claude: 'Claude' }[id] ?? id),
  agentEmojiOf: () => '🟦',
  modelNameOf: (modelId: string | undefined) => modelId ?? '',
};

test('squad: host + executors with models and counts', () => {
  const roles = buildSquadRoles({
    ...base,
    hostModelId: 'gpt-6.1',
    executorModels: { codex: 'o4-mini' },
  });
  assert.equal(roles.length, 3);
  assert.equal(roles[0].kind, 'host');
  assert.equal(roles[0].emoji, '🎤');
  assert.equal(roles[0].roleLabel, '主导');
  assert.equal(roles[0].modelLabel, 'gpt-6.1');
  assert.equal(roles[0].extraDuty, '拆解 · 审查 · 整合');
  assert.equal(roles[1].kind, 'executor');
  assert.equal(roles[1].agentName, 'Codex');
  assert.equal(roles[1].modelLabel, 'o4-mini');
  assert.equal(roles[2].agentName, 'Claude');
  assert.equal(roles[2].modelLabel, 'CLI 默认模型');
});

test('executor duplicates collapse into one chip with ×N count', () => {
  const roles = buildSquadRoles({
    ...base,
    executorAgentIds: ['codex', 'codex', 'codex', 'claude'],
    executorModels: { codex: 'o4-mini' },
  });
  const codex = roles.filter((r) => r.agentId === 'codex');
  assert.equal(codex.length, 1);
  assert.equal(codex[0].count, 3);
  assert.equal(roles.filter((r) => r.agentId === 'claude').length, 1);
});

test('no squad: single agent fallback with current model', () => {
  const roles = buildSquadRoles({ ...base, hostAgentId: '', executorAgentIds: [] });
  assert.equal(roles.length, 1);
  assert.equal(roles[0].kind, 'solo');
  assert.equal(roles[0].emoji, '🎯');
  assert.equal(roles[0].agentName, 'Catty');
  assert.equal(roles[0].modelLabel, 'GPT-6.1-Luna');
});

test('host model missing falls back to current model label', () => {
  const roles = buildSquadRoles({ ...base, hostModelId: undefined });
  assert.equal(roles[0].modelLabel, 'GPT-6.1-Luna');
});

test('smart mode with squad still shows roles; empty squad shows autoSquad hint', () => {
  const roles = buildSquadRoles({ ...base, mode: 'smart' });
  assert.ok(roles.some((r) => r.kind === 'host'));
  const auto = buildSquadRoles({
    ...base,
    mode: 'smart',
    hostAgentId: '',
    executorAgentIds: [],
    autoSquad: true,
  });
  assert.equal(auto.length, 1);
  assert.equal(auto[0].emoji, '🪄');
  assert.equal(auto[0].roleLabel, '自动（主持决定）');
});
