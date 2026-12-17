import assert from "node:assert/strict";
import test from "node:test";

import {
  CHROME_THEME_CSS_CACHE_MAX_ENTRIES,
  _cacheChromeThemeCssForTests,
  _getChromeThemeCssCacheStatsForTests,
  scheduleChromeLayoutAnimation,
  syncActiveChromeTheme,
  themeFingerprint,
} from "./useActiveChromeTheme.ts";
import { TERMINAL_THEMES } from "../../infrastructure/config/terminalThemes.ts";
import { readFileSync } from "node:fs";

function createInlineStyle() {
  const values = new Map<string, string>();
  return {
    getPropertyValue: (name: string) => values.get(name) ?? "",
    setProperty: (name: string, value: string) => values.set(name, value),
    removeProperty: (name: string) => values.delete(name),
  };
}

function createRafRoot() {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const view = {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      callbacks.delete(id);
    },
  };
  const root = {
    ownerDocument: { defaultView: view },
  } as unknown as HTMLElement;

  const flushFrame = () => {
    const [id, callback] = callbacks.entries().next().value ?? [];
    if (!id || !callback) return false;
    callbacks.delete(id);
    callback(0);
    return true;
  };

  return { root, flushFrame };
}

test("chrome layout animations wait until theme settle frames complete", () => {
  const { root, flushFrame } = createRafRoot();
  let ran = false;

  const cancel = scheduleChromeLayoutAnimation(() => {
    ran = true;
  }, root);

  while (!ran && flushFrame()) {
    // Drain scheduled animation frames.
  }
  assert.equal(ran, true);
  cancel();
});

test("syncActiveChromeTheme skips surface refresh when the active theme fingerprint is unchanged", () => {
  const globalWithDocument = globalThis as typeof globalThis & { document?: Document };
  const originalDocument = globalWithDocument.document;
  const theme = TERMINAL_THEMES[0];
  assert.ok(theme);
  const topTabsRoot = {
    style: createInlineStyle(),
  };
  const documentElement = {
    dataset: { activeChromeTheme: themeFingerprint(theme) },
  };
  const fakeDocument = {
    documentElement,
    querySelector: (selector: string) => selector === "[data-top-tabs-root]" ? topTabsRoot : null,
  };
  globalWithDocument.document = fakeDocument as unknown as Document;

  try {
    syncActiveChromeTheme(theme, () => {
      throw new Error("app theme should not be restored for an unchanged active chrome theme");
    });

    assert.equal(topTabsRoot.style.getPropertyValue("--top-tabs-bg"), "");
    assert.equal(topTabsRoot.style.getPropertyValue("--top-tabs-active-bg"), "");
    assert.equal(topTabsRoot.style.getPropertyValue("--top-tabs-accent"), "");
  } finally {
    if (originalDocument) {
      globalWithDocument.document = originalDocument;
    } else {
      delete globalWithDocument.document;
    }
  }
});

test("active chrome theme foreground uses contrast calculation", () => {
  const source = readFileSync(new URL("./useActiveChromeTheme.ts", import.meta.url), "utf8");

  assert.match(source, /resolveReadableForegroundForHsl\(cursor\)/);
  assert.doesNotMatch(source, /cursorLightness > 55/);
});

test("edited theme previews cannot grow the chrome CSS cache without bound", () => {
  const base = TERMINAL_THEMES[0];
  assert.ok(base);
  let latestFingerprint = "";
  for (let index = 0; index < CHROME_THEME_CSS_CACHE_MAX_ENTRIES * 2; index += 1) {
    const theme = {
      ...base,
      id: `edited-preview-${index}`,
      colors: {
        ...base.colors,
        background: `#${index.toString(16).padStart(6, "0")}`,
      },
    };
    latestFingerprint = themeFingerprint(theme);
    _cacheChromeThemeCssForTests(theme);
  }

  const stats = _getChromeThemeCssCacheStatsForTests();
  assert.equal(stats.size, CHROME_THEME_CSS_CACHE_MAX_ENTRIES);
  assert.equal(stats.keys.at(-1), latestFingerprint);
});

function createThemeDomStub() {
  const headChildren: Array<{ id: string; textContent: string; remove: () => void }> = [];
  const topTabsRoot = { style: createInlineStyle() };
  const root = {
    dataset: {} as Record<string, string | undefined>,
    classList: (() => {
      const classes = new Set<string>();
      return {
        add: (name: string) => classes.add(name),
        remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
        contains: (name: string) => classes.has(name),
      };
    })(),
    style: createInlineStyle(),
    removeAttribute: () => {},
    ownerDocument: null as unknown as Document,
  };
  const fakeDocument = {
    documentElement: root,
    head: {
      appendChild: (element: (typeof headChildren)[number]) => {
        headChildren.push(element);
        return element;
      },
    },
    getElementById: (id: string) => headChildren.find((element) => element.id === id) ?? null,
    createElement: (_tag: string) => {
      const element: (typeof headChildren)[number] = {
        id: "",
        textContent: "",
        remove: () => {
          const index = headChildren.indexOf(element);
          if (index >= 0) headChildren.splice(index, 1);
        },
      };
      return element;
    },
    querySelector: (selector: string) =>
      selector === "[data-top-tabs-root]" ? topTabsRoot : null,
  };
  root.ownerDocument = fakeDocument as unknown as Document;
  return { fakeDocument, root, headChildren, topTabsRoot };
}

function withThemeDocument(fakeDocument: unknown, fn: () => void): void {
  const globals = globalThis as typeof globalThis & { document?: Document };
  const original = globals.document;
  globals.document = fakeDocument as Document;
  try {
    fn();
  } finally {
    if (original) globals.document = original;
    else delete globals.document;
  }
}

function darkTerminalTheme() {
  const theme = TERMINAL_THEMES.find((candidate) => candidate.type === "dark");
  assert.ok(theme, "expected a dark terminal theme preset");
  return theme;
}

test("explicit light UI theme is not overridden by a dark terminal chrome theme", () => {
  const { fakeDocument, root, headChildren, topTabsRoot } = createThemeDomStub();
  withThemeDocument(fakeDocument, () => {
    root.classList.add("light");
    syncActiveChromeTheme(darkTerminalTheme()!, () => {}, "light");

    assert.equal(root.classList.contains("light"), true);
    assert.equal(root.classList.contains("dark"), false);
    assert.equal(headChildren.length, 0, "no !important :root override must be injected");
    assert.equal(root.dataset.activeChromeThemeMode, "locked");
    assert.equal(topTabsRoot.style.getPropertyValue("--background"), "");
  });
});

test("system theme still lets the terminal chrome theme drive the app chrome", () => {
  const { fakeDocument, root, headChildren } = createThemeDomStub();
  withThemeDocument(fakeDocument, () => {
    root.classList.add("light");
    syncActiveChromeTheme(darkTerminalTheme()!, () => {}, "system");

    assert.equal(root.classList.contains("dark"), true);
    assert.equal(headChildren.length, 1);
    assert.match(headChildren[0]!.textContent, /--background:[^;]*!important/);
    assert.equal(root.dataset.activeChromeThemeMode, "follow");
  });
});

test("switching from system to an explicit light theme removes an applied override", () => {
  const { fakeDocument, root, headChildren } = createThemeDomStub();
  withThemeDocument(fakeDocument, () => {
    const theme = darkTerminalTheme()!;
    syncActiveChromeTheme(theme, () => {}, "system");
    assert.equal(headChildren.length, 1);

    // Same terminal theme fingerprint: without the mode in the short-circuit
    // key this would return early and leave the dark override in place.
    syncActiveChromeTheme(theme, () => {}, "light");
    assert.equal(headChildren.length, 0, "stale dark chrome override must be removed");
    assert.equal(root.dataset.activeChromeThemeMode, "locked");
  });
});
