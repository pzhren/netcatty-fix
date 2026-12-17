import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_PRESETS,
  availableBackends,
  buildPresetProfiles,
  eligiblePresets,
} from './agentPresets.ts';
import {
  checkFamilyConstraints,
  normalizeAgentProfiles,
  resolveRoleCoverage,
} from './agentProfiles.ts';
import type { ExternalAgentConfig } from './types.ts';

const agents: ExternalAgentConfig[] = [
  { id: 'discovered_codex', name: 'Codex CLI', command: 'codex', sdkBackend: 'codex', enabled: true },
  { id: 'discovered_claude', name: 'Claude Code', command: 'claude', sdkBackend: 'claude', enabled: true },
  { id: 'discovered_dsh', name: 'DeepSeek Harness', command: 'dsh', sdkBackend: 'dsh', enabled: true },
];

const labelFor = (role: string) => role;

test('every preset is compliant with the cross-family constraint', () => {
  // Regression: an earlier "classic" preset gave lead and reviewer the same
  // family (codex), which tripped the yellow warning the instant it applied.
  for (const preset of AGENT_PRESETS) {
    const built = normalizeAgentProfiles(buildPresetProfiles(preset, agents, labelFor, 't1'));
    const violations = checkFamilyConstraints(resolveRoleCoverage(built));
    assert.deepEqual(
      violations,
      [],
      `preset "${preset.id}" produced a family violation: ${JSON.stringify(violations)}`,
    );
  }
});

test('every preset covers lead, reviewer and executor', () => {
  for (const preset of AGENT_PRESETS) {
    const built = buildPresetProfiles(preset, agents, labelFor, 't1');
    const roles = built.map((p) => p.role).sort();
    assert.ok(roles.includes('lead'), `${preset.id} missing lead`);
    assert.ok(roles.includes('reviewer'), `${preset.id} missing reviewer`);
    assert.ok(roles.includes('executor'), `${preset.id} missing executor`);
  }
});

test('built profiles carry the family snapshot and a stable id per role', () => {
  const built = buildPresetProfiles(AGENT_PRESETS[0], agents, labelFor, 'abc');
  assert.deepEqual(
    built.map((p) => [p.role, p.agentRef, p.family]),
    [
      ['lead', 'discovered_codex', 'codex'],
      ['reviewer', 'discovered_claude', 'claude'],
      ['executor', 'discovered_dsh', 'dsh'],
      ['monitor', 'discovered_claude', 'claude'],
    ],
  );
  assert.deepEqual(built.map((p) => p.id), [
    'profile_abc_lead', 'profile_abc_reviewer', 'profile_abc_executor', 'profile_abc_monitor',
  ]);
});

test('eligiblePresets hides combos whose backend is unavailable', () => {
  assert.equal(eligiblePresets(agents).length, AGENT_PRESETS.length);
  const onlyDsh = agents.filter((a) => a.sdkBackend === 'dsh');
  assert.deepEqual(eligiblePresets(onlyDsh), []);
  assert.deepEqual([...availableBackends(onlyDsh)], ['dsh']);
});

test('buildPresetProfiles skips roles with no matching enabled agent', () => {
  const noReviewer = agents.filter((a) => a.sdkBackend !== 'claude');
  const built = buildPresetProfiles(AGENT_PRESETS[1], noReviewer, labelFor, 'x');
  assert.deepEqual(built.map((p) => p.role), ['lead', 'executor']);
  const disabled = agents.map((a) => (a.sdkBackend === 'dsh' ? { ...a, enabled: false } : a));
  assert.equal(buildPresetProfiles(AGENT_PRESETS[2], disabled, labelFor, 'x').some((p) => p.role === 'executor'), false);
});
