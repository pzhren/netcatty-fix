import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ROOT_TAB_ORDER,
  ROOT_TAB_ORDER_STORAGE_KEY,
  moveRootTab,
  normalizeRootTabOrder,
  readRootTabOrder,
  resolveRootTabDropSide,
  writeRootTabOrder,
} from './rootTabOrder';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

test('default order matches the pinned-tab layout', () => {
  assert.deepEqual([...DEFAULT_ROOT_TAB_ORDER], ['vault', 'ai-monitor', 'ai-workbench', 'sftp']);
});

test('normalize accepts any complete permutation', () => {
  assert.deepEqual(
    normalizeRootTabOrder(['sftp', 'vault', 'ai-workbench', 'ai-monitor']),
    ['sftp', 'vault', 'ai-workbench', 'ai-monitor'],
  );
  assert.deepEqual(
    normalizeRootTabOrder(['ai-monitor', 'sftp', 'vault', 'ai-workbench']),
    ['ai-monitor', 'sftp', 'vault', 'ai-workbench'],
  );
});

test('normalize rejects duplicates, unknown ids, partial arrays and junk', () => {
  for (const raw of [
    null,
    undefined,
    'vault',
    {},
    ['vault', 'vault', 'sftp', 'ai-workbench'],
    ['vault', 'ai-monitor', 'unknown', 'sftp'],
    ['vault', 'ai-monitor'],
    ['vault', 'ai-monitor', 'sftp', 'vault'],
    // Legacy 3-tab orders (pre ai-workbench) are incomplete permutations.
    ['vault', 'ai-monitor', 'sftp'],
  ]) {
    assert.deepEqual(normalizeRootTabOrder(raw), [...DEFAULT_ROOT_TAB_ORDER], JSON.stringify(raw));
  }
});

test('moveRootTab supports before / after in both directions', () => {
  assert.deepEqual(
    moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'sftp', 'vault', 'before'),
    ['sftp', 'vault', 'ai-monitor', 'ai-workbench'],
  );
  assert.deepEqual(
    moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'vault', 'sftp', 'after'),
    ['ai-monitor', 'ai-workbench', 'sftp', 'vault'],
  );
  assert.deepEqual(
    moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'ai-workbench', 'vault', 'before'),
    ['ai-workbench', 'vault', 'ai-monitor', 'sftp'],
  );
  assert.deepEqual(
    moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'ai-monitor', 'ai-workbench', 'after'),
    ['vault', 'ai-workbench', 'ai-monitor', 'sftp'],
  );
});

test('moveRootTab ignores invalid or no-op drops', () => {
  assert.deepEqual(moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'vault', 'vault', 'before'), [...DEFAULT_ROOT_TAB_ORDER]);
  assert.deepEqual(moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'unknown', 'vault', 'before'), [...DEFAULT_ROOT_TAB_ORDER]);
  assert.deepEqual(moveRootTab(DEFAULT_ROOT_TAB_ORDER, 'vault', 'unknown', 'after'), [...DEFAULT_ROOT_TAB_ORDER]);
});

test('resolveRootTabDropSide uses the tab midpoint', () => {
  const rect = { left: 100, width: 80 };
  assert.equal(resolveRootTabDropSide(101, rect), 'before');
  assert.equal(resolveRootTabDropSide(139, rect), 'before');
  assert.equal(resolveRootTabDropSide(140, rect), 'after');
  assert.equal(resolveRootTabDropSide(179, rect), 'after');
  assert.equal(resolveRootTabDropSide(150, { left: 100, width: 0 }), 'before');
});

test('read/write round trip and corrupt-value recovery', () => {
  const storage = memoryStorage();
  assert.deepEqual(readRootTabOrder(storage), [...DEFAULT_ROOT_TAB_ORDER]);
  writeRootTabOrder(['sftp', 'ai-monitor', 'vault', 'ai-workbench'], storage);
  assert.equal(
    storage.data.get(ROOT_TAB_ORDER_STORAGE_KEY),
    '["sftp","ai-monitor","vault","ai-workbench"]',
  );
  assert.deepEqual(readRootTabOrder(storage), ['sftp', 'ai-monitor', 'vault', 'ai-workbench']);

  storage.setItem(ROOT_TAB_ORDER_STORAGE_KEY, '{broken json');
  assert.deepEqual(readRootTabOrder(storage), [...DEFAULT_ROOT_TAB_ORDER]);
  storage.setItem(ROOT_TAB_ORDER_STORAGE_KEY, '["vault","vault","sftp","ai-workbench"]');
  assert.deepEqual(readRootTabOrder(storage), [...DEFAULT_ROOT_TAB_ORDER]);
});

test('write normalizes before persisting', () => {
  const storage = memoryStorage();
  writeRootTabOrder(['sftp'] as never, storage);
  assert.equal(
    storage.data.get(ROOT_TAB_ORDER_STORAGE_KEY),
    '["vault","ai-monitor","ai-workbench","sftp"]',
  );
});
