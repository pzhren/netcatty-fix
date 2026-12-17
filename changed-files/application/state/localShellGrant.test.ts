import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getLocalShellGrantSessionId,
  grantLocalShell,
  revokeLocalShell,
  registerLocalShellSessionCloser,
  registerLocalShellSessionCreator,
  subscribeLocalShellGrant,
  toggleLocalShellGrant,
} from './localShellGrant';

test('grant/revoke updates the id and notifies subscribers', () => {
  revokeLocalShell();
  const seen: Array<string | null> = [];
  const unsub = subscribeLocalShellGrant(() => seen.push(getLocalShellGrantSessionId()));

  grantLocalShell('local-abc');
  assert.equal(getLocalShellGrantSessionId(), 'local-abc');
  assert.deepEqual(seen, ['local-abc']);

  revokeLocalShell();
  assert.equal(getLocalShellGrantSessionId(), null);
  assert.deepEqual(seen, ['local-abc', null]);
  unsub();
});

test('revoke closes the granted session via the registered closer', () => {
  const closed: string[] = [];
  const unregister = registerLocalShellSessionCloser((id) => closed.push(id));

  grantLocalShell('local-xyz');
  revokeLocalShell();
  assert.deepEqual(closed, ['local-xyz']);

  unregister();
});

test('revoke with no grant is a no-op', () => {
  revokeLocalShell();
  let notified = 0;
  const unsub = subscribeLocalShellGrant(() => { notified += 1; });
  revokeLocalShell();
  assert.equal(notified, 0);
  unsub();
});

test('toggleLocalShellGrant creates then revokes via registered callbacks', () => {
  revokeLocalShell();
  let createCalls = 0;
  const closed: string[] = [];
  const unregisterCreator = registerLocalShellSessionCreator(() => `local-${++createCalls}`);
  const unregisterCloser = registerLocalShellSessionCloser((id) => closed.push(id));

  assert.equal(toggleLocalShellGrant(), true);
  assert.equal(getLocalShellGrantSessionId(), 'local-1');

  assert.equal(toggleLocalShellGrant(), false);
  assert.equal(getLocalShellGrantSessionId(), null);
  assert.deepEqual(closed, ['local-1']);
  assert.equal(createCalls, 1);

  unregisterCreator();
  unregisterCloser();
});

test('toggleLocalShellGrant without a creator is a safe no-op', () => {
  revokeLocalShell();
  assert.equal(toggleLocalShellGrant(), false);
  assert.equal(getLocalShellGrantSessionId(), null);
});

test('duplicate grant for the same id does not notify', () => {
  revokeLocalShell();
  let notified = 0;
  const unsub = subscribeLocalShellGrant(() => { notified += 1; });
  grantLocalShell('same-id');
  grantLocalShell('same-id');
  assert.equal(notified, 1);
  revokeLocalShell();
  unsub();
});
