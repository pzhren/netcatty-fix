import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

test('TerminalSplitButton: visible button + both split directions + no-callback guard', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost',
  });
  const window = dom.window;
  const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
  const installGlobal = (key: string, value: unknown) => {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  installGlobal('window', window);
  installGlobal('document', window.document);
  installGlobal('navigator', window.navigator);
  installGlobal('HTMLElement', window.HTMLElement);
  installGlobal('HTMLInputElement', window.HTMLInputElement);
  installGlobal('HTMLTextAreaElement', window.HTMLTextAreaElement);
  installGlobal('Element', window.Element);
  installGlobal('SVGElement', window.SVGElement);
  installGlobal('Node', window.Node);
  installGlobal('NodeFilter', window.NodeFilter);
  installGlobal('MutationObserver', window.MutationObserver);
  installGlobal('CustomEvent', window.CustomEvent);
  installGlobal('DOMRect', window.DOMRect);
  installGlobal('Event', window.Event);
  installGlobal('KeyboardEvent', window.KeyboardEvent);
  installGlobal('MouseEvent', window.MouseEvent);
  installGlobal('PointerEvent', window.MouseEvent);
  installGlobal('getComputedStyle', window.getComputedStyle.bind(window));
  installGlobal('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  installGlobal('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
  installGlobal('ResizeObserver', ResizeObserverStub);
  installGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  // Radix Popover/DismissableLayer asks for pointer capture APIs that jsdom
  // does not implement. They are no-ops for this interaction test.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.setPointerCapture = () => {};
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};

  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('../../application/i18n/I18nProvider.tsx');
  const { TerminalSplitButton } = await import('./TerminalSplitButton.tsx');
  const rootNode = window.document.getElementById('root');
  assert.ok(rootNode);
  const root = createRoot(rootNode);
  const actions: string[] = [];

  try {
    await act(async () => {
      root.render(
        <I18nProvider locale="zh-CN">
          <TerminalSplitButton
            onSplitHorizontal={() => actions.push('horizontal')}
            onSplitVertical={() => actions.push('vertical')}
          />
        </I18nProvider>,
      );
    });

    const trigger = window.document.querySelector<HTMLElement>('[data-section="terminal-split-button"]');
    assert.ok(trigger, 'split button should render in the terminal toolbar');
    assert.equal(trigger.getAttribute('aria-label'), '分屏');

    await act(async () => trigger.click());
    const horizontal = window.document.querySelector<HTMLElement>('[data-split-direction="horizontal"]');
    const vertical = window.document.querySelector<HTMLElement>('[data-split-direction="vertical"]');
    assert.ok(horizontal, 'horizontal split item should be visible');
    assert.ok(vertical, 'vertical split item should be visible');
    assert.match(horizontal.textContent ?? '', /水平分屏/);
    assert.match(vertical.textContent ?? '', /垂直分屏/);

    await act(async () => horizontal.click());
    assert.deepEqual(actions, ['horizontal']);
    assert.equal(
      window.document.querySelector('[data-split-direction="horizontal"]'),
      null,
      'picking a direction should close the popover',
    );

    await act(async () => trigger.click());
    const verticalAgain = window.document.querySelector<HTMLElement>('[data-split-direction="vertical"]');
    assert.ok(verticalAgain, 'popover should reopen');
    await act(async () => verticalAgain.click());
    assert.deepEqual(actions, ['horizontal', 'vertical']);

    // With neither handler the button must not take up toolbar space.
    await act(async () => {
      root.render(
        <I18nProvider locale="zh-CN">
          <TerminalSplitButton />
        </I18nProvider>,
      );
    });
    assert.equal(window.document.querySelector('[data-section="terminal-split-button"]'), null);
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('TerminalSplitButton wiring: mounted in TerminalView before broadcast, i18n in 5 locales', () => {
  const view = fs.readFileSync(new URL('./TerminalView.tsx', import.meta.url), 'utf8');
  assert.match(view, /import \{ TerminalSplitButton \} from '\.\/TerminalSplitButton'/);
  assert.match(view, /<TerminalSplitButton\b/);
  assert.match(view, /onSplitHorizontal=\{onSplitHorizontal\}/);
  assert.match(view, /onSplitVertical=\{onSplitVertical\}/);
  // The split button must be the first control in the right-hand action group.
  const group = view.indexOf('className="flex items-center gap-0.5 flex-shrink-0"');
  const split = view.indexOf('<TerminalSplitButton');
  const broadcast = view.indexOf('{onToggleBroadcast && (');
  assert.ok(group >= 0 && split > group && split < broadcast, 'split button should sit at the red-box position');

  for (const loc of ['zh-CN', 'zh-TW', 'en', 'ru', 'es']) {
    const files = fs.readdirSync(new URL(`../../application/i18n/locales/${loc}/`, import.meta.url))
      .filter((name) => name.endsWith('.ts'));
    const found = files.some((name) => {
      const source = fs.readFileSync(new URL(`../../application/i18n/locales/${loc}/${name}`, import.meta.url), 'utf8');
      return source.includes("'terminal.toolbar.splitPane'");
    });
    assert.ok(found, `terminal.toolbar.splitPane should exist in ${loc}`);
  }
});
