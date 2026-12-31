import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEMANTIC_MODE_SYSTEM,
  buildSemanticModePrompt,
  parseSemanticMode,
  fallbackModeDecision,
  resolveHostAgentForMode,
  resolveSemanticModeHosts,
  type SemanticMode,
} from './semanticModeRouter';

test('system contract forbids length/punctuation heuristics', () => {
  assert.match(SEMANTIC_MODE_SYSTEM, /语义意图/);
  assert.match(SEMANTIC_MODE_SYSTEM, /严禁按句子长短|不要按形式|不要按长度/);
  assert.match(SEMANTIC_MODE_SYSTEM, /"mode":"auto\|supervisor\|collab"/);
  assert.match(SEMANTIC_MODE_SYSTEM, /拿不准时一律选 auto/);
});

test('prompt carries the task and asks for JSON only', () => {
  const p = buildSemanticModePrompt('在吗？今天几号？天气如何');
  assert.match(p, /在吗？今天几号？天气如何/);
  assert.match(p, /只输出模式判定的 JSON/);
});

test('parseSemanticMode accepts all three valid modes', () => {
  const modes: SemanticMode[] = ['auto', 'supervisor', 'collab'];
  for (const mode of modes) {
    const d = parseSemanticMode(`{"mode":"${mode}","reason":"因为测试"}`);
    assert.ok(d, `should parse ${mode}`);
    assert.equal(d.mode, mode);
    assert.equal(d.reason, '因为测试');
    assert.equal(d.source, 'brain');
  }
});

test('parseSemanticMode handles fenced JSON and Chinese aliases', () => {
  assert.equal(parseSemanticMode('```json\n{"mode":"自主","reason":"多步"}\n```')?.mode, 'supervisor');
  assert.equal(parseSemanticMode('{"mode":"并行"}')?.mode, 'collab');
  assert.equal(parseSemanticMode('监管')?.mode, 'auto');
});

test('parseSemanticMode rejects empty / invalid / invalid-mode replies', () => {
  assert.equal(parseSemanticMode(''), null);
  assert.equal(parseSemanticMode('一些无关的回答'), null);
  assert.equal(parseSemanticMode('{"mode":"unknown"}'), null);
  assert.equal(parseSemanticMode('{"reason":"只有理由没有模式"}'), null);
});

test('fallback is conservative auto (never misroutes a short ask)', () => {
  const d = fallbackModeDecision();
  assert.equal(d.mode, 'auto');
  assert.equal(d.source, 'fallback');
});

test('resolveHostAgentForMode picks enabled+available host and its model', () => {
  const agents = [
    { id: 'codex', enabled: true, available: true },
    { id: 'host-a', enabled: true, available: true },
  ] as any;
  const found = resolveHostAgentForMode({
    externalAgents: agents,
    agentModelMap: { 'host-a': 'gpt-x' },
    hostAgentId: 'host-a',
  });
  assert.ok(found);
  assert.equal(found.agent.id, 'host-a');
  assert.equal(found.modelId, 'gpt-x');
});

test('resolveHostAgentForMode returns null when host missing/disabled/no agents', () => {
  const agents = [{ id: 'host-a', enabled: false, available: true }] as any;
  assert.equal(resolveHostAgentForMode({
    externalAgents: agents, agentModelMap: {}, hostAgentId: 'host-a',
  }), null);
  assert.equal(resolveHostAgentForMode({
    externalAgents: undefined, agentModelMap: {}, hostAgentId: 'host-a',
  }), null);
  assert.equal(resolveHostAgentForMode({
    externalAgents: [{ id: 'host-a', enabled: true, available: true }] as any,
    agentModelMap: {}, hostAgentId: 'not-there',
  }), null);
});

test('resolveSemanticModeHosts puts configured host first and keeps other usable agents as fallbacks', () => {
  const agents = [
    { id: 'claude', enabled: true, available: true },
    { id: 'codex', enabled: true, available: true },
    { id: 'off', enabled: false, available: true },
    { id: 'not-installed', enabled: true, available: false },
  ] as any;
  const hosts = resolveSemanticModeHosts({
    externalAgents: agents, agentModelMap: { claude: 'c-model' }, hostAgentId: 'codex',
  });
  assert.deepEqual(hosts.map((h) => h.agent.id), ['codex', 'claude']);
  assert.equal(hosts[1].modelId, 'c-model');
});

test('parseSemanticMode finds JSON embedded in reasoning prose (reasoning-only models)', () => {
  const reasoning = '分析一下任务意图。该任务可并行拆成三份独立报告，判定为 collab。\n{"mode":"collab","reason":"三台巡检互相独立"}';
  assert.equal(parseSemanticMode(reasoning)?.mode, 'collab');
});

test('the exact regression case would be decided by semantics, not by ' +
  'the removed clause-count rule', () => {
  // 旧规则：按标点切出 3 段就判 supervisor —— 这是被移除的判据。
  const sentence = '在吗？今天几号？天气如何';
  const clauses = sentence.split(/[。；;！？!?，,\n]/).filter((p) => p.trim().length > 0);
  assert.equal(clauses.length, 3, 'sanity: the sentence still splits into 3 clauses');
  // 新契约明确禁止把这当作复杂任务的依据。
  assert.match(SEMANTIC_MODE_SYSTEM, /即使一句话里连问几个独立小问题，也仍是 auto/);
  // 主代理若回答 auto，解析结果就是 auto（而非规则强推的 supervisor）。
  assert.equal(parseSemanticMode('{"mode":"auto","reason":"只是几句日常问答"}')?.mode, 'auto');
});
