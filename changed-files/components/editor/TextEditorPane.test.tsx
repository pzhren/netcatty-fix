import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  canPromoteTextEditor,
  getTextEditorContentStats,
  isTextEditorCommandWEnabled,
  isTextEditorReadOnly,
  TextEditorPromoteButton,
} from "./TextEditorPane.tsx";
import { TooltipProvider } from "../ui/tooltip.tsx";
import { DEFAULT_KEY_BINDINGS } from "../../domain/models/keyBindings.ts";

const wrap = (child: React.ReactElement) =>
  React.createElement(TooltipProvider, null, child);

test("disables promoting a modal editor to a tab while a save is running", () => {
  assert.equal(canPromoteTextEditor({ saving: true }), false);
  assert.equal(canPromoteTextEditor({ saving: false }), true);
  assert.equal(isTextEditorReadOnly({ saving: true }), true);
  assert.equal(isTextEditorReadOnly({ saving: false }), false);
});

test("renders the promote button disabled while a save is running", () => {
  const savingMarkup = renderToStaticMarkup(
    wrap(
      React.createElement(TextEditorPromoteButton, {
        saving: true,
        onPromoteToTab: () => {},
        title: "Maximize",
      }),
    ),
  );
  const idleMarkup = renderToStaticMarkup(
    wrap(
      React.createElement(TextEditorPromoteButton, {
        saving: false,
        onPromoteToTab: () => {},
        title: "Maximize",
      }),
    ),
  );

  assert.match(savingMarkup, /disabled=""/);
  assert.doesNotMatch(idleMarkup, /disabled=""/);
});

test("counts editor content without allocating line arrays", () => {
  assert.deepEqual(getTextEditorContentStats(""), { lineCount: 1, charCount: 0 });
  assert.deepEqual(getTextEditorContentStats("one\ntwo\n"), { lineCount: 3, charCount: 8 });
});

test("Monaco Cmd+W follows the current close-tab binding", () => {
  const closeTabBinding = DEFAULT_KEY_BINDINGS.find((binding) => binding.action === "closeTab");
  assert.ok(closeTabBinding);

  assert.equal(isTextEditorCommandWEnabled({ hotkeyScheme: "mac", closeTabBinding, isMac: true }), true);
  assert.equal(isTextEditorCommandWEnabled({ hotkeyScheme: "pc", closeTabBinding, isMac: false }), true);
  assert.equal(isTextEditorCommandWEnabled({ hotkeyScheme: "pc", closeTabBinding, isMac: true }), false);
  assert.equal(isTextEditorCommandWEnabled({ hotkeyScheme: "mac", closeTabBinding, isMac: false }), false);
  assert.equal(isTextEditorCommandWEnabled({ hotkeyScheme: "disabled", closeTabBinding, isMac: true }), false);
  assert.equal(isTextEditorCommandWEnabled({
    hotkeyScheme: "mac",
    closeTabBinding: { ...closeTabBinding, mac: "⌘ + E" },
    isMac: true,
  }), false);
});

test("TextEditorPane font-size wiring: shared store, Monaco update and WYSIWYG variable", () => {
  const pane = fs.readFileSync(new URL("./TextEditorPane.tsx", import.meta.url), "utf8");

  assert.match(pane, /readTextEditorFontSize,/);
  assert.match(pane, /subscribeTextEditorFontSize\(setFontSize\)/);
  assert.match(pane, /writeTextEditorFontSize\(next\)/);
  assert.match(pane, /editorRef\.current\?\.updateOptions\(\{ fontSize \}\)/);
  assert.match(pane, /\buseEffect\(\(\) => \{[\s\S]*?updateOptions\(\{ fontSize \}\)[\s\S]*?\}, \[fontSize\]\)/);
  assert.match(pane, /fontSize,/, "Monaco options use the shared value");
  assert.doesNotMatch(pane, /fontSize: 14,/, "hardcoded 14px must be gone");
  assert.match(pane, /<TextEditorFontSizeControl/);
  assert.match(pane, /--netcatty-editor-font-size/);
  assert.match(pane, /\$\{fontSize\}px/);
  assert.match(pane, /style=\{paneStyle\}/);

  const css = fs.readFileSync(new URL("./MarkdownWysiwygEditor.css", import.meta.url), "utf8");
  assert.match(css, /font-size: var\(--netcatty-editor-font-size, 14px\)/);

  const store = fs.readFileSync(
    new URL("../../lib/textEditorFontSize.ts", import.meta.url),
    "utf8",
  );
  assert.match(store, /DEFAULT_TEXT_EDITOR_FONT_SIZE = 14/);
  assert.match(store, /TEXT_EDITOR_FONT_SIZE_RANGE = \{ min: 10, max: 24 \}/);

  for (const locale of ["zh-CN", "zh-TW", "en", "ru", "es"]) {
    const dict = fs.readFileSync(
      new URL(`../../application/i18n/locales/${locale}/terminal.ts`, import.meta.url),
      "utf8",
    );
    assert.match(dict, /'sftp\.editor\.fontSize':/, `${locale} has fontSize label`);
    assert.match(dict, /'sftp\.editor\.resetFontSize':/, `${locale} has reset label`);
  }
});
