/**
 * Tests for the role policy-pack prompts and the consult contract.
 * jsdom-free: pure string/data assertions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_ROLE_PROMPTS,
  INTER_AGENT_FORMAT_RULES,
  CONSULT_SYSTEM_PROMPT,
  buildAgentRolePrompt,
  clampConsultText,
} from './agentRolePrompts';

test('every role prompt forbids persona/honorifics in inter-agent messages', () => {
  for (const role of ['lead', 'reviewer', 'executor', 'monitor'] as const) {
    const prompt = AGENT_ROLE_PROMPTS[role];
    assert.match(prompt, /禁止出现人称与寒暄/, `${role} must carry the machine-format rule`);
    assert.match(prompt, /不写「主人」/);
    assert.match(prompt, /面向用户的消息/, `${role} must scope persona to user-facing only`);
  }
});

test('lead prompt writes acceptance criteria but never judges its own acceptance', () => {
  const prompt = AGENT_ROLE_PROMPTS.lead;
  assert.match(prompt, /书面验收标准/);
  assert.match(prompt, /不参与验收判定/);
  assert.match(prompt, /怎么验收/);
});

test('reviewer prompt pins the verdict contract and evidence rule', () => {
  const prompt = AGENT_ROLE_PROMPTS.reviewer;
  for (const needle of ['pass', 'execution_defect', 'plan_defect', '验收标准原文', '禁止「感觉不对」']) {
    assert.ok(prompt.includes(needle), `reviewer prompt missing: ${needle}`);
  }
});

test('buildAgentRolePrompt composes role duties + shared rules deterministically', () => {
  const prompt = buildAgentRolePrompt('executor');
  assert.equal(prompt, [
    ...[
      '【职责：执行者】',
      '- 你持有完整工具，按任务卡执行；串行执行，一次只处理一张卡。',
      '- 回报必须包含：改动摘要（≤80 字）、关键 diff 要点、自测结果；回报不等于验收通过。',
    ],
    '',
    INTER_AGENT_FORMAT_RULES,
    // USER_PERSONA_RULES content
    '【面向用户的消息格式】',
    '- 只有面向用户的消息才使用对话人格；按应用惯例以「主人」称呼用户。',
    '- 面向用户的消息同样先给一行结论，再展开细节。',
  ].join('\n'));
});

test('consult contract is read-only and machine-format', () => {
  assert.match(CONSULT_SYSTEM_PROMPT, /只读快问/);
  assert.match(CONSULT_SYSTEM_PROMPT, /不产生新任务/);
  assert.match(CONSULT_SYSTEM_PROMPT, /禁止人称与寒暄/);
  assert.match(CONSULT_SYSTEM_PROMPT, /≤80 字的机器摘要/);
});

test('clampConsultText trims and length-clamps non-strings safely', () => {
  assert.equal(clampConsultText('  hi  '), 'hi');
  assert.equal(clampConsultText(42), '');
  assert.equal(clampConsultText('a'.repeat(10), 4), 'aaaa');
});
