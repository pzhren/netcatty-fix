/**
 * Regression for the "profile name cannot be cleared or renamed" bug.
 * The old input persisted on every keystroke; normalize replaced an empty
 * name with the profile id and trimmed spaces, and the deferred storage
 * change event overwrote the caret. DraftTextInput keeps an in-progress
 * draft local and commits once (blur / Enter), Escape reverts.
 * Real jsdom mount with native input/keyboard events.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('DraftTextInput: clear + rename (Chinese/spaces) commit once, Escape reverts', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const install = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
    'Event', 'FocusEvent', 'KeyboardEvent', 'DocumentFragment', 'MutationObserver',
    'DOMRect', 'getComputedStyle',
  ] as const) {
    install(key, (win as unknown as Record<string, unknown>)[key]);
  }
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  install('ResizeObserver', ResizeObserverStub);
  install('IS_REACT_ACT_ENVIRONMENT', true);

  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const { DraftTextInput } = await import('./MultiAgentCollaborationSettings');

  const rootNode = document.getElementById('root')!;
  const root = createRoot(rootNode);
  const commits: string[] = [];
  let current = 'New agent role';

  const render = async () => {
    await act(async () => {
      root.render(React.createElement(DraftTextInput, {
        value: current,
        onCommit: (next: string) => { commits.push(next); },
        ariaLabel: 'name',
      }));
    });
  };
  await render();

  const input = rootNode.querySelector('input')!;
  const nativeValueSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
  const type = async (text: string) => {
    await act(async () => {
      nativeValueSetter.call(input, text);
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
  };
  const press = async (key: string) => {
    await act(async () => {
      input.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
    });
  };
  const blur = async () => {
    await act(async () => {
      input.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
    });
  };
  /** Simulate the parent store updating synchronously after a commit. */
  const applyCommit = async () => {
    current = commits[commits.length - 1];
    await render();
  };

  // 1. Select-all + delete: value can go empty and stays empty (no id leak).
  assert.equal(input.value, 'New agent role');
  await type('');
  assert.equal(input.value, '');
  assert.equal(commits.length, 0, 'no storage write while typing');

  // 2. Type Chinese with a space inside; nothing is persisted yet.
  await type('规划 助手');
  assert.equal(input.value, '规划 助手');
  assert.equal(commits.length, 0);

  // 3. Enter commits exactly once, and the field shows the new value after
  //    the parent store updates (no flash back to the old name).
  await press('Enter');
  assert.deepEqual(commits, ['规划 助手']);
  await applyCommit();
  assert.equal(input.value, '规划 助手');

  // 4. Committing an empty name is allowed (clear works end to end).
  await type('');
  await blur();
  assert.equal(commits[commits.length - 1], '');
  await applyCommit();
  assert.equal(input.value, '', 'empty name must not be refilled with the profile id');

  // 5. Leading/trailing spaces survive a commit.
  await type('  Codex  ');
  await press('Enter');
  assert.equal(commits[commits.length - 1], '  Codex  ');

  // 6. Escape discards the draft without committing.
  const before = commits.length;
  await type('临时草稿');
  assert.equal(input.value, '临时草稿');
  await press('Escape');
  assert.equal(commits.length, before, 'Escape must not persist');
  assert.equal(input.value, current, 'Escape reverts to the stored value');

  // 7. An external store update is ignored while a draft is in progress,
  //    but is picked up when the field is idle.
  await type('编辑中');
  current = '外部窗口同步值';
  await render();
  assert.equal(input.value, '编辑中', 'in-progress draft must not be overwritten');
  await press('Escape');
  assert.equal(input.value, '外部窗口同步值');
});
