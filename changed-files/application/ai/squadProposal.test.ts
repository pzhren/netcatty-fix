import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SQUAD_PROPOSAL_SYSTEM,
  buildSquadProposalPrompt,
  localSquadProposal,
  parseSquadProposal,
} from './squadProposal';

const IDS = ['catty', 'discovered_codex', 'discovered_claude', 'discovered_cursor'];

test('buildSquadProposalPrompt lists only enabled agent ids and the task', () => {
  const prompt = buildSquadProposalPrompt({
    task: '检查最近的改动是否有问题',
    mode: 'collab',
    agents: [{ id: 'discovered_codex', name: 'Codex CLI' }, { id: 'discovered_claude', name: 'Claude Code' }],
  });
  assert.match(prompt, /检查最近的改动是否有问题/);
  assert.match(prompt, /discovered_codex：Codex CLI/);
  assert.match(prompt, /discovered_claude：Claude Code/);
  assert.match(SQUAD_PROPOSAL_SYSTEM, /executorAgentIds/);
});

test('parseSquadProposal validates host ids and keeps order', () => {
  const reply = '```json\n{"executorAgentIds":["discovered_claude","catty","discovered_claude","hallucinated"],"parallel":true,"reason":"并行检查"}\n```';
  const proposal = parseSquadProposal(reply, IDS);
  assert.deepEqual(proposal?.executorAgentIds, ['discovered_claude', 'catty']);
  assert.equal(proposal?.parallel, true);
  assert.equal(proposal?.reason, '并行检查');
  assert.equal(proposal?.source, 'host');
});

test('parseSquadProposal accepts aliases and Chinese execution mode', () => {
  const proposal = parseSquadProposal(
    '{"agents":[{"id":"discovered_codex"}],"executionMode":"顺序","why":"有依赖"}',
    IDS,
  );
  assert.deepEqual(proposal?.executorAgentIds, ['discovered_codex']);
  assert.equal(proposal?.parallel, false);
  assert.equal(proposal?.reason, '有依赖');
});

test('parseSquadProposal returns null when no allowed id survives', () => {
  assert.equal(parseSquadProposal('{"executorAgentIds":["nope"]}', IDS), null);
  assert.equal(parseSquadProposal('', IDS), null);
});

test('local proposal uses every enabled agent and routing-derived execution mode', () => {
  const parallel = localSquadProposal('同时检查 A、B 两个模块', IDS, 'collab');
  assert.deepEqual(parallel.executorAgentIds, IDS);
  assert.equal(parallel.parallel, true);
  assert.equal(parallel.source, 'local');
  const sequential = localSquadProposal('先跑测试，然后修复问题', IDS, 'smart');
  assert.deepEqual(sequential.executorAgentIds, IDS);
  assert.equal(sequential.parallel, false);
});
