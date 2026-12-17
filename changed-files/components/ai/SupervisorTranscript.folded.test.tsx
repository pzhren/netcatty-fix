/**
 * SupervisorTranscript folded-card tests: agent replies and consult events
 * render collapsed by default (one-line summary visible, full payload on
 * expand); dispatch/think/system rows stay unfolded. Real jsdom mount.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('SupervisorTranscript: agent replies and consults fold, dispatch stays open', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'NodeList',
    'Document', 'DocumentFragment', 'HTMLDetailsElement', 'HTMLSummaryElement', 'MutationObserver',
    'DOMRect', 'getComputedStyle'] as const) {
    install(key, (win as unknown as Record<string, unknown>)[key]);
  }
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  install('ResizeObserver', ResizeObserverStub);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const { SupervisorTranscript } = await import('./SupervisorTranscript');

  const now = Date.parse('2026-12-02T12:00:00Z');
  const events = [
    { id: 'e1', at: now, actor: 'supervisor', kind: 'dispatch', text: '执行卡 1：递归统计文件夹大小', round: 1, result: null, key: null },
    {
      id: 'e2', at: now + 1000, actor: 'agent', kind: 'reply',
      text: `${'卡 1 完成，自测通过。'.padEnd(120, '细')}（完整载荷）`,
      round: 1, result: 'complete', key: null,
    },
    { id: 'e3', at: now + 2000, actor: 'supervisor', kind: 'consult', text: '卡 3 的竞态当初是怎么复现的？', round: 3, result: null, key: null },
  ] as never as Parameters<typeof SupervisorTranscript>[0]['events'];

  const rootNode = document.getElementById('root')!;
  const root = createRoot(rootNode);
  const t = (key: string) => key;
  await act(async () => {
    root.render(React.createElement(SupervisorTranscript, {
      events,
      t,
      emptyTitle: 'empty',
      emptyHint: 'hint',
    }));
  });

  const timeline = document.querySelector('[data-supervisor-timeline]');
  assert.ok(timeline, 'timeline mounted');

  const folded = document.querySelectorAll('[data-supervisor-folded="true"]');
  assert.equal(folded.length, 2, 'agent reply + consult fold, got: ' + folded.length);
  assert.equal(document.querySelectorAll('[data-supervisor-event-kind="reply"][data-supervisor-folded]').length, 1);
  assert.equal(document.querySelectorAll('[data-supervisor-event-kind="consult"][data-supervisor-folded]').length, 1);
  const dispatchEl = document.querySelector('[data-supervisor-event-kind="dispatch"]');
  assert.ok(dispatchEl && !dispatchEl.hasAttribute('data-supervisor-folded'), 'dispatch stays unfolded');

  // One-line summary is visible while collapsed; full payload hidden.
  const replyCard = document.querySelector('[data-supervisor-event-kind="reply"]');
  assert.ok(replyCard);
  const summary = replyCard.querySelector('summary');
  assert.ok(summary && summary.textContent && summary.textContent.includes('卡 1 完成'), 'summary leads with machine one-liner');
  assert.ok(!(replyCard as unknown as HTMLDetailsElement).open, 'card collapsed by default');
  assert.ok(!summary.textContent!.includes('完整载荷'), 'summary shows the clipped one-liner, not the full payload');

  // Expand reveals the full payload (details semantics; body content stays mounted).
  await act(async () => {
    (replyCard as unknown as HTMLDetailsElement).open = true;
    replyCard!.dispatchEvent(new (window as unknown as typeof win).Event('toggle'));
  });
  assert.ok((replyCard as unknown as HTMLDetailsElement).open, 'expanded');
  assert.ok(replyCard.querySelector('[data-supervisor-reply-body]'), 'expanded card shows the full body');

  root.unmount();
  // NOTE: globals are intentionally left installed — the lazy markdown
  // renderer keeps async activity after unmount, and restoring `window` at
  // this point turns that activity into a post-test ReferenceError. Each
  // test file runs in its own node:test process, so nothing leaks.
});
