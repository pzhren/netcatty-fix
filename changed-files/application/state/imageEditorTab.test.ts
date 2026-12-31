import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorTabStore } from './editorTabStore';
import {
  getImageTabLoader,
  pruneImageTabLoaders,
  registerImageTabLoader,
} from './imageTabLoaderRegistry';

test('openImageOrFocus creates a clean, non-dirty split image tab and reuses it on reopen', () => {
  const store = new EditorTabStore();
  const firstId = store.openImageOrFocus({
    sessionId: 'conn-1',
    sftpTabId: 'pane-1',
    hostId: 'host-1',
    remotePath: '/tmp/a.png',
    fileName: 'a.png',
    mimeType: 'image/png',
  }, 'split');
  const tab = store.getTab(firstId);
  assert.ok(tab);
  assert.equal(tab.placement, 'split');
  assert.equal(tab.fileType, 'image');
  assert.equal(tab.imageMimeType, 'image/png');
  assert.equal(store.isDirty(firstId), false);

  // Reopen after reconnect (different sessionId, same host + path) refocuses same tab and bumps reloadKey
  const secondId = store.openImageOrFocus({
    sessionId: 'conn-2',
    sftpTabId: 'pane-2',
    hostId: 'host-1',
    remotePath: '/tmp//a.png',
    fileName: 'a.png',
    mimeType: 'image/png',
  }, 'split');
  assert.equal(secondId, firstId);
  assert.equal(store.getTab(firstId)?.sessionId, 'conn-2');
  assert.equal(store.getTab(firstId)?.reloadKey, 1);
  assert.equal(store.getTabs().length, 1);
});

test('image tab loader registry stores and prunes loaders by live tab ids', () => {
  registerImageTabLoader('t1', { loadData: async () => new Uint8Array([1, 2, 3]) });
  assert.ok(getImageTabLoader('t1'));
  pruneImageTabLoaders(new Set(['other']));
  assert.equal(getImageTabLoader('t1'), undefined);
});
