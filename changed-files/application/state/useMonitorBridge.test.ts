import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AISession } from '../../infrastructure/ai/types';
import { sanitizeMonitorSessions } from './useMonitorBridge';

const hookSource = readFileSync(new URL('./useMonitorBridge.ts', import.meta.url), 'utf8');

function makeSession(overrides: Partial<AISession> = {}): AISession {
  return {
    id: 'session-1',
    title: 'srv-a / deploy',
    agentId: 'catty',
    scope: { type: 'terminal', targetId: 'tab-1', hostIds: ['host-a', 'host-b'] },
    messages: [],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  } as AISession;
}

test('sanitizeMonitorSessions exposes host scope for external supervisors', () => {
  const [row] = sanitizeMonitorSessions([makeSession()]);
  assert.deepEqual(row.scope, {
    type: 'terminal',
    targetId: 'tab-1',
    hostIds: ['host-a', 'host-b'],
  });
  assert.equal(row.id, 'session-1');
  assert.equal(row.kind, 'main');
});

test('sanitizeMonitorSessions tolerates legacy sessions without scope', () => {
  const legacy = makeSession();
  delete (legacy as Partial<AISession>).scope;
  const [row] = sanitizeMonitorSessions([legacy]);
  assert.equal(row.scope, null);
});

test('sanitizeMonitorSessions keeps workspace/global scope variants', () => {
  const rows = sanitizeMonitorSessions([
    makeSession({ id: 'w', scope: { type: 'workspace', targetId: 'ws-1' } }),
    makeSession({ id: 'g', scope: { type: 'global' } }),
  ]);
  assert.equal(rows[0].scope?.type, 'workspace');
  assert.equal(rows[0].scope?.targetId, 'ws-1');
  assert.equal(rows[1].scope?.type, 'global');
  assert.equal(rows[1].scope?.hostIds, undefined);
});

test('sanitizeMonitorSessions strips attachments and keeps tool ids/names without raw args', () => {
  const [row] = sanitizeMonitorSessions([
    makeSession({
      messages: [{
        id: 'm1',
        role: 'assistant',
        content: 'done',
        timestamp: 3000,
        model: 'gpt-5',
        toolCalls: [{ id: 't1', name: 'terminal_execute', arguments: { command: 'rm -rf /tmp/x' } }],
        attachments: [{ id: 'a1', name: 'secret.png', data: 'base64payload' }],
      } as unknown as AISession['messages'][number]],
    }),
  ]);
  assert.deepEqual(row.messages[0].toolCalls, [{ id: 't1', name: 'terminal_execute' }]);
  assert.equal('attachments' in row.messages[0], false);
  assert.equal('data' in row.messages[0], false);
  assert.equal(row.messages[0].content, 'done');
});

test('sanitizeMonitorSessions includes truncated toolResults for empty-content tool messages', () => {
  const [row] = sanitizeMonitorSessions([
    makeSession({
      messages: [{
        id: 't1',
        role: 'tool',
        content: '',
        timestamp: 3001,
        toolResults: [{ toolCallId: 'c1', toolName: 'Bash', content: 'ok'.repeat(1000), isError: false }],
      } as unknown as AISession['messages'][number]],
    }),
  ]);
  assert.equal(row.messages[0].content, '');
  assert.equal(row.messages[0].toolResults?.length, 1);
  assert.equal(row.messages[0].toolResults?.[0]?.toolName, 'Bash');
  assert.equal(row.messages[0].toolResults?.[0]?.content.length, 1200);
});

test('sanitizeMonitorSessions caps message count and content length', () => {
  const messages = Array.from({ length: 205 }, (_, index) => ({
    id: `m${index}`,
    role: 'user' as const,
    content: 'x'.repeat(50_000),
    timestamp: index,
  }));
  const [row] = sanitizeMonitorSessions([makeSession({ messages })]);
  assert.equal(row.messages.length, 200);
  assert.equal(row.messages[0].id, 'm5');
  assert.equal(row.messages[0].content.length, 40_000);
});

test('sanitizeMonitorSessions preserves terminal state fields used for turn detection', () => {
  const [row] = sanitizeMonitorSessions([
    makeSession({
      messages: [{
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: 3000,
        executionStatus: 'cancelled',
        errorInfo: { type: 'network', message: 'reset', retryable: true },
        statusText: 'waiting',
      } as unknown as AISession['messages'][number]],
    }),
  ]);
  assert.equal(row.messages[0].executionStatus, 'cancelled');
  assert.equal(row.messages[0].errorInfo?.message, 'reset');
  assert.equal(row.messages[0].statusText, 'waiting');
});

test('remote command delivery dedupes by id across live + drained paths', () => {
  assert.match(hookSource, /const claimedCommandIds = new Set<string>/);
  assert.match(hookSource, /if \(claimedCommandIds\.has\(cmd\.id\)\) return/);
});

test('delivered commands are acknowledged to the durable queue', () => {
  assert.match(hookSource, /monitorAckPending/);
  assert.match(hookSource, /ackRemoteCommand\(bridge, cmd\.id\)/);
});

test('panel mount drains the durable queue exactly once', () => {
  assert.match(hookSource, /monitorDrainPending/);
  assert.match(hookSource, /\(commands \|\| \[\]\)\.forEach\(deliver\)/);
});
