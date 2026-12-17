import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_COLLAB_CONFIG,
  buildRevisionUserPrompt,
  buildReviewUserPrompt,
  parseReviewVerdict,
  pickReviewerAgentId,
  readCollabConfig,
  recordReviewRound,
  runCollabLoop,
  writeCollabConfig,
  type CollabStats,
} from './workbenchCollab';

const AGENTS = [
  { id: 'codex', enabled: true },
  { id: 'claude', enabled: true },
  { id: 'gemini', enabled: true },
];

test('pickReviewerAgentId never returns the executor and handles empty pool', () => {
  assert.equal(pickReviewerAgentId('codex', [], { strategy: 'effect', manualReviewerAgentId: '' }, {}), null);
  assert.equal(pickReviewerAgentId('codex', [AGENTS[0]], { strategy: 'effect', manualReviewerAgentId: '' }, {}), null);
});

test('manual strategy honors the picked reviewer or fails closed', () => {
  assert.equal(pickReviewerAgentId('codex', AGENTS, { strategy: 'manual', manualReviewerAgentId: 'gemini' }, {}), 'gemini');
  assert.equal(pickReviewerAgentId('codex', AGENTS, { strategy: 'manual', manualReviewerAgentId: 'codex' }, {}), null);
  assert.equal(pickReviewerAgentId('codex', AGENTS, { strategy: 'manual', manualReviewerAgentId: 'missing' }, {}), null);
});

test('effect strategy prefers the best historical pass rate', () => {
  const stats: CollabStats = {
    claude: { pass: 8, defect: 2, roundsSum: 12 },
    gemini: { pass: 1, defect: 4, roundsSum: 20 },
  };
  assert.equal(pickReviewerAgentId('codex', AGENTS, { strategy: 'effect', manualReviewerAgentId: '' }, stats), 'claude');
});

test('effect strategy falls back to random when there is no history', () => {
  const picked = pickReviewerAgentId('codex', AGENTS, { strategy: 'effect', manualReviewerAgentId: '' }, {});
  assert.ok(picked === 'claude' || picked === 'gemini');
});

test('parseReviewVerdict detects machine verdicts', () => {
  const pass = parseReviewVerdict('verdict: pass\n执行完整，覆盖了断连重试。');
  assert.equal(pass.verdict, 'pass');
  assert.equal(pass.parsed, true);
  const defect = parseReviewVerdict('verdict: execution_defect\n1. 未处理超时\n2. 路径硬编码');
  assert.equal(defect.verdict, 'execution_defect');
  assert.equal(defect.parsed, true);
});

test('parseReviewVerdict detects Chinese markers', () => {
  assert.equal(parseReviewVerdict('【不通过】缺少回滚步骤').verdict, 'execution_defect');
  assert.equal(parseReviewVerdict('审查通过，任务完成。').verdict, 'pass');
});

test('parseReviewVerdict defaults to pass when unparsed', () => {
  const result = parseReviewVerdict('看起来还行，风格不错。');
  assert.equal(result.verdict, 'pass');
  assert.equal(result.parsed, false);
});

test('collab config round-trips and clamps invalid values', { skip: typeof localStorage === 'undefined' ? 'no localStorage in node' : false }, () => {
  writeCollabConfig({ enabled: true, strategy: 'random', manualReviewerAgentId: 'gemini', maxRounds: 3 });
  assert.deepEqual(readCollabConfig(), { enabled: true, strategy: 'random', manualReviewerAgentId: 'gemini', maxRounds: 3 });
  writeCollabConfig({ enabled: false, strategy: 'bogus' as never, manualReviewerAgentId: '', maxRounds: 9 as never });
  const clamped = readCollabConfig();
  assert.equal(clamped.strategy, 'effect');
  assert.equal(clamped.maxRounds, 2);
  writeCollabConfig(DEFAULT_COLLAB_CONFIG);
});

test('recordReviewRound accumulates reviewer stats', () => {
  let stats: CollabStats = {};
  stats = recordReviewRound(stats, 'claude', true, 2);
  stats = recordReviewRound(stats, 'claude', false, 3);
  assert.deepEqual(stats.claude, { pass: 1, defect: 1, roundsSum: 5 });
});

test('runCollabLoop passes on round 1 when the reviewer approves', async () => {
  const calls: Array<[string, string]> = [];
  const result = await runCollabLoop({
    task: '写一个重启脚本',
    executorAgentId: 'codex',
    reviewerAgentId: 'claude',
    maxRounds: 2,
    deps: {
      runTurn: async (agentId, _system, user) => {
        calls.push([agentId, user]);
        if (agentId === 'codex') return '#!/bin/bash\nrestart';
        return 'verdict: pass\n理由：完整。';
      },
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.rounds.length, 1);
  assert.ok(result.finalText.includes('restart'));
  assert.deepEqual(calls.map((c) => c[0]), ['codex', 'claude']);
});

test('runCollabLoop bounces back to the executor with feedback and stops when pass', async () => {
  let execCalls = 0;
  const result = await runCollabLoop({
    task: '任务',
    executorAgentId: 'codex',
    reviewerAgentId: 'claude',
    maxRounds: 2,
    deps: {
      runTurn: async (agentId, _system, user) => {
        if (agentId === 'codex') {
          execCalls += 1;
          return execCalls === 1 ? '草稿 v1' : '修订稿 v2';
        }
        if (execCalls === 1) return 'verdict: execution_defect\n1. 修复 X';
        return 'verdict: pass\nOK';
      },
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.rounds.length, 2);
  assert.equal(result.finalText, '修订稿 v2');
  assert.equal(result.rounds[1].executorText, '修订稿 v2');
  assert.ok(result.rounds[0].reviewText.includes('修复 X'));
});

test('runCollabLoop reports progress for execute and review phases', async () => {
  const progress: string[] = [];
  await runCollabLoop({
    task: '任务',
    executorAgentId: 'codex',
    reviewerAgentId: 'claude',
    maxRounds: 1,
    deps: {
      runTurn: async () => 'verdict: pass',
    },
    onProgress: (p) => progress.push(`${p.round}:${p.phase}`),
  });
  assert.deepEqual(progress, ['1:execute', '1:review']);
});

test('prompts embed task, draft and feedback', () => {
  const revision = buildRevisionUserPrompt({ task: 'T', draft: 'D', feedback: 'F1\nF2', round: 2 });
  assert.ok(revision.includes('【任务】'));
  assert.ok(revision.includes('D'));
  assert.ok(revision.includes('F1'));
  assert.ok(revision.includes('第 1 轮'));
  assert.ok(buildReviewUserPrompt({ task: 'T', draft: 'D', round: 1 }).includes('D'));
});
