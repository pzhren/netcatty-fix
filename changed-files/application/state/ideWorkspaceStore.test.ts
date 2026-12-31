import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getIdeWorkspace,
  ideWorkspaceLabel,
  ideWorkspaceTarget,
  setIdeWorkspace,
  subscribeIdeWorkspace,
  type IdeWorkspace,
} from './ideWorkspaceStore';

/**
 * The store persists through the shared localStorage adapter. In Node there is
 * no window, so the adapter is a no-op — the tests therefore exercise the
 * in-memory behaviour (set / subscribe / derive), not the persistence.
 */

test('setIdeWorkspace notifies subscribers on a real change only', () => {
  const seen: Array<IdeWorkspace> = [];
  const unsubscribe = subscribeIdeWorkspace(() => seen.push(getIdeWorkspace()));
  try {
    setIdeWorkspace(null);
    const afterReset = seen.length;
    setIdeWorkspace({ kind: 'local', path: '/tmp/project' });
    assert.equal(seen.length, afterReset + 1, 'a real change must notify');
    assert.equal(getIdeWorkspace()?.kind, 'local');
    // Same value → no notification (the panel must not re-render for nothing).
    setIdeWorkspace({ kind: 'local', path: '/tmp/project' });
    assert.equal(seen.length, afterReset + 1, 'an identical value must not notify');
    setIdeWorkspace(null);
  } finally {
    unsubscribe();
  }
});

test('ideWorkspaceLabel derives the folder name from the path', () => {
  assert.equal(ideWorkspaceLabel({ kind: 'local', path: '/home/me/project' }), 'project');
  assert.equal(ideWorkspaceLabel({ kind: 'local', path: 'C:\\code\\app\\' }), 'app');
  assert.equal(ideWorkspaceLabel({ kind: 'local', path: '/home/me/project', label: 'My App' }), 'My App');
  assert.equal(ideWorkspaceLabel(null), '');
});

test('ideWorkspaceTarget maps local and remote bindings to the bridge shape', () => {
  assert.deepEqual(
    ideWorkspaceTarget({ kind: 'local', path: '/tmp/x' }),
    { rootPath: '/tmp/x', isRemote: false },
  );
  assert.deepEqual(
    ideWorkspaceTarget({ kind: 'remote', sessionId: 's1', path: '/srv/app' }),
    { rootPath: '/srv/app', isRemote: true, sessionId: 's1' },
  );
  assert.equal(ideWorkspaceTarget(null), null);
});
