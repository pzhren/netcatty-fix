// 验证智能 / 监管 / 自主三种模式下，模型与推理强度设置解析一致。
// 核心事实：三模式共用同一份全局模型映射 + 独立强度映射，发送前合成
// `<modelId>/<effort>` 给 driver，切换模式不会丢失或串味。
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

const { writeAiAssistantMode, readAiAssistantMode, AI_ASSISTANT_MODES } =
  await import('../../application/state/supervisorLayoutPrefs');
const { readGlobalAgentModels, writeGlobalAgentModel, writeGlobalAgentModels } =
  await import('../../infrastructure/ai/globalAgentModels');
const { readAgentEffort, writeAgentEffort, composeAgentModelSelection } =
  await import('../../infrastructure/ai/agentEffortPrefs');

const PRESETS = [
  { id: 'group/openaiclaude', name: 'free-最强-国外 · routing group', thinkingLevels: ['low', 'medium', 'high', 'xhigh'], defaultThinkingLevel: 'medium' },
  { id: 'gpt-5.5', name: 'GPT-5.5', thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'high' },
];

test('all three assistant modes share the same model + effort state', () => {
  // 模型与强度各自独立写入
  writeGlobalAgentModel('discovered_codex', 'group/openaiclaude');
  writeAgentEffort('discovered_codex', 'xhigh');

  for (const mode of AI_ASSISTANT_MODES) {
    writeAiAssistantMode(mode);
    assert.equal(readAiAssistantMode(), mode);
    assert.equal(readGlobalAgentModels()['discovered_codex'], 'group/openaiclaude');
    assert.equal(readAgentEffort('discovered_codex'), 'xhigh');
    assert.equal(
      composeAgentModelSelection({
        modelId: readGlobalAgentModels()['discovered_codex'],
        effort: readAgentEffort('discovered_codex'),
        presets: PRESETS,
      }),
      'group/openaiclaude/xhigh',
      `${mode} must resolve the same model + effort`,
    );
  }
});

test('effort stays per-agent when host model is applied to all executors', () => {
  writeGlobalAgentModel('discovered_codex', 'group/openaiclaude/medium');
  writeAgentEffort('discovered_codex', 'medium');
  writeAgentEffort('discovered_claude', 'low');
  writeAgentEffort('discovered_kimi', 'high');

  // 「主持模型应用到全部」只写纯模型，不触碰 effort
  const hostModelId = readGlobalAgentModels()['discovered_codex'];
  writeGlobalAgentModels(Object.fromEntries(
    ['discovered_claude', 'discovered_kimi', 'discovered_dsh'].map((id) => [id, hostModelId]),
  ));

  assert.equal(readGlobalAgentModels()['discovered_claude'], 'group/openaiclaude');
  assert.equal(readAgentEffort('discovered_claude'), 'low');
  assert.equal(readAgentEffort('discovered_kimi'), 'high');
  assert.equal(readAgentEffort('discovered_dsh'), '');

  assert.equal(
    composeAgentModelSelection({ modelId: readGlobalAgentModels()['discovered_claude'], effort: readAgentEffort('discovered_claude'), presets: PRESETS }),
    'group/openaiclaude/low',
  );
  assert.equal(
    composeAgentModelSelection({ modelId: readGlobalAgentModels()['discovered_kimi'], effort: readAgentEffort('discovered_kimi'), presets: PRESETS }),
    'group/openaiclaude/high',
  );
  assert.equal(
    composeAgentModelSelection({ modelId: readGlobalAgentModels()['discovered_dsh'], effort: readAgentEffort('discovered_dsh'), presets: PRESETS }),
    'group/openaiclaude/medium',
    'an agent with no independent effort uses the preset default',
  );
});
