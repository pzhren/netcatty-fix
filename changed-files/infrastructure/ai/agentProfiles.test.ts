import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_ROLES,
  REQUIRED_ROLES,
  checkFamilyConstraints,
  createDefaultAgentProfiles,
  getProfilePermissionMode,
  normalizeAgentProfile,
  normalizeAgentProfiles,
  normalizeSupervisorProfile,
  resolveRoleCoverage,
} from './agentProfiles';

test('agentProfiles: normalize drops unusable shapes and clamps text', () => {
  assert.equal(normalizeAgentProfile(null), null);
  assert.equal(normalizeAgentProfile('codex'), null);
  assert.equal(normalizeAgentProfile({ id: 'p1' }), null);
  assert.equal(normalizeAgentProfile({ agentRef: 'discovered_codex' }), null);
  assert.equal(normalizeAgentProfile({ id: 'p1', agentRef: 'x', role: 'boss' }), null);

  const profile = normalizeAgentProfile({
    id: `p${'x'.repeat(120)}`,
    displayName: `d${'y'.repeat(120)}`,
    role: 'lead',
    agentRef: `discovered_${'c'.repeat(120)}`,
    modelId: `m${'z'.repeat(200)}`,
    family: 'codex',
    permissionMode: 'nonsense',
  });
  assert.ok(profile);
  assert.equal(profile.id.length, 80);
  assert.equal(profile.displayName.length, 80);
  assert.equal(profile.agentRef.length, 80);
  assert.equal(profile.modelId!.length, 120);
  assert.equal(profile.family, 'codex');
  assert.equal(profile.permissionMode, undefined);
});

test('agentProfiles: list normalization dedupes ids and keeps order', () => {
  const profiles = normalizeAgentProfiles([
    { id: 'a', displayName: 'A', role: 'lead', agentRef: 'catty' },
    { id: 'a', displayName: 'A2', role: 'reviewer', agentRef: 'x' },
    null,
    { id: 'b', displayName: 'B', role: 'executor', agentRef: 'discovered_dsh', family: 'dsh' },
    { id: 'c', displayName: 'C', role: 'monitor', agentRef: 'discovered_claude', family: 'claude' },
  ]);
  assert.deepEqual(profiles.map((profile) => profile.id), ['a', 'b', 'c']);
  assert.equal(profiles[0].displayName, 'A');
});

test('agentProfiles: role coverage and required-role helpers', () => {
  assert.deepEqual(AGENT_ROLES, ['lead', 'reviewer', 'executor', 'monitor']);
  assert.deepEqual(REQUIRED_ROLES, ['lead', 'reviewer', 'executor']);

  const profiles = normalizeAgentProfiles([
    { id: 'lead', displayName: 'L', role: 'lead', agentRef: 'catty' },
    { id: 'rev', displayName: 'R', role: 'reviewer', agentRef: 'discovered_codex', family: 'codex' },
    { id: 'exe', displayName: 'E', role: 'executor', agentRef: 'discovered_dsh', family: 'dsh' },
    { id: 'mon', displayName: 'M', role: 'monitor', agentRef: 'discovered_claude', family: 'claude' },
  ]);
  const coverage = resolveRoleCoverage(profiles);
  assert.equal(coverage.lead!.id, 'lead');
  assert.equal(coverage.reviewer!.id, 'rev');
  assert.equal(coverage.executor!.id, 'exe');
  assert.equal(coverage.monitor!.id, 'mon');
  assert.deepEqual(checkFamilyConstraints(coverage), []);

  const empty = resolveRoleCoverage([]);
  assert.equal(empty.lead, null);
  assert.equal(empty.monitor, null);
});

test('agentProfiles: family constraint fires per adversarial axis', () => {
  const same = (role: 'lead' | 'reviewer' | 'executor'): Record<string, unknown> => ({
    id: role,
    displayName: role,
    role,
    agentRef: `discovered_${role}`,
    family: 'codex',
  });
  const violating = resolveRoleCoverage(
    normalizeAgentProfiles([same('lead'), same('reviewer'), same('executor')]),
  );
  const violations = checkFamilyConstraints(violating);
  assert.equal(violations.length, 2);
  assert.ok(violations.every((violation) => violation.reason.includes('share model family "codex"')));

  // Missing family metadata (e.g. catty lead) must not produce false violations.
  const cattyLead = { id: 'lead', displayName: 'L', role: 'lead', agentRef: 'catty' };
  const tolerated = resolveRoleCoverage(
    normalizeAgentProfiles([
      cattyLead,
      { id: 'rev', displayName: 'R', role: 'reviewer', agentRef: 'discovered_codex', family: 'codex' },
      { id: 'exe', displayName: 'E', role: 'executor', agentRef: 'discovered_dsh', family: 'dsh' },
    ]),
  );
  assert.deepEqual(checkFamilyConstraints(tolerated), []);
});

test('agentProfiles: permission mode defaults per role', () => {
  assert.equal(getProfilePermissionMode({ role: 'executor' }), 'auto');
  assert.equal(getProfilePermissionMode({ role: 'reviewer' }), 'readonly');
  assert.equal(getProfilePermissionMode({ role: 'lead' }), 'readonly');
  assert.equal(getProfilePermissionMode({ role: 'monitor' }), 'readonly');
  assert.equal(getProfilePermissionMode({ role: 'executor', permissionMode: 'confirm' }), 'confirm');
});

test('agentProfiles: displayName round-trips verbatim (empty + spaces allowed)', () => {
  const base = { id: 'profile_long_id_that_must_not_leak', role: 'lead', agentRef: 'catty' };
  const empty = normalizeAgentProfile({ ...base, displayName: '' });
  assert.equal(empty!.displayName, '', 'an empty name must not be replaced by the id');

  const spaced = normalizeAgentProfile({ ...base, displayName: '  Codex 规划  ' });
  assert.equal(spaced!.displayName, '  Codex 规划  ', 'spaces must survive normalization');

  // Persistence normalizes on every write: re-normalizing must be idempotent,
  // otherwise the input value would drift while the user types.
  const typed = normalizeAgentProfile({ ...base, displayName: '规划助' });
  assert.equal(normalizeAgentProfile(JSON.parse(JSON.stringify(typed)))!.displayName, '规划助');

  const clamped = normalizeAgentProfile({ ...base, displayName: `n${'x'.repeat(120)}` });
  assert.equal(clamped!.displayName.length, 80);
});

test('agentProfiles: supervisor profile normalization falls back to catty', () => {
  assert.deepEqual(normalizeSupervisorProfile(null), { kind: 'catty' });
  assert.deepEqual(normalizeSupervisorProfile({ kind: 'agent', profileId: '  ' }), { kind: 'catty' });
  assert.deepEqual(normalizeSupervisorProfile({ kind: 'agent', profileId: 'profile_lead' }), {
    kind: 'agent',
    profileId: 'profile_lead',
  });
  assert.deepEqual(normalizeSupervisorProfile({ kind: 'catty', modelId: 'gpt-5' }), {
    kind: 'catty',
    modelId: 'gpt-5',
  });
});

test('agentProfiles: default profile set covers required roles', () => {
  const profiles = normalizeAgentProfiles(
    createDefaultAgentProfiles({ lead: 'catty', reviewer: 'discovered_codex', executor: 'discovered_dsh' }),
  );
  const coverage = resolveRoleCoverage(profiles);
  assert.ok(coverage.lead && coverage.reviewer && coverage.executor);
  assert.equal(coverage.monitor, null);
});
