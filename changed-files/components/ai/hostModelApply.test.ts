// 单元验证：「主持模型应用到全部」用主持 Agent 的全局模型下发给其他 Agent。
// 2026-12-26 用户反馈：点按钮后所有 Agent 变成「CLI 默认模型」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const overrides = read('components/ai/AgentModelOverrides.tsx');

test('apply-to-all reads the lead agent model from the global per-agent map', () => {
  // 主持 agent 的模型在全局映射里：models[config.hostAgentId]
  assert.match(
    overrides,
    /const hostAgentId = config\.hostAgentId;/,
    'the lead agent id comes from the shared collab config',
  );
  assert.match(
    overrides,
    /const hostModelId = hostAgentId \? \(models\[hostAgentId\] \|\| ''\) : '';/,
    'the lead model must be read from the global per-agent map',
  );
  assert.ok(
    !/config\.hostModelId \|\| ''/.test(overrides),
    'the legacy hostCollab.hostModelId must not be used (it is always cleared)',
  );
});

test('apply-to-all writes that model to every executor row', () => {
  assert.match(
    overrides,
    /writeGlobalAgentModels\(Object\.fromEntries\(targets\.map\(\(id\) => \[id, hostModelId\]\)\)\)/,
    'every executor row must receive the lead model id',
  );
  assert.match(
    overrides,
    /const targets = rows\.map\(\(row\) => row\.id\);/,
    'the targets are the visible executor rows',
  );
});

test('a missing lead model is reported instead of silently clearing all rows', () => {
  assert.match(overrides, /if \(!hostAgentId \|\| !hostModelId\)/);
  assert.match(overrides, /collab\.console\.hostModelMissing/);
  // 清空所有行的分支必须不存在
  assert.ok(
    !/writeGlobalAgentModels\(Object\.fromEntries\(targets\.map\(\(id\) => \[id, ''\]\)\)\)/.test(overrides),
    'must never write an empty model to every row',
  );
});

test('the lead model picker is editable and writes to the global map', () => {
  assert.match(overrides, /data-squad-host-model-select/);
  assert.ok(
    !/data-squad-host-model-readonly/.test(overrides),
    'the lead model row must not stay read-only',
  );
  assert.match(
    overrides,
    /const setHostModel = \(modelId: string\) => \{[\s\S]{0,240}writeGlobalAgentModel\(hostAgent\.id, modelId\)/,
    'picking a lead model writes the global per-agent map',
  );
});

test('the workbench squad popover offers the same lead model entry', () => {
  const wb = read('components/ai/AiWorkbenchPage.tsx');
  assert.match(wb, /data-ai-workbench-squad-host-model="true"/);
  assert.match(wb, /data-squad-host-model-select/);
  assert.ok(
    !/data-ai-workbench-squad-host-model-readonly/.test(wb),
    'the workbench lead model row must be editable',
  );
  assert.match(wb, /writeGlobalAgentModel\(hostAgentForModel\.id, value\)/);
});

test('the shared model writer keeps agentModelMap and hostCollab.executorModels in sync', () => {
  const models = read('infrastructure/ai/globalAgentModels.ts');
  assert.match(
    models,
    /export function writeGlobalAgentModels\(models: Record<string, string>\)[\s\S]{0,400}writeAgentModelMapPatch\([\s\S]{0,120}applyExecutorModelsPatch\(/,
    'a batch write must update both stores',
  );
});
