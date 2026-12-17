import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

import { STORAGE_KEY_TEXT_EDITOR_FONT_SIZE } from '../infrastructure/config/storageKeys';
import {
  clampTextEditorFontSize,
  DEFAULT_TEXT_EDITOR_FONT_SIZE,
  readTextEditorFontSize,
  subscribeTextEditorFontSize,
  TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT,
  TEXT_EDITOR_FONT_SIZE_RANGE,
  writeTextEditorFontSize,
} from './textEditorFontSize';

function withDom(run: (dom: JSDOM) => void | Promise<void>) {
  return async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };
    install('window', dom.window);
    install('document', dom.window.document);
    install('localStorage', dom.window.localStorage);
    install('CustomEvent', dom.window.CustomEvent);
    install('StorageEvent', dom.window.StorageEvent);
    install('Event', dom.window.Event);
    try {
      await run(dom);
    } finally {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  };
}

test('defaults to 14px and clamps out-of-range / non-numeric stored values', withDom(() => {
  assert.equal(readTextEditorFontSize(), DEFAULT_TEXT_EDITOR_FONT_SIZE);
  assert.equal(clampTextEditorFontSize(999), TEXT_EDITOR_FONT_SIZE_RANGE.max);
  assert.equal(clampTextEditorFontSize(-3), TEXT_EDITOR_FONT_SIZE_RANGE.min);
  assert.equal(clampTextEditorFontSize(Number.NaN), DEFAULT_TEXT_EDITOR_FONT_SIZE);
  assert.equal(clampTextEditorFontSize(16.7), 17);

  domStorageSet('999');
  assert.equal(readTextEditorFontSize(), TEXT_EDITOR_FONT_SIZE_RANGE.max);
  domStorageSet('not-a-number');
  assert.equal(readTextEditorFontSize(), DEFAULT_TEXT_EDITOR_FONT_SIZE);
  domStorageSet('18');
  assert.equal(readTextEditorFontSize(), 18);
}));

test('write persists the clamped value and broadcasts to same-window subscribers', withDom(() => {
  const seen: number[] = [];
  const unsubscribe = subscribeTextEditorFontSize((size) => seen.push(size));
  const result = writeTextEditorFontSize(20);
  assert.equal(result, 20);
  assert.equal(domStorageGet(), '20');
  assert.deepEqual(seen, [20]);

  // direct event delivery (same path a second editor tab would receive)
  window.dispatchEvent(
    new CustomEvent(TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT, { detail: { fontSize: 12 } }),
  );
  assert.deepEqual(seen, [20, 12]);

  unsubscribe();
  writeTextEditorFontSize(22);
  assert.deepEqual(seen, [20, 12], 'unsubscribed listener must stop receiving updates');
}));

test('storage events from another window are picked up', withDom((dom) => {
  const seen: number[] = [];
  const unsubscribe = subscribeTextEditorFontSize((size) => seen.push(size));
  dom.window.localStorage.setItem(STORAGE_KEY_TEXT_EDITOR_FONT_SIZE, '11');
  dom.window.dispatchEvent(
    new dom.window.StorageEvent('storage', {
      key: STORAGE_KEY_TEXT_EDITOR_FONT_SIZE,
      newValue: '11',
    }),
  );
  assert.deepEqual(seen, [11]);

  dom.window.dispatchEvent(
    new dom.window.StorageEvent('storage', { key: 'unrelated_key', newValue: 'x' }),
  );
  assert.deepEqual(seen, [11], 'unrelated storage keys are ignored');
  unsubscribe();
}));

function domStorageSet(value: string) {
  globalThis.localStorage.setItem(STORAGE_KEY_TEXT_EDITOR_FONT_SIZE, value);
}
function domStorageGet(): string | null {
  return globalThis.localStorage.getItem(STORAGE_KEY_TEXT_EDITOR_FONT_SIZE);
}
