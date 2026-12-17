/**
 * Tests for the supervisor brain driver abstraction (P1): verdict contract
 * normalization/inference, summary clipping, and the Catty driver's extended
 * output parsing (roundVerdict + summary fields, legacy fallbacks).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

// Minimal jsdom bootstrap — same pattern as the other state tests.
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://netcatty.local/' });
const win = dom.window;
const install = (name: string, value: unknown) => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};
install('window', win);
install('document', win.document);
install('navigator', win.navigator);
install('localStorage', win.localStorage);
install('HTMLElement', win.HTMLElement);
install('Element', win.Element);
install('Node', win.Node);
install('Event', win.Event);
install('CustomEvent', win.CustomEvent);

const {
  SUPERVISOR_ROUND_VERDICTS,
  isSupervisorRoundVerdict,
  normalizeRoundVerdict,
  clipBrainSummary,
  inferRoundVerdict,
} = await import('./supervisorBrainDriver');
const { parseSupervisorBrainOutput } = await import('../../application/state/supervisorBrain');

test('verdict contract: validation and normalization', () => {
  assert.deepEqual([...SUPERVISOR_ROUND_VERDICTS], ['pass', 'plan_defect', 'execution_defect']);
  assert.equal(isSupervisorRoundVerdict('pass'), true);
  assert.equal(isSupervisorRoundVerdict('plan_defect'), true);
  assert.equal(isSupervisorRoundVerdict('execution_defect'), true);
  assert.equal(isSupervisorRoundVerdict('PASS'), false);
  assert.equal(isSupervisorRoundVerdict('failed'), false);
  assert.equal(isSupervisorRoundVerdict(null), false);
  assert.equal(normalizeRoundVerdict('plan_defect'), 'plan_defect');
  assert.equal(normalizeRoundVerdict('garbage'), 'pass');
  assert.equal(normalizeRoundVerdict(undefined, 'execution_defect'), 'execution_defect');
});

test('verdict inference: deterministic from transport result', () => {
  assert.equal(inferRoundVerdict('complete'), 'pass');
  assert.equal(inferRoundVerdict('timeout'), 'execution_defect');
  assert.equal(inferRoundVerdict('error'), 'execution_defect');
  assert.equal(inferRoundVerdict('empty'), 'execution_defect');
  assert.equal(inferRoundVerdict(null), 'execution_defect');
  assert.equal(inferRoundVerdict(undefined), 'execution_defect');
});

test('summary clipping: whitespace flattened, hard cap with ellipsis', () => {
  assert.equal(clipBrainSummary('  a \n\t b  '), 'a b');
  assert.equal(clipBrainSummary(42), '');
  const long = 'x'.repeat(250);
  const clipped = clipBrainSummary(long, 200);
  assert.equal(clipped.length, 201);
  assert.ok(clipped.endsWith('…'));
});

test('brain output parsing: roundVerdict and summary are carried through', () => {
  const result = parseSupervisorBrainOutput(JSON.stringify({
    thought: '执行方按卡实现正确',
    summary: '卡 1 验收通过',
    roundVerdict: 'pass',
    instruction: '开始卡 2',
    done: false,
  }));
  assert.equal(result.roundVerdict, 'pass');
  assert.equal(result.summary, '卡 1 验收通过');
  assert.equal(result.instruction, '开始卡 2');
});

test('brain output parsing: invalid verdict is dropped, not guessed', () => {
  const result = parseSupervisorBrainOutput(JSON.stringify({
    thought: 't',
    roundVerdict: 'bounced_forever',
    instruction: 'next',
    done: false,
  }));
  assert.equal(result.roundVerdict, undefined);
  assert.equal(result.summary, undefined);
});

test('brain output parsing: legacy JSON without verdict fields still works', () => {
  const result = parseSupervisorBrainOutput(JSON.stringify({
    thought: '分析',
    instruction: '下一步',
    done: false,
  }));
  assert.equal(result.instruction, '下一步');
  assert.equal(result.roundVerdict, undefined);
  assert.equal(result.summary, undefined);
});

test('brain output parsing: done wins over verdict in contract semantics', () => {
  const result = parseSupervisorBrainOutput(JSON.stringify({
    thought: '完成',
    roundVerdict: 'pass',
    instruction: 'should be cleared',
    done: true,
  }));
  assert.equal(result.done, true);
  assert.equal(result.instruction, '');
  assert.equal(result.roundVerdict, 'pass');
});

test('brain output parsing: non-JSON fallback has no verdict', () => {
  const result = parseSupervisorBrainOutput('就直接继续做下一步');
  assert.equal(result.instruction, '就直接继续做下一步');
  assert.equal(result.roundVerdict, undefined);
});

// ---- P2: resilient driver (degradation ladder) -----------------------------
const { createResilientBrainDriver } = await import('../../application/state/supervisorBrain');

const BASE_INPUT = {
  goal: 'g', initialPlan: '', transcript: [], lastReply: null, round: 1, maxRounds: 5,
};
const OK_RESULT = { thought: 'ok', instruction: 'next', done: false };

function stubDriver(id: string, behavior: () => Promise<unknown>) {
  return { id, decide: behavior } as never;
}

test('resilient driver: primary success passes through untouched', async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const driver = createResilientBrainDriver(
    stubDriver('p', () => { primaryCalls += 1; return Promise.resolve(OK_RESULT); }),
    stubDriver('f', () => { fallbackCalls += 1; return Promise.resolve(OK_RESULT); }),
  );
  const result = await driver.decide(BASE_INPUT);
  assert.equal(result.instruction, 'next');
  assert.equal(primaryCalls, 1);
  assert.equal(fallbackCalls, 0);
});

test('resilient driver: one failure retries the primary before falling back', async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const driver = createResilientBrainDriver(
    stubDriver('p', () => {
      primaryCalls += 1;
      return primaryCalls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(OK_RESULT);
    }),
    stubDriver('f', () => { fallbackCalls += 1; return Promise.resolve(OK_RESULT); }),
  );
  const result = await driver.decide(BASE_INPUT);
  assert.equal(result.instruction, 'next');
  assert.equal(primaryCalls, 2);
  assert.equal(fallbackCalls, 0);
});

test('resilient driver: two failures degrade to fallback with a note', async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const degradations: string[] = [];
  const driver = createResilientBrainDriver(
    stubDriver('p', () => { primaryCalls += 1; return Promise.reject(new Error('dead')); }),
    stubDriver('f', () => { fallbackCalls += 1; return Promise.resolve({ ...OK_RESULT, thought: 'fallback' }); }),
    (reason) => degradations.push(reason),
  );
  const result = await driver.decide(BASE_INPUT);
  assert.equal(result.thought, 'fallback');
  assert.equal(primaryCalls, 2);
  assert.equal(fallbackCalls, 1);
  assert.equal(degradations.length, 1);
  assert.match(degradations[0], /降级到 f/);
});

test('resilient driver: fallback failure propagates (infrastructure error)', async () => {
  const driver = createResilientBrainDriver(
    stubDriver('p', () => Promise.reject(new Error('dead'))),
    stubDriver('f', () => Promise.reject(new Error('also dead'))),
  );
  await assert.rejects(() => driver.decide(BASE_INPUT), /also dead/);
});
