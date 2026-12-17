import test from 'node:test';
import assert from 'node:assert/strict';

import type {
  SupervisorEvent,
  SupervisorSessionState,
} from './supervisorTypes';
import { serializeSupervisorSnapshot, snapshotSize } from './supervisorSnapshot';

function makeState(overrides: Partial<SupervisorSessionState> = {}): SupervisorSessionState {
  const events: SupervisorEvent[] = [];
  const push = (kind: SupervisorEvent['kind'], actor: SupervisorEvent['actor'], text: string, round: number | null) => {
    events.push({
      id: `e${events.length + 1}`,
      at: 1700000000000 + events.length,
      actor,
      kind,
      text,
      round,
      result: null,
      key: null,
    });
  };
  push('start', 'user', 'add folder size column', null);
  push('dispatch', 'supervisor', 'implement concurrent size scan', 1);
  push('reply', 'agent', 'done, self-tested', 1);
  push('verdict', 'supervisor', 'execution_defect: race on large dirs', 1);

  return {
    version: 1,
    status: 'running',
    halted: false,
    passive: false,
    goal: 'add folder size column to SFTP list',
    targetSessionId: 'sess-1',
    targetLabel: 'Terminal · dev',
    mode: 'think',
    taskModel: { providerId: 'catty', modelId: 'agnes-3.0-flash' },
    tasks: [
      { id: 't1', text: 'concurrent folder size scan, non-blocking', status: 'pending' },
      { id: 't2', text: 'size column + width persistence', status: 'pending' },
      { id: 't3', text: 'old spike', status: 'done' },
    ],
    rounds: [
      { n: 1, taskId: 't1', source: 'lead', text: 'implement scan', dispatchedAt: 1, completedAt: 2, result: 'failed', digest: 'race on large dirs', replyKey: 'k1' },
      { n: 2, taskId: 't2', source: 'lead', text: 'add column', dispatchedAt: 3, completedAt: null, result: null, digest: null, replyKey: null },
    ],
    events,
    budget: { maxRounds: 12, maxWallClockSec: 1800, stallLimit: 3, errorLimit: 3 },
    startedAt: 1700000000000,
    updatedAt: 1700000000100,
    finishedAt: 1700000000600,
    stopReason: null,
    eventSeq: events.length,
    ...overrides,
  };
}

test('snapshot: core sections present in order', () => {
  const text = serializeSupervisorSnapshot(makeState());
  const lines = text.split('\n');
  assert.equal(lines[0], '=== SUPERVISOR SNAPSHOT ===');
  assert.ok(text.includes('GOAL: add folder size column to SFTP list'));
  assert.ok(text.includes('TARGET: Terminal · dev'));
  assert.ok(text.includes('STATE: status=running'));
  assert.ok(text.includes('MODE: think'));
  assert.ok(text.includes('TASK_MODEL: agnes-3.0-flash'));
  assert.ok(text.includes('BUDGET: rounds 2/12'));
  assert.ok(text.includes('[pending] t1: concurrent folder size scan'));
  assert.ok(text.includes('[done] t3: old spike'));
  assert.ok(text.includes('#r2 |'));
  assert.ok(text.includes('RECENT EVENTS'));
  assert.ok(text.includes('verdict/supervisor: execution_defect'));
});

test('snapshot: pending tasks come before settled ones', () => {
  const text = serializeSupervisorSnapshot(makeState());
  const pendingIndex = text.indexOf('[pending] t1');
  const doneIndex = text.indexOf('[done] t3');
  assert.ok(pendingIndex >= 0 && doneIndex >= 0);
  assert.ok(pendingIndex < doneIndex);
});

test('snapshot: rounds are newest-first and capped', () => {
  const state = makeState({
    rounds: Array.from({ length: 10 }, (_, index) => ({
      n: index + 1,
      taskId: `t${index + 1}`,
      source: 'lead',
      text: `round ${index + 1} instruction`,
      dispatchedAt: index,
      completedAt: index + 1,
      result: index % 2 === 0 ? 'failed' : 'complete',
      digest: `digest ${index + 1}`,
      replyKey: null,
    })),
  });
  const text = serializeSupervisorSnapshot(state, { maxRounds: 3 });
  assert.ok(text.includes('#r10'));
  assert.ok(text.includes('#r8'));
  assert.ok(!text.includes('#r7'));
  const r10 = text.indexOf('#r10');
  const r8 = text.indexOf('#r8');
  assert.ok(r10 < r8);
  assert.ok(text.includes('showing 3 of 10'));
});

test('snapshot: whole output is clamped with an explicit marker', () => {
  const bigTasks = Array.from({ length: 40 }, (_, index) => ({
    id: `t${index + 1}`,
    text: `task ${index + 1} ${'x'.repeat(200)}`,
    status: (index % 3 === 0 ? 'pending' : 'done') as 'pending' | 'done',
  }));
  const state = makeState({ tasks: bigTasks });
  const text = serializeSupervisorSnapshot(state, { maxChars: 1200 });
  assert.ok(text.length <= 1200);
  assert.ok(text.includes('(snapshot truncated'));
});

test('snapshot: whitespace is collapsed and long fields truncated with ellipsis', () => {
  const state = makeState({
    goal: `goal with\n\ttabs   and  spaces ${'y'.repeat(500)}`,
  });
  const text = serializeSupervisorSnapshot(state);
  assert.ok(!text.includes('\t'));
  assert.ok(!text.includes('   '));
  assert.ok(text.includes('…'));
});

test('snapshot: archived finished state includes stop reason', () => {
  const text = serializeSupervisorSnapshot(
    makeState({ status: 'completed', stopReason: 'all tasks done' }),
  );
  assert.ok(text.includes('STATE: status=completed'));
  assert.ok(text.includes('stop=all tasks done'));
});

test('snapshotSize agrees with serialized length', () => {
  const state = makeState();
  assert.equal(snapshotSize(state), serializeSupervisorSnapshot(state).length);
  assert.ok(snapshotSize(state, { maxChars: 800 }) <= 800);
});
