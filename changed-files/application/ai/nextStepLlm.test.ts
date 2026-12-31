import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNextStepLlmPrompt, parseNextStepLlmResponse } from './nextStepLlm';

test('parseNextStepLlmResponse parses clean JSON array', () => {
  const out = parseNextStepLlmResponse('["渲染这次任务的离线 MP4 视频", "推进 T1.4 到 T2.1 协议挂接", "把改动装机验证"]');
  assert.deepEqual(out, ['渲染这次任务的离线 MP4 视频', '推进 T1.4 到 T2.1 协议挂接', '把改动装机验证']);
});

test('parseNextStepLlmResponse strips markdown fences, numbering and filters status tags', () => {
  const raw = '```json\n["1. 先修好失败的单测 ✅", "「把这次改动整理成更新说明」", "物理与任务目标：完全成功 ✅", "在空闲 GPU 上渲染离线视频。"]\n```';
  const out = parseNextStepLlmResponse(raw);
  assert.ok(out.includes('先修好失败的单测') === false, 'strips numbering then filters ✅ status tag');
  assert.ok(out.includes('把这次改动整理成更新说明'));
  assert.ok(out.includes('在空闲 GPU 上渲染离线视频'));
  for (const item of out) assert.ok(!item.includes('✅'));
});

test('parseNextStepLlmResponse falls back to line parsing when JSON is broken', () => {
  const out = parseNextStepLlmResponse('["未完成项...",\n- 先把 diff 发到本地终端会话\n- 再继续检查边界情况\n```');
  assert.deepEqual(out, ['先把 diff 发到本地终端会话', '再继续检查边界情况']);
});

test('buildNextStepLlmPrompt truncates long replies preserving the ending next steps', () => {
  const reply = 'A'.repeat(4000) + '\n下一步建议：请执行具体的端到端验证步骤XYZ';
  const prompt = buildNextStepLlmPrompt('帮我检查代码', reply);
  assert.ok(prompt.includes('帮我检查代码'));
  assert.ok(prompt.includes('端到端验证步骤XYZ'));
  assert.ok(prompt.length < 9000);
});

import { resolveNextStepCandidates } from './nextStepLlm';
import type { ProviderConfig } from '../../infrastructure/ai/types';

test('resolveNextStepCandidates prioritizes Catty dedicated provider and strips /effort suffix', () => {
  const pcl = { id: 'pcl', name: 'PCL', providerId: 'custom', baseURL: 'https://llmapi.pcl.ac.cn/v1', defaultModel: 'DeepSeek-V4.1-Flash-1017' } as ProviderConfig;
  const magpie = { id: 'magpie', name: 'Magpie', providerId: 'custom', baseURL: 'http://127.0.0.1:3425/v1', defaultModel: 'auto' } as ProviderConfig;
  const out = resolveNextStepCandidates({
    providers: [pcl, magpie],
    agentProviderMap: { catty: 'magpie' },
    agentModelMap: { catty: 'group/smart-split/high', discovered_claude: 'group/openaiclaude' },
    activeProvider: null,
    activeModelId: 'auto',
  });
  assert.equal(out[0]?.provider.id, 'magpie');
  assert.equal(out[0]?.modelId, 'group/smart-split');
  // group/openaiclaude keeps its non-effort segment intact when active model uses it
  const out2 = resolveNextStepCandidates({
    providers: [pcl, magpie],
    activeProvider: magpie,
    activeModelId: 'group/openaiclaude',
  });
  assert.equal(out2[0]?.provider.id, 'magpie');
  assert.equal(out2[0]?.modelId, 'group/openaiclaude');
});
