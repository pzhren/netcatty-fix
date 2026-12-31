// 行为测试：「主持模型应用到全部」把主持 Agent 的模型下发给其他 Agent。
// 2026-12-26 用户反馈：点按钮后所有 Agent 变成「CLI 默认模型」。
import test from 'node:test';
import assert from 'node:assert/strict';

// 最小 localStorage 替身（globalAgentModels 直接读写 localStorage）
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
const originalLocalStorage = globalRef.localStorage;
const originalWindow = globalRef.window;
globalRef.localStorage = new MemoryStorage() as unknown as Storage;
globalRef.window = {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
};

const { readGlobalAgentModels, writeGlobalAgentModel, writeGlobalAgentModels } =
  await import('../../infrastructure/ai/globalAgentModels');
const { readHostCollabConfig } = await import('../../infrastructure/ai/hostCollab');

test('the lead agent model reaches every executor and both stores stay in sync', () => {
  // 主持 agent = codex（模型 group/openaiclaude，推理强度独立配置 medium）
  writeGlobalAgentModel('discovered_codex', 'group/openaiclaude/medium');
  writeGlobalAgentModel('discovered_claude', 'workbuddy/auto/medium');
  writeGlobalAgentModel('discovered_kimi', 'workbuddy/auto');

  const models = readGlobalAgentModels();
  assert.equal(models['discovered_codex'], 'group/openaiclaude', 'model stores keep pure ids');

  // 这就是 applyHostModelToAll 的核心：主持 agent 的模型 → 全部执行 Agent
  const hostAgentId = 'discovered_codex';
  const hostModelId = models[hostAgentId] || '';
  assert.equal(hostModelId, 'group/openaiclaude', 'the lead model must be non-empty');

  const targets = ['discovered_claude', 'discovered_kimi', 'discovered_dsh'];
  writeGlobalAgentModels(Object.fromEntries(targets.map((id) => [id, hostModelId])));

  const after = readGlobalAgentModels();
  for (const id of targets) {
    assert.equal(
      after[id],
      'group/openaiclaude',
      `${id} must receive the lead model, not fall back to the CLI default`,
    );
  }
  assert.notEqual(after['discovered_claude'], '', 'no row may be left on the CLI default');

  // hostCollab.executorModels 是协作模式读的镜像，必须同步
  const collab = readHostCollabConfig();
  assert.equal(collab.executorModels?.['discovered_claude'], 'group/openaiclaude');
  assert.equal(collab.executorModels?.['discovered_kimi'], 'group/openaiclaude');
  assert.equal(collab.executorModels?.['discovered_dsh'], 'group/openaiclaude');
});

test('the lead model id is never empty when the lead agent has a model set', () => {
  writeGlobalAgentModel('discovered_codex', 'gpt-5');
  const models = readGlobalAgentModels();
  const hostAgentId = 'discovered_codex';
  assert.ok(models[hostAgentId], 'a lead agent with a model must expose a non-empty id');
});

test.after(() => {
  globalRef.localStorage = originalLocalStorage;
  globalRef.window = originalWindow;
});
