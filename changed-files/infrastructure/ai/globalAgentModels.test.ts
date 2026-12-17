/**
 * Unit tests for infrastructure/ai/globalAgentModels.ts (node:test, no DOM).
 * Run: node --import tsx --test infrastructure/ai/globalAgentModels.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// --- minimal DOM stubs -----------------------------------------------------
const store = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
};
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageStub, configurable: true, writable: true,
});

if (typeof (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent === 'undefined') {
  class FakeCustomEvent<T> extends Event {
    detail: T | undefined;
    constructor(type: string, init?: { detail?: T }) {
      super(type);
      this.detail = init?.detail;
    }
  }
  Object.defineProperty(globalThis, 'CustomEvent', {
    value: FakeCustomEvent, configurable: true, writable: true,
  });
}
Object.defineProperty(globalThis, 'window', {
  value: new EventTarget(), configurable: true, writable: true,
});

import {
  mergeGlobalAgentModels,
  readAgentModelMap,
  readGlobalAgentModels,
  writeGlobalAgentModel,
  writeGlobalAgentModels,
  mirrorAgentModelToHostCollab,
  subscribeGlobalAgentModels,
  GLOBAL_AGENT_MODELS_EVENT,
  AGENT_MODEL_OVERRIDES_EVENT,
} from './globalAgentModels';
import {
  readHostCollabConfig,
  writeHostCollabConfig,
  HOST_COLLAB_CONFIG_KEY,
  HOST_COLLAB_CONFIG_CHANGED_EVENT,
} from './hostCollab';
import { STORAGE_KEY_AI_AGENT_MODEL_MAP } from '../config/storageKeys';

function reset(): void {
  store.clear();
}

function storedMap(): Record<string, string> {
  return JSON.parse(store.get(STORAGE_KEY_AI_AGENT_MODEL_MAP) ?? '{}') as Record<string, string>;
}

test('mergeGlobalAgentModels: agentModelMap wins, executorModels fills gaps, blanks dropped', () => {
  const merged = mergeGlobalAgentModels(
    { codex: 'gpt-5.6', claude: '' },
    { codex: 'o4-mini', claude: 'sonnet-4', gemini: 'gemini-3', qwen: '' },
  );
  assert.deepEqual(merged, { codex: 'gpt-5.6', claude: 'sonnet-4', gemini: 'gemini-3' });
  assert.deepEqual(mergeGlobalAgentModels(undefined, undefined), {});
});

test('readAgentModelMap ignores non-string / empty values', () => {
  reset();
  store.set(STORAGE_KEY_AI_AGENT_MODEL_MAP, JSON.stringify({
    codex: 'gpt-5.6', claude: '', gemini: 42, qwen: null,
  }));
  assert.deepEqual(readAgentModelMap(), { codex: 'gpt-5.6' });
});

test('writeGlobalAgentModel writes BOTH stores and preserves other collab fields', () => {
  reset();
  writeHostCollabConfig({
    hostAgentId: 'codex', executorAgentIds: ['claude'], maxRounds: 3,
    parallel: false, hostModelId: 'o3',
  });
  writeGlobalAgentModel('claude', 'claude-opus-4-6');

  assert.equal(storedMap().claude, 'claude-opus-4-6');
  const cfg = readHostCollabConfig();
  assert.equal(cfg.executorModels?.claude, 'claude-opus-4-6');
  assert.equal(cfg.hostAgentId, 'codex');
  assert.equal(cfg.maxRounds, 3);
  assert.equal(cfg.parallel, false);
  assert.equal(cfg.hostModelId, 'o3');
  assert.equal(readGlobalAgentModels().claude, 'claude-opus-4-6');
});

test('writeGlobalAgentModel with empty model clears the override but keeps map key explicit', () => {
  reset();
  writeGlobalAgentModel('codex', 'gpt-5.6');
  writeGlobalAgentModel('codex', '');
  assert.equal(storedMap().codex, '');
  assert.equal(readHostCollabConfig().executorModels, undefined);
  assert.equal(readGlobalAgentModels().codex, undefined);
  assert.deepEqual(readAgentModelMap(), {});
});

test('writeGlobalAgentModels batch-mirrors every agent without clobbering', () => {
  reset();
  writeGlobalAgentModels({ codex: 'gpt-5.6', claude: 'sonnet-4', gemini: 'gemini-3' });
  assert.deepEqual(readHostCollabConfig().executorModels, {
    codex: 'gpt-5.6', claude: 'sonnet-4', gemini: 'gemini-3',
  });
  assert.deepEqual(readGlobalAgentModels(), {
    codex: 'gpt-5.6', claude: 'sonnet-4', gemini: 'gemini-3',
  });
});

test('writeGlobalAgentModels keeps untouched agents already in storage', () => {
  reset();
  store.set(STORAGE_KEY_AI_AGENT_MODEL_MAP, JSON.stringify({ codex: 'gpt-5.6', qwen: 'qwen-max' }));
  writeGlobalAgentModels({ codex: 'o4-mini' });
  assert.deepEqual(storedMap(), { codex: 'o4-mini', qwen: 'qwen-max' });
});

test('mirrorAgentModelToHostCollab mirrors only, never touches agentModelMap', () => {
  reset();
  store.set(STORAGE_KEY_AI_AGENT_MODEL_MAP, JSON.stringify({ codex: 'gpt-5.6' }));
  mirrorAgentModelToHostCollab('codex', 'o4-mini');
  assert.deepEqual(storedMap(), { codex: 'gpt-5.6' });
  assert.equal(readHostCollabConfig().executorModels?.codex, 'o4-mini');
});

test('legacy executorModels-only config is visible through readGlobalAgentModels', () => {
  reset();
  store.set(HOST_COLLAB_CONFIG_KEY, JSON.stringify({
    hostAgentId: 'codex', executorAgentIds: ['claude'], maxRounds: 2, parallel: true,
    executorModels: { claude: 'sonnet-4' },
  }));
  assert.equal(readGlobalAgentModels().claude, 'sonnet-4');
});

test('writes broadcast both events and subscribers are notified', () => {
  reset();
  let globalHits = 0;
  let overrideHits = 0;
  let subHits = 0;
  const onGlobal = () => { globalHits += 1; };
  const onOverride = () => { overrideHits += 1; };
  window.addEventListener(GLOBAL_AGENT_MODELS_EVENT, onGlobal);
  window.addEventListener(AGENT_MODEL_OVERRIDES_EVENT, onOverride);
  const unsubscribe = subscribeGlobalAgentModels(() => { subHits += 1; });
  writeGlobalAgentModel('claude', 'sonnet-4');
  assert.equal(globalHits, 1);
  assert.equal(overrideHits, 1);
  assert.ok(subHits >= 1);
  window.removeEventListener(GLOBAL_AGENT_MODELS_EVENT, onGlobal);
  window.removeEventListener(AGENT_MODEL_OVERRIDES_EVENT, onOverride);
  unsubscribe();
});

test('hostCollab config changes also wake subscribers', () => {
  reset();
  let hits = 0;
  const unsubscribe = subscribeGlobalAgentModels(() => { hits += 1; });
  window.dispatchEvent(new CustomEvent(HOST_COLLAB_CONFIG_CHANGED_EVENT));
  assert.equal(hits, 1);
  unsubscribe();
});
