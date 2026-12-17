import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_CATALOG,
  buildCatalogAgent,
  mergeAgentCatalog,
  stripCatalogOnly,
} from './agentCatalog';
import type { ExternalAgentConfig } from './types';

const real = (over: Partial<ExternalAgentConfig> = {}): ExternalAgentConfig => ({
  id: 'custom_agent',
  name: 'Custom',
  command: 'C:\\bin\\custom.exe',
  enabled: true,
  available: true,
  sdkBackend: 'custom',
  ...over,
});

test('empty storage still exposes the full 11-agent catalog', () => {
  const merged = mergeAgentCatalog([]);
  assert.equal(merged.length, AGENT_CATALOG.length);
  assert.equal(AGENT_CATALOG.length, 11);
  assert.equal(new Set(merged.map((a) => a.id)).size, merged.length);
  assert.ok(merged.every((a) => a.catalogOnly === true));
  assert.ok(merged.every((a) => a.enabled === true && a.available === true));
  assert.ok(merged.every((a) => Boolean(a.sdkBackend)));
});

test('Cursor placeholder uses the cursor-agent CLI shim and CLI login mode', () => {
  const cursor = buildCatalogAgent(AGENT_CATALOG.find((e) => e.key === 'cursor')!);
  assert.equal(cursor.id, 'discovered_cursor');
  assert.equal(cursor.command, 'cursor-agent');
  assert.equal(cursor.cursorAuthMode, 'cli-login');
  assert.equal(cursor.sdkBackend, 'cursor');
});

test('a stored config with the canonical id wins over the placeholder', () => {
  const stored = real({ id: 'discovered_codex', sdkBackend: 'codex', command: 'C:\\bin\\codex.exe' });
  const merged = mergeAgentCatalog([stored]);
  const codex = merged.filter((a) => a.sdkBackend === 'codex');
  assert.equal(codex.length, 1);
  assert.equal(codex[0].command, 'C:\\bin\\codex.exe');
  assert.equal(codex[0].catalogOnly, undefined);
});

test('a custom-id config with the same backend also wins', () => {
  const stored = real({ id: 'my_cursor', sdkBackend: 'cursor', command: 'agent' });
  const merged = mergeAgentCatalog([stored]);
  assert.equal(merged.filter((a) => a.sdkBackend === 'cursor').length, 1);
  assert.equal(merged.find((a) => a.id === 'my_cursor')?.command, 'agent');
  assert.equal(merged.some((a) => a.id === 'discovered_cursor'), false);
});

test('stored disabled/unavailable flags are never overridden by the catalog', () => {
  const stored = real({ id: 'discovered_grok', sdkBackend: 'grok', enabled: false, available: false });
  const merged = mergeAgentCatalog([stored]);
  const grok = merged.find((a) => a.id === 'discovered_grok');
  assert.equal(grok?.enabled, false);
  assert.equal(grok?.available, false);
  assert.equal(grok?.catalogOnly, undefined);
});

test('stripCatalogOnly removes virtual entries but keeps real configs and ordering', () => {
  const stored = [real({ id: 'a' }), real({ id: 'b' })];
  const merged = mergeAgentCatalog(stored);
  assert.equal(stripCatalogOnly(merged).length, 2);
  assert.deepEqual(stripCatalogOnly(merged).map((a) => a.id), ['a', 'b']);
  assert.deepEqual(stripCatalogOnly([]), []);
  assert.deepEqual(stripCatalogOnly(null), []);
});

test('merge is idempotent and never leaks placeholders into storage', () => {
  const once = mergeAgentCatalog([]);
  const twice = mergeAgentCatalog(stripCatalogOnly(once));
  assert.deepEqual(twice, once);
  assert.deepEqual(stripCatalogOnly(once), []);
});

test('stored entries keep their original order before catalog placeholders', () => {
  const stored = [real({ id: 'first' }), real({ id: 'second' })];
  const merged = mergeAgentCatalog(stored);
  assert.deepEqual(merged.slice(0, 2).map((a) => a.id), ['first', 'second']);
  assert.ok(merged.slice(2).every((a) => a.catalogOnly === true));
});
