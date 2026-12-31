import assert from 'node:assert/strict';
import test from 'node:test';
import { extractHttpHrefFromTarget, handleMarkdownLinkClickCapture } from './chatLinkRouting';

function makeAnchor(href: string) {
  const anchor = {
    href,
    getAttribute: (k: string) => (k === 'href' ? href : null),
    closest: (sel: string) => (sel === 'a[href]' ? anchor : null),
  };
  return anchor;
}

test('extractHttpHrefFromTarget returns http(s) href inside boundary only', () => {
  const a = makeAnchor('https://example.com/doc');
  const inside = { contains: (el: unknown) => el === a };
  assert.equal(extractHttpHrefFromTarget(a as never, inside as never), 'https://example.com/doc');

  const mail = makeAnchor('mailto:test@example.com');
  assert.equal(extractHttpHrefFromTarget(mail as never, inside as never), null);

  const outside = { contains: () => false };
  assert.equal(extractHttpHrefFromTarget(a as never, outside as never), null);
  assert.equal(extractHttpHrefFromTarget({} as never, inside as never), null);
});

test('handleMarkdownLinkClickCapture marks handled and does not call openExternal when listener prevents default', () => {
  const events: string[] = [];
  const calls: string[] = [];
  const fakeWindow = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: (ev: CustomEvent) => {
      events.push(ev.type);
      ev.preventDefault();
      return false; // listener prevented default → handled
    },
    open: () => {},
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).netcatty = { openExternal: async (u: string) => { calls.push(u); } };

  const anchor = makeAnchor('https://github.com/org/repo');
  const boundary = { contains: (el: unknown) => el === anchor, closest: () => ({}) };
  let prevented = false;
  handleMarkdownLinkClickCapture({
    currentTarget: boundary as never,
    target: anchor as never,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => {},
  } as never);

  assert.equal(prevented, true);
  assert.deepEqual(events, ['netcatty:open-web-in-sidebar']);
  assert.deepEqual(calls, []);
});

test('handleMarkdownLinkClickCapture falls back to openExternal when not handled by workbench', () => {
  const calls: string[] = [];
  (globalThis as Record<string, unknown>).window = {
    dispatchEvent: () => true, // nobody prevented default
    open: () => {},
    netcatty: { openExternal: async (u: string) => { calls.push(u); } },
  };

  const anchor = makeAnchor('https://arxiv.org/abs/1234');
  const boundary = { contains: (el: unknown) => el === anchor, closest: () => null };
  handleMarkdownLinkClickCapture({
    currentTarget: boundary as never,
    target: anchor as never,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as never);

  assert.deepEqual(calls, ['https://arxiv.org/abs/1234']);
});
