import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

test('AppBottomBar: real mount renders a fixed-height, shrink-0 status bar with count + clock', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost',
  });
  const window = dom.window;
  const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
  const installGlobal = (key: string, value: unknown) => {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  installGlobal('window', window);
  installGlobal('document', window.document);
  installGlobal('navigator', window.navigator);
  installGlobal('HTMLElement', window.HTMLElement);
  installGlobal('Element', window.Element);
  installGlobal('SVGElement', window.SVGElement);
  installGlobal('Node', window.Node);
  installGlobal('Event', window.Event);
  installGlobal('MouseEvent', window.MouseEvent);
  installGlobal('getComputedStyle', window.getComputedStyle.bind(window));
  installGlobal('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  installGlobal('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
  installGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { AppBottomBar } = await import('./AppBottomBar.tsx');
  const { APP_BOTTOM_BAR_HEIGHT } = await import('./bottomBarMetrics.ts');
  const rootNode = window.document.getElementById('root');
  assert.ok(rootNode);
  const root = createRoot(rootNode);

  try {
    await act(async () => {
      root.render(<AppBottomBar sessionCount={4} />);
    });

    const bar = window.document.querySelector<HTMLElement>('[data-app-bottom-bar]');
    assert.ok(bar, 'bottom bar should mount');
    assert.equal(bar.style.height, `${APP_BOTTOM_BAR_HEIGHT}px`, 'bar height matches the reserved constant');
    assert.match(bar.className, /shrink-0/, 'bar must be a non-shrinking flex child');
    assert.match(bar.className, /border-t/, 'bar must have a top divider');
    assert.match(bar.className, /bg-background/, 'bar must have an opaque themed background');
    assert.equal(bar.getAttribute('aria-label'), 'Netcatty status bar');

    const text = bar.textContent ?? '';
    assert.match(text, /Netcatty/, 'brand label is present');
    assert.equal(
      bar.querySelector('[data-bottom-bar-session-count]')?.textContent,
      '4',
      'session count is rendered',
    );
    assert.match(
      bar.querySelector('[data-bottom-bar-clock]')?.textContent ?? '',
      /^\d{2}:\d{2}$/,
      'clock is rendered as HH:MM',
    );

    // No locale keys: content is language-neutral, so no i18n churn.
    const source = fs.readFileSync(new URL('./AppBottomBar.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /useI18n|\bt\('/, 'bottom bar must not depend on locale strings');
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

test('AppBottomBar wiring: root flex child after work surface; overlays reserve its height', () => {
  const appView = fs.readFileSync(new URL('../application/app/AppView.tsx', import.meta.url), 'utf8');
  assert.match(appView, /import \{ AppBottomBar \} from '\.\.\/\.\.\/components\/AppBottomBar'/);
  assert.match(appView, /<AppBottomBar sessionCount=\{sessions\.length\} \/>/);
  assert.match(appView, /className="flex flex-col h-screen[^"]*netcatty-shell"/, 'root is a vertical flex column');

  // The bar is a sibling AFTER the flex-1 work surface, so that surface shrinks.
  const workSurface = appView.indexOf('className="flex-1 relative min-h-0"');
  const barMount = appView.indexOf('<AppBottomBar');
  assert.ok(workSurface >= 0 && barMount > workSurface, 'bar must follow the flex-1 work surface');

  const host = fs.readFileSync(new URL('./SettingsOverlayHost.tsx', import.meta.url), 'utf8');
  assert.match(host, /import \{ APP_BOTTOM_BAR_HEIGHT \} from '\.\/bottomBarMetrics'/);
  assert.match(host, /bottom: APP_BOTTOM_BAR_HEIGHT/, 'settings overlay must stop above the bar');
  assert.match(host, /<LazySettingsPage[^>]*fillViewport/, 'overlay asks settings page to fill the sized box');

  const page = fs.readFileSync(new URL('./SettingsPage.tsx', import.meta.url), 'utf8');
  assert.match(page, /fillViewport \? 'h-full' : 'h-screen'/,
    'overlay uses h-full; standalone settings window keeps h-screen');
  assert.doesNotMatch(
    page,
    /settings-window h-screen flex flex-col/,
    'the unconditional h-screen (which clipped bottom padding) must be gone',
  );
});
