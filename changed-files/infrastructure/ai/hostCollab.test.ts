/**
 * Unit tests for infrastructure/ai/hostCollab.ts (node:test, no DOM).
 * Run: node --test infrastructure/ai/hostCollab.test.ts  (via tsx)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parsePlanReply,
  parseHostVerdicts,
  distributeAssignees,
  runHostCollab,
  HOST_COLLAB_CONFIG_KEY,
  readHostCollabConfig,
  writeHostCollabConfig,
  executorInstanceNumber,
  countExecutorInstances,
  autoSquadAssignees,
  autoSquadInstanceNumber,
  type HostCollabProgress,
} from './hostCollab';

test('parsePlanReply: JSON array', () => {
  const text = '```json\n[{"index":0,"title":"封面与目录","brief":"P1-15"},{"index":1,"title":"技术综述","brief":"P16-55"}]\n```';
  const plan = parsePlanReply(text);
  assert.equal(plan.length, 2);
  assert.equal(plan[0].title, '封面与目录');
  assert.equal(plan[1].brief, 'P16-55');
});

test('parsePlanReply: plain JSON', () => {
  const plan = parsePlanReply('[{"title":"A"},{"title":"B"},{"title":"C"}]');
  assert.equal(plan.length, 3);
  assert.equal(plan[2].index, 2);
});

test('parsePlanReply: numbered-line fallback', () => {
  const plan = parsePlanReply('拆解如下：\n1. 第一部分 封面\n2. 第二部分 综述\n3、第三部分 实验');
  assert.equal(plan.length, 3);
  assert.match(plan[2].title, /第三部分/);
});

test('parsePlanReply: caps at 8 items', () => {
  const arr = Array.from({ length: 12 }, (_, i) => ({ title: `t${i}` }));
  assert.equal(parsePlanReply(JSON.stringify(arr)).length, 8);
});

test('parsePlanReply: empty returns []', () => {
  assert.deepEqual(parsePlanReply(''), []);
  assert.deepEqual(parsePlanReply('我无法拆解'), []);
});

test('parseHostVerdicts: JSON array', () => {
  const verdicts = parseHostVerdicts(
    '[{"index":0,"verdict":"pass"},{"index":1,"verdict":"revise","feedback":"编号冲突"}]',
    2,
  );
  assert.equal(verdicts.length, 2);
  assert.equal(verdicts[0].verdict, 'pass');
  assert.equal(verdicts[1].verdict, 'revise');
  assert.equal(verdicts[1].feedback, '编号冲突');
});

test('parseHostVerdicts: missing items default to pass', () => {
  const verdicts = parseHostVerdicts('[{"index":0,"verdict":"pass"}]', 3);
  assert.equal(verdicts.length, 3);
  assert.equal(verdicts[1].verdict, 'pass');
  assert.equal(verdicts[2].verdict, 'pass');
});

test('parseHostVerdicts: line fallback', () => {
  const verdicts = parseHostVerdicts('1: pass\n2: revise 图表编号冲突', 2);
  assert.equal(verdicts[0].verdict, 'pass');
  assert.equal(verdicts[1].verdict, 'revise');
});

test('distributeAssignees: round-robin', () => {
  assert.deepEqual(distributeAssignees(5, ['a', 'b']), ['a', 'b', 'a', 'b', 'a']);
  assert.deepEqual(distributeAssignees(2, []), ['', '']);
});

test('runHostCollab: happy path — plan, parallel execute, review pass, integrate', async () => {
  const turns: Array<{ agent: string; prompt: string }> = [];
  let execCount = 0;
  const result = await runHostCollab({
    task: '做一份 100 页 PPT',
    hostAgentId: 'host',
    executorAgentIds: ['a', 'b'],
    maxRounds: 2,
    parallel: true,
    deps: {
      runTurn: async (agentId, _sys, userPrompt) => {
        turns.push({ agent: agentId, prompt: userPrompt });
        if (agentId === 'host') {
          if (userPrompt.includes('子任务拆解')) return '[{"index":0,"title":"P1","brief":"x"},{"index":1,"title":"P2","brief":"y"}]';
          if (userPrompt.includes('检查结论')) return '[{"index":0,"verdict":"pass"},{"index":1,"verdict":"pass"}]';
          return '整合后的最终成果';
        }
        execCount += 1;
        return `结果 ${execCount}`;
      },
    },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].assigneeAgentId, 'a');
  assert.equal(result.items[1].assigneeAgentId, 'b');
  assert.ok(result.items.every((it) => it.status === 'passed'));
  assert.equal(result.finalText, '整合后的最终成果');
  assert.equal(result.roundsUsed, 1);
  // Turn order: 1 plan + 2 exec + 1 review + 1 integrate.
  assert.equal(turns.length, 5);
});

test('runHostCollab: revise loop bounces only failing items', async () => {
  const execTurns: string[] = [];
  const result = await runHostCollab({
    task: 'T',
    hostAgentId: 'host',
    executorAgentIds: ['a'],
    maxRounds: 2,
    parallel: false,
    deps: {
      runTurn: async (agentId, _sys, userPrompt) => {
        if (agentId === 'host') {
          if (userPrompt.includes('子任务拆解')) return '[{"index":0,"title":"P1","brief":""}]';
          if (userPrompt.includes('检查结论')) {
            return execTurns.length >= 2
              ? '[{"index":0,"verdict":"pass"}]'
              : '[{"index":0,"verdict":"revise","feedback":"修一下"}]';
          }
          return '整合成果';
        }
        execTurns.push(userPrompt);
        return execTurns.length === 1 ? '初稿' : '修订稿';
      },
    },
  });
  // Round 1 review says revise, but round === maxRounds(2) handling: round 2
  // review passes → integrate.
  assert.equal(result.items[0].status, 'passed');
  assert.equal(result.roundsUsed, 2);
  assert.equal(execTurns.length, 2);
  assert.match(execTurns[1], /主持 Agent 的修改意见/);
  assert.match(execTurns[1], /修一下/);
});

test('runHostCollab: maxRounds exhausted marks failed', async () => {
  let reviewCount = 0;
  const result = await runHostCollab({
    task: 'T',
    hostAgentId: 'host',
    executorAgentIds: ['a'],
    maxRounds: 2,
    parallel: true,
    deps: {
      runTurn: async (agentId, _sys, userPrompt) => {
        if (agentId === 'host') {
          if (userPrompt.includes('子任务拆解')) return '[{"index":0,"title":"P1","brief":""}]';
          if (userPrompt.includes('检查结论')) {
            reviewCount += 1;
            return '[{"index":0,"verdict":"revise","feedback":"仍不行"}]';
          }
          return '不应被调用';
        }
        return '稿';
      },
    },
  });
  assert.equal(reviewCount, 2);
  assert.equal(result.items[0].status, 'failed');
  assert.equal(result.items[0].round, 2);
});

test('runHostCollab: unparsable plan returns error', async () => {
  const result = await runHostCollab({
    task: 'T',
    hostAgentId: 'host',
    executorAgentIds: ['a'],
    maxRounds: 1,
    parallel: true,
    deps: { runTurn: async () => '对不起我做不到' },
  });
  assert.match(String(result.error), /plan/);
});

test('runHostCollab: abort during execute', async () => {
  const signal = { aborted: false };
  const progress: HostCollabProgress[] = [];
  const resultPromise = runHostCollab({
    task: 'T',
    hostAgentId: 'host',
    executorAgentIds: ['a'],
    maxRounds: 1,
    parallel: true,
    deps: {
      runTurn: async (agentId) => {
        if (agentId === 'host') return '[{"index":0,"title":"P1","brief":""}]';
        signal.aborted = true;
        return 'x';
      },
    },
    signal,
    onProgress: (p) => progress.push(p),
  });
  const result = await resultPromise;
  assert.equal(result.aborted, true);
});

test('readHostCollabConfig: node env (no localStorage) returns defaults', () => {
  const config = readHostCollabConfig();
  assert.equal(config.maxRounds, 2);
  assert.equal(config.parallel, true);
  assert.deepEqual(config.executorAgentIds, []);
});

test('hostCollab: duplicate executor instances distribute and label correctly', async () => {
  const result = await runHostCollab({
    task: 'T',
    hostAgentId: 'host',
    executorAgentIds: ['codex', 'codex', 'claude'],
    maxRounds: 1,
    parallel: true,
    deps: {
      runTurn: async (agentId, _sys, userPrompt) => {
        if (agentId === 'host') {
          if (userPrompt.includes('子任务拆解')) return '[{"index":0,"title":"A","brief":""},{"index":1,"title":"B","brief":""},{"index":2,"title":"C","brief":""},{"index":3,"title":"D","brief":""}]';
          if (userPrompt.includes('检查结论')) return '[{"index":0,"verdict":"pass"},{"index":1,"verdict":"pass"},{"index":2,"verdict":"pass"},{"index":3,"verdict":"pass"}]';
          return '整合';
        }
        return `done:${agentId}`;
      },
    },
  });
  assert.equal(result.items.length, 4);
  assert.equal(result.items[0].assigneeAgentId, 'codex');
  assert.equal(result.items[0].assigneeInstance, 1);
  assert.equal(result.items[1].assigneeAgentId, 'codex');
  assert.equal(result.items[1].assigneeInstance, 2);
  assert.equal(result.items[2].assigneeAgentId, 'claude');
  assert.equal(result.items[2].assigneeInstance, 1);
  assert.equal(result.items[3].assigneeAgentId, 'codex');
  assert.equal(result.items[3].assigneeInstance, 1); // reuses pool slot #1
});

test('executorInstanceNumber / countExecutorInstances', () => {
  const pool = ['codex', 'claude', 'codex', 'codex'];
  assert.equal(executorInstanceNumber(pool, 'codex', 0), 1);
  assert.equal(executorInstanceNumber(pool, 'codex', 2), 2);
  assert.equal(executorInstanceNumber(pool, 'codex', 3), 3);
  assert.equal(executorInstanceNumber(pool, 'claude', 1), 1);
  assert.equal(countExecutorInstances(pool, 'codex'), 3);
});

test('readHostCollabConfig keeps hostModelId when present (jsdom-style storage)', () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const original = globalThis.localStorage;
  // @ts-expect-error test stub
  globalThis.localStorage = fakeStorage;
  writeHostCollabConfig({ hostAgentId: 'h', executorAgentIds: ['codex', 'codex'], maxRounds: 3, parallel: false, hostModelId: 'gpt-5.2' });
  const cfg = readHostCollabConfig();
  globalThis.localStorage = original;
  assert.equal(cfg.hostModelId, 'gpt-5.2');
  assert.deepEqual(cfg.executorAgentIds, ['codex']);
  assert.equal(cfg.maxRounds, 3);
});

test('readHostCollabConfig dedupes executorAgentIds and preserves order', () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const original = globalThis.localStorage;
  // @ts-expect-error test stub
  globalThis.localStorage = fakeStorage;
  store.set(HOST_COLLAB_CONFIG_KEY, JSON.stringify({
    hostAgentId: 'h',
    executorAgentIds: ['codex', 'catty', 'codex', 'claude', 'codex'],
    maxRounds: 2,
    parallel: true,
  }));
  const cfg = readHostCollabConfig();
  globalThis.localStorage = original;
  assert.deepEqual(cfg.executorAgentIds, ['codex', 'catty', 'claude']);
});

// ---- 🪄 Auto squad ---------------------------------------------------------

test('parsePlanReply: extracts agentId from JSON entries', () => {
  const plan = parsePlanReply('[{"title":"A","brief":"x","agentId":"codex"},{"title":"B","agent":"claude"}]');
  assert.equal(plan.length, 2);
  assert.equal(plan[0].agentId, 'codex');
  assert.equal(plan[1].agentId, 'claude');
});

test('parsePlanReply: entries without agentId have none', () => {
  const plan = parsePlanReply('[{"title":"A"}]');
  assert.equal(plan[0].agentId, undefined);
});

test('autoSquadAssignees: host picks win, unknown ids fall back round-robin', () => {
  const plan = [
    { index: 0, title: 'A', brief: '', agentId: 'codex' },
    { index: 1, title: 'B', brief: '', agentId: 'ghost' },
    { index: 2, title: 'C', brief: '', agentId: 'claude' },
    { index: 3, title: 'D', brief: '' },
  ];
  const assignees = autoSquadAssignees(plan, ['codex', 'claude']);
  assert.deepEqual(assignees, ['codex', 'claude', 'claude', 'claude']);
  assert.deepEqual(autoSquadAssignees(plan, []), ['', '', '', '']);
});

test('autoSquadInstanceNumber: counts occurrences among earlier items', () => {
  const assignees = ['codex', 'claude', 'codex', 'codex'];
  assert.equal(autoSquadInstanceNumber(assignees, 0), 1);
  assert.equal(autoSquadInstanceNumber(assignees, 1), 1);
  assert.equal(autoSquadInstanceNumber(assignees, 2), 2);
  assert.equal(autoSquadInstanceNumber(assignees, 3), 3);
});

test('runHostCollab autoSquad: host assigns executors per subtask', async () => {
  const planPromptSeen: string[] = [];
  const result = await runHostCollab({
    task: '做一份 100 页 PPT',
    hostAgentId: 'host',
    executorAgentIds: ['codex', 'claude', 'kimi'],
    maxRounds: 1,
    parallel: true,
    autoSquad: true,
    executorNames: { codex: 'Codex', claude: 'Claude', kimi: 'Kimi' },
    deps: {
      runTurn: async (agentId, _sys, userPrompt) => {
        if (agentId === 'host') {
          if (userPrompt.includes('子任务拆解')) {
            planPromptSeen.push(userPrompt);
            return '[{"index":0,"title":"A","brief":"","agentId":"codex"},{"index":1,"title":"B","brief":"","agentId":"codex"},{"index":2,"title":"C","brief":"","agentId":"claude"}]';
          }
          if (userPrompt.includes('检查结论')) return '[{"index":0,"verdict":"pass"},{"index":1,"verdict":"pass"},{"index":2,"verdict":"pass"}]';
          return '整合成果';
        }
        return `done:${agentId}`;
      },
    },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].assigneeAgentId, 'codex');
  assert.equal(result.items[0].assigneeInstance, 1);
  assert.equal(result.items[1].assigneeAgentId, 'codex');
  assert.equal(result.items[1].assigneeInstance, 2);
  assert.equal(result.items[2].assigneeAgentId, 'claude');
  assert.equal(result.items[2].assigneeInstance, 1);
  // plan prompt includes the available executor list
  assert.ok(planPromptSeen[0].includes('agentId: codex'));
  assert.ok(planPromptSeen[0].includes('名称: Kimi'));
});

test('readHostCollabConfig keeps autoSquad flag (jsdom-style storage)', () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const original = globalThis.localStorage;
  // @ts-expect-error test stub
  globalThis.localStorage = fakeStorage;
  writeHostCollabConfig({ hostAgentId: 'h', executorAgentIds: [], maxRounds: 2, parallel: true, autoSquad: true });
  const cfg = readHostCollabConfig();
  globalThis.localStorage = original;
  assert.equal(cfg.autoSquad, true);
});

test('readHostCollabConfig normalizes executorModels (drops empty/invalid)', () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const original = globalThis.localStorage;
  // @ts-expect-error test stub
  globalThis.localStorage = fakeStorage;
  // Valid entry kept, empty/blank values dropped; undefined when nothing left.
  fakeStorage.setItem(
    HOST_COLLAB_CONFIG_KEY,
    JSON.stringify({ hostAgentId: 'h', executorAgentIds: ['a', 'b'], maxRounds: 2, parallel: true, executorModels: { a: 'gpt-5.6', b: '', c: '  ' } }),
  );
  let cfg = readHostCollabConfig();
  assert.deepEqual(cfg.executorModels, { a: 'gpt-5.6' });
  // Round-trip: write keeps the normalized map.
  writeHostCollabConfig({ ...cfg, maxRounds: 3 });
  cfg = readHostCollabConfig();
  assert.deepEqual(cfg.executorModels, { a: 'gpt-5.6' });
  assert.equal(cfg.maxRounds, 3);
  // No models at all → undefined (not an empty object).
  fakeStorage.setItem(
    HOST_COLLAB_CONFIG_KEY,
    JSON.stringify({ hostAgentId: 'h', executorAgentIds: [], maxRounds: 2, parallel: true }),
  );
  cfg = readHostCollabConfig();
  assert.equal(cfg.executorModels, undefined);
  globalThis.localStorage = original;
});
