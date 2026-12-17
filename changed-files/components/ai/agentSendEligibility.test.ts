import test from 'node:test';
import assert from 'node:assert/strict';

import { canJoinSquad, canSendWithAgent, findEnabledExternalAgent } from './agentSendEligibility';
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';

const agents: ExternalAgentConfig[] = [
  {
    id: 'enabled-agent',
    name: 'Enabled Agent',
    command: '/usr/local/bin/enabled-agent',
    sdkBackend: 'codex',
    enabled: true,
  },
  {
    id: 'disabled-agent',
    name: 'Disabled Agent',
    command: '/usr/local/bin/disabled-agent',
    sdkBackend: 'codex',
    enabled: false,
  },
  {
    id: 'missing-backend-agent',
    name: 'Missing Backend Agent',
    command: '/usr/local/bin/missing-backend-agent',
    enabled: true,
  },
  {
    id: 'unavailable-agent',
    name: 'Unavailable Agent',
    command: '/usr/local/bin/unavailable-agent',
    sdkBackend: 'cursor',
    enabled: true,
    available: false,
  },
  {
    // Full-catalog fallback placeholder: enabled + available but never detected.
    id: 'discovered_undetected',
    name: 'Undetected Placeholder',
    command: 'undetected',
    sdkBackend: 'grok',
    enabled: true,
    available: true,
    catalogOnly: true,
  },
  {
    // Explicitly disabled placeholder — even a live probe must not revive it.
    id: 'discovered_disabled_placeholder',
    name: 'Disabled Placeholder',
    command: 'disabled-placeholder',
    sdkBackend: 'dsh',
    enabled: true,
    available: true,
    catalogOnly: true,
    manuallyDisabled: true,
  },
];

test('canSendWithAgent allows Catty and enabled external agents', () => {
  assert.equal(canSendWithAgent('catty', agents), true);
  assert.equal(canSendWithAgent('enabled-agent', agents), true);
});

test('canSendWithAgent blocks missing or disabled external agents', () => {
  assert.equal(canSendWithAgent('disabled-agent', agents), false);
  assert.equal(canSendWithAgent('missing-backend-agent', agents), false);
  assert.equal(canSendWithAgent('unavailable-agent', agents), false);
  assert.equal(canSendWithAgent('missing-agent', agents), false);
});

test('findEnabledExternalAgent ignores disabled external agents', () => {
  assert.equal(findEnabledExternalAgent(agents, 'enabled-agent')?.name, 'Enabled Agent');
  assert.equal(findEnabledExternalAgent(agents, 'disabled-agent'), undefined);
});

test('canSendWithAgent still allows the catalog-only placeholder (send guard only)', () => {
  // The send-path guard is intentionally permissive; every agent *list* UI
  // (switcher / @mention / squad / model config) now filters with canJoinSquad
  // + the live probe, so undetected placeholders are never offered (2026-12-07).
  assert.equal(canSendWithAgent('discovered_undetected', agents), true);
});

test('canJoinSquad excludes undetected catalog-only placeholders', () => {
  assert.equal(canJoinSquad('catty', agents), true);
  assert.equal(canJoinSquad('enabled-agent', agents), true);
  assert.equal(canJoinSquad('discovered_undetected', agents), false);
});

test('canJoinSquad still excludes disabled / unavailable / backend-less agents', () => {
  assert.equal(canJoinSquad('disabled-agent', agents), false);
  assert.equal(canJoinSquad('unavailable-agent', agents), false);
  assert.equal(canJoinSquad('missing-backend-agent', agents), false);
});

test('canJoinSquad trusts the live probe for enabled-but-unavailable runtimes', () => {
  // Cursor is the real case: installed + enabled, but `available:false` until
  // CLI login. The squad editor must still show the detected runtime.
  const detected = new Set(['unavailable-agent']);
  assert.equal(canJoinSquad('unavailable-agent', agents, detected), true);
  assert.equal(canJoinSquad('unavailable-agent', agents, new Set()), false);
});

test('canJoinSquad uses live probe result for catalog-only placeholders', () => {
  // A CLI that IS installed but has no stored config stays catalogOnly. When
  // the live probe reports it, it must join the squad (2026-12-07: dsh/kimi).
  const detected = new Set(['enabled-agent', 'discovered_undetected']);
  assert.equal(canJoinSquad('discovered_undetected', agents, detected), true);
  // An installed-but-unprobed placeholder is still excluded.
  assert.equal(canJoinSquad('discovered_undetected', agents, new Set()), false);
  // Real stored configs stay eligible even if the probe misses them transiently.
  assert.equal(canJoinSquad('enabled-agent', agents, new Set()), true);
  // Explicitly disabled placeholders never join, even if the probe sees them.
  const withDisabled = new Set([...detected, 'discovered_disabled_placeholder']);
  assert.equal(canJoinSquad('discovered_disabled_placeholder', agents, withDisabled), false);
});
