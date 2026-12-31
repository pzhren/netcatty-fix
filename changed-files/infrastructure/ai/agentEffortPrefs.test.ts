// 验证模型与推理强度拆分后的独立存储、写入剥离与运行时合成。
// 2026-12-26 用户要求「模型 + 推理强度双下拉拆分」。
import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  get length(): number {
    return this.map.size;
  }
}

const globalRef = globalThis as unknown as { localStorage?: Storage; window?: unknown };
globalRef.localStorage = new MemoryStorage() as unknown as Storage;
globalRef.window = {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
};

const {
  composeAgentModelSelection,
  effortLevelsForModel,
  readAgentEffort,
  writeAgentEffort,
  splitModelEffort,
  isKnownEffort,
} = await import('./agentEffortPrefs');
const { readGlobalAgentModels, writeGlobalAgentModel, writeGlobalAgentModels } =
  await import('./globalAgentModels');

const PRESETS = [
  { id: 'group/openaiclaude', name: 'free-最强-国外 · routing group', thinkingLevels: ['low', 'medium', 'high', 'xhigh'], defaultThinkingLevel: 'medium' },
  { id: 'gpt-5.5', name: 'GPT-5.5', thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'high' },
];

test('writing a model strips any legacy /effort suffix from both model stores', () => {
  writeGlobalAgentModel('discovered_codex', 'group/openaiclaude/medium');
  assert.equal(readGlobalAgentModels()['discovered_codex'], 'group/openaiclaude');

  writeGlobalAgentModels({
    discovered_claude: 'group/openaiclaude/xhigh',
    discovered_kimi: 'gpt-5.5/low',
  });
  assert.equal(readGlobalAgentModels()['discovered_claude'], 'group/openaiclaude');
  assert.equal(readGlobalAgentModels()['discovered_kimi'], 'gpt-5.5');
});

test('effort is stored independently and does not alter the model map', () => {
  writeGlobalAgentModel('discovered_codex', 'group/openaiclaude');
  writeAgentEffort('discovered_codex', 'xhigh');
  assert.equal(readAgentEffort('discovered_codex'), 'xhigh');
  assert.equal(readGlobalAgentModels()['discovered_codex'], 'group/openaiclaude');

  writeAgentEffort('discovered_codex', '');
  assert.equal(readAgentEffort('discovered_codex'), '');
});

test('composeAgentModelSelection combines a pure model id with independent effort', () => {
  assert.equal(
    composeAgentModelSelection({ modelId: 'group/openaiclaude', effort: 'high' }),
    'group/openaiclaude/high',
  );
  assert.equal(
    composeAgentModelSelection({ modelId: 'group/openaiclaude', effort: 'xhigh', presets: PRESETS }),
    'group/openaiclaude/xhigh',
  );
});

test('composeAgentModelSelection falls back to legacy suffix then preset default', () => {
  assert.equal(
    composeAgentModelSelection({ modelId: 'group/openaiclaude/medium', effort: '' }),
    'group/openaiclaude/medium',
    'legacy installs keep their effort until explicitly changed',
  );
  assert.equal(
    composeAgentModelSelection({ modelId: 'group/openaiclaude', effort: '', presets: PRESETS }),
    'group/openaiclaude/medium',
    'preset default effort keeps the previous default behaviour',
  );
});

test('independent effort overrides a legacy suffix', () => {
  assert.equal(
    composeAgentModelSelection({ modelId: 'group/openaiclaude/medium', effort: 'low' }),
    'group/openaiclaude/low',
  );
});

test('effortLevelsForModel respects preset thinkingLevels', () => {
  assert.deepEqual(effortLevelsForModel(PRESETS, 'gpt-5.5'), ['low', 'medium', 'high']);
  assert.deepEqual(effortLevelsForModel(PRESETS, 'unknown-gateway-model'), ['low', 'medium', 'high', 'xhigh']);
});

test('splitModelEffort only splits recognized effort tokens', () => {
  assert.deepEqual(splitModelEffort('group/openaiclaude'), { modelId: 'group/openaiclaude', effort: '' });
  assert.deepEqual(splitModelEffort('group/openaiclaude/medium'), { modelId: 'group/openaiclaude', effort: 'medium' });
  assert.equal(isKnownEffort('xhigh'), true);
  assert.equal(isKnownEffort('openaiclaude'), false);
});
