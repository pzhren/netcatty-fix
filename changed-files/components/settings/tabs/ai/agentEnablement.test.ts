import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExternalAgentConfig } from '../../../../infrastructure/ai/types';
import { mergeAgentCatalog, stripCatalogOnly } from '../../../../infrastructure/ai/agentCatalog';
import { buildManagedAgentState } from './managedAgentState';
import { isManagedAgentEnabled, setManagedAgentEnabled } from './agentEnablement';

const cursorConfig: ExternalAgentConfig = {
  id: 'discovered_cursor',
  name: 'Cursor',
  command: 'cursor-agent',
  args: ['{prompt}'],
  sdkBackend: 'cursor',
  enabled: true,
  available: true,
  cursorAuthMode: 'cli-login',
};

test('disabling a catalog placeholder persists a real config that survives the merge', () => {
  const stored = setManagedAgentEnabled([], 'copilot', false, true);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, 'discovered_copilot');
  assert.equal(stored[0].enabled, false);
  assert.equal(stored[0].manuallyDisabled, true);
  assert.equal(stored[0].catalogOnly, undefined);
  assert.equal(stripCatalogOnly(stored).length, 1);
  const merged = mergeAgentCatalog(stored);
  assert.equal(merged.find((a) => a.id === 'discovered_copilot')?.enabled, false);
  assert.equal(isManagedAgentEnabled(stored, 'copilot'), false);
});

test('unconfigured catalog entries stay enabled until explicitly disabled', () => {
  assert.equal(isManagedAgentEnabled([], 'kimi'), true);
  assert.equal(mergeAgentCatalog([]).length, 11);
});

test('disabling a real detected agent preserves its config; enabling clears the tombstone', () => {
  const disabled = setManagedAgentEnabled([cursorConfig], 'cursor', false, true);
  assert.equal(disabled[0].cursorAuthMode, 'cli-login');
  assert.equal(disabled[0].command, 'cursor-agent');
  assert.equal(disabled[0].available, true);
  assert.equal(disabled[0].enabled, false);
  const enabled = setManagedAgentEnabled(disabled, 'cursor', true, true);
  assert.equal(enabled[0].enabled, true);
  assert.equal(enabled[0].manuallyDisabled, undefined);
  assert.equal(isManagedAgentEnabled(enabled, 'cursor'), true);
});

test('re-detection with a bad or good path never silently re-enables a disabled agent', () => {
  const disabled = setManagedAgentEnabled([cursorConfig], 'cursor', false, true);
  const unavailable = buildManagedAgentState(disabled, 'catty', 'cursor', null, 'auto');
  assert.equal(unavailable.agents.find((a) => a.id === 'discovered_cursor')?.enabled, false);
  assert.equal(unavailable.agents.find((a) => a.id === 'discovered_cursor')?.manuallyDisabled, true);
  const available = buildManagedAgentState(disabled, 'catty', 'cursor', {
    path: 'cursor-agent',
    version: '1.0',
    available: true,
    cliLoginOk: true,
  }, 'auto');
  assert.equal(available.agents.find((a) => a.id === 'discovered_cursor')?.enabled, false);
});
