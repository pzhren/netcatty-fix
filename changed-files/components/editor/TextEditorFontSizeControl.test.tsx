import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('TextEditorFontSizeControl: real mount, popover, slider and reset drive the shared value', async () => {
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
  install('window', win);
  install('document', win.document);
  install('navigator', win.navigator);
  install('HTMLElement', win.HTMLElement);
  install('Element', win.Element);
  install('Node', win.Node);
  install('NodeFilter', win.NodeFilter);
  install('NodeList', win.NodeList);
  install('Document', win.Document);
  install('DocumentFragment', win.DocumentFragment);
  install('HTMLInputElement', win.HTMLInputElement);
  install('HTMLButtonElement', win.HTMLButtonElement);
  install('MutationObserver', win.MutationObserver);
  install('DOMRect', win.DOMRect);
  install('FocusEvent', win.FocusEvent);
  install('KeyboardEvent', win.KeyboardEvent);
  install('Event', win.Event);
  install('MouseEvent', win.MouseEvent);
  install('CustomEvent', win.CustomEvent);
  install('getComputedStyle', win.getComputedStyle.bind(win));
  install('requestAnimationFrame', win.requestAnimationFrame.bind(win));
  install('cancelAnimationFrame', win.cancelAnimationFrame.bind(win));
  install('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  win.HTMLElement.prototype.scrollIntoView = () => {};
  win.HTMLElement.prototype.hasPointerCapture = () => false;
  win.HTMLElement.prototype.setPointerCapture = () => {};
  win.HTMLElement.prototype.releasePointerCapture = () => {};

  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { TextEditorFontSizeControl } = await import('./TextEditorFontSizeControl.tsx');
  const rootNode = win.document.getElementById('root');
  assert.ok(rootNode);
  const root = createRoot(rootNode);
  const changes: number[] = [];
  // Controlled host mirrors the real pane: the parent owns the shared font size.
  const Host: React.FC = () => {
    const [size, setSize] = React.useState(14);
    return (
      <TextEditorFontSizeControl
        fontSize={size}
        onFontSizeChange={(next) => {
          changes.push(next);
          setSize(next);
        }}
      />
    );
  };

  try {
    await act(async () => {
      root.render(<Host />);
    });

    const trigger = win.document.querySelector<HTMLElement>('[data-section="text-editor-font-size"]');
    assert.ok(trigger, 'font-size trigger must mount in the toolbar');
    assert.equal(trigger.getAttribute('data-text-editor-font-size'), '14');
    assert.equal(
      trigger.querySelector('[data-text-editor-font-size-value]')?.textContent,
      '14',
      'current size is visible on the trigger',
    );

    await act(async () => {
      trigger.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });

    const popover = win.document.querySelector<HTMLElement>(
      '[data-section="text-editor-font-size-popover"]',
    );
    assert.ok(popover, 'clicking the trigger opens the font-size popover');
    const slider = popover.querySelector<HTMLInputElement>('[data-text-editor-font-size-slider]');
    assert.ok(slider);
    assert.equal(slider.min, '10');
    assert.equal(slider.max, '24');
    assert.equal(slider.value, '14');

    await act(async () => {
      // React tracks the last value via its own descriptor; assigning `value`
      // directly is ignored. Use the native setter, then fire `input`.
      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        win.HTMLInputElement.prototype,
        "value",
      )?.set;
      assert.ok(nativeValueSetter);
      nativeValueSetter.call(slider, "18");
      slider.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    assert.deepEqual(changes, [18], 'slider reports the chosen size');

    const reset = popover.querySelector<HTMLButtonElement>('[data-text-editor-font-size-reset]');
    assert.ok(reset);
    await act(async () => {
      reset.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(changes, [18, 14], 'reset returns to the 14px default');
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
