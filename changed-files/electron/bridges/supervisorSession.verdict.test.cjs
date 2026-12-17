/**
 * Pure state-machine tests for the P1 verdict contract in supervisorSession:
 * recordReply stores a pipeline verdict on the round + verdict event text;
 * recordRoundVerdict attaches a late brain ruling (idempotent, first wins).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const supervisor = require('./supervisorSession.cjs');

const NOW = 1700000000000;

function runningState() {
  return supervisor.startSession(supervisor.createInitialState(), {
    goal: 'demo goal',
    tasks: ['task one', 'task two'],
    mode: 'think',
  }, NOW);
}

test('recordReply stores the verdict on the closed round and labels the event', () => {
  let state = runningState();
  state = supervisor.recordDispatch(state, { text: 'do card 1' }, NOW + 1).state;
  state = supervisor.recordReply(state, {
    text: 'card 1 done, tests green',
    result: 'complete',
    verdict: 'pass',
    key: 'r1',
  }, NOW + 2);
  const round = state.rounds[0];
  assert.equal(round.verdict, 'pass');
  const verdictEvent = state.events.find((event) => event.kind === 'verdict');
  assert.ok(verdictEvent, 'verdict event exists');
  assert.match(verdictEvent.text, /验收通过/);
  assert.match(verdictEvent.text, /回复完成/);
});

test('recordReply routes defect verdicts into the transcript label', () => {
  let state = runningState();
  state = supervisor.recordDispatch(state, { text: 'do card 1' }, NOW + 1).state;
  state = supervisor.recordReply(state, {
    text: 'done but wrong',
    result: 'complete',
    verdict: 'execution_defect',
    key: 'r1',
  }, NOW + 2);
  assert.equal(state.rounds[0].verdict, 'execution_defect');
  const verdictEvent = state.events.find((event) => event.kind === 'verdict');
  assert.match(verdictEvent.text, /执行缺陷 · 打回执行者重做/);

  let state2 = runningState();
  state2 = supervisor.recordDispatch(state2, { text: 'do card 1' }, NOW + 1).state;
  state2 = supervisor.recordReply(state2, {
    text: 'done per spec',
    result: 'complete',
    verdict: 'plan_defect',
    key: 'r1',
  }, NOW + 2);
  assert.equal(state2.rounds[0].verdict, 'plan_defect');
  const verdictEvent2 = state2.events.find((event) => event.kind === 'verdict');
  assert.match(verdictEvent2.text, /计划缺陷 · 打回主导重规划/);
});

test('recordReply ignores invalid verdict values (legacy callers unaffected)', () => {
  let state = runningState();
  state = supervisor.recordDispatch(state, { text: 'step' }, NOW + 1).state;
  state = supervisor.recordReply(state, {
    text: 'reply',
    result: 'complete',
    verdict: 'banana',
    key: 'r1',
  }, NOW + 2);
  assert.equal(state.rounds[0].verdict, null);
  const verdictEvent = state.events.find((event) => event.kind === 'verdict');
  assert.doesNotMatch(verdictEvent.text, /打回/);
});

test('normalizeState round-trips verdicts through persistence', () => {
  let state = runningState();
  state = supervisor.recordDispatch(state, { text: 'step' }, NOW + 1).state;
  state = supervisor.recordReply(state, {
    text: 'reply',
    result: 'complete',
    verdict: 'plan_defect',
    key: 'r1',
  }, NOW + 2);
  const restored = supervisor.normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.rounds[0].verdict, 'plan_defect');
  const tampered = supervisor.normalizeState({
    ...JSON.parse(JSON.stringify(state)),
    rounds: [{ ...restored.rounds[0], verdict: 'hacked' }],
  });
  assert.equal(tampered.rounds[0].verdict, null);
});

test('recordRoundVerdict: attaches late brain ruling; first ruling wins', () => {
  let state = runningState();
  state = supervisor.recordDispatch(state, { text: 'step' }, NOW + 1).state;
  // Close the round WITHOUT a verdict (legacy recordReply path).
  state = supervisor.recordReply(state, {
    text: 'reply', result: 'complete', key: 'r1',
  }, NOW + 2);
  assert.equal(state.rounds[0].verdict, null);

  state = supervisor.recordRoundVerdict(state, { round: 1, verdict: 'plan_defect' }, NOW + 3);
  assert.equal(state.rounds[0].verdict, 'plan_defect');
  const fixEvent = state.events.find((event) => event.key === 'verdict-fix:1');
  assert.ok(fixEvent, 'verdict-fix event recorded');
  assert.match(fixEvent.text, /第 1 轮裁定 · 计划缺陷/);

  // Idempotent: a second ruling on the same round is ignored.
  const after = supervisor.recordRoundVerdict(state, { round: 1, verdict: 'pass' }, NOW + 4);
  assert.equal(after, state);
  assert.equal(state.rounds[0].verdict, 'plan_defect');
});

test('recordRoundVerdict: rejects unknown rounds, open rounds, bad values, non-running state', () => {
  let state = runningState();
  assert.equal(supervisor.recordRoundVerdict(state, { round: 9, verdict: 'pass' }, NOW), state);
  assert.equal(supervisor.recordRoundVerdict(state, { round: 1, verdict: 'nope' }, NOW), state);
  // Open round (dispatched but not closed) is not eligible.
  const opened = supervisor.recordDispatch(state, { text: 'step' }, NOW + 1).state;
  assert.equal(supervisor.recordRoundVerdict(opened, { round: 1, verdict: 'pass' }, NOW + 2), opened);
  const stopped = supervisor.stopSession(runningState(), {}, NOW + 5);
  assert.equal(supervisor.recordRoundVerdict(stopped, { round: 1, verdict: 'pass' }, NOW + 6), stopped);
});
