import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseHiddenUiThemeIds,
  serializeHiddenUiThemeIds,
} from "./useHiddenUiThemes";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

test("parseHiddenUiThemeIds: empty and malformed values yield an empty list", () => {
  assert.deepEqual(parseHiddenUiThemeIds(null), []);
  assert.deepEqual(parseHiddenUiThemeIds(""), []);
  assert.deepEqual(parseHiddenUiThemeIds("not-json"), []);
  assert.deepEqual(parseHiddenUiThemeIds('{"a":1}'), []);
  assert.deepEqual(parseHiddenUiThemeIds("null"), []);
});

test("parseHiddenUiThemeIds: keeps only non-empty strings and de-duplicates", () => {
  assert.deepEqual(
    parseHiddenUiThemeIds('["snow","macos-sonoma","snow","",1,null]'),
    ["snow", "macos-sonoma"],
  );
});

test("serializeHiddenUiThemeIds: round-trips and de-duplicates", () => {
  const ids = ["macos-sonoma", "snow", "macos-sonoma"];
  assert.deepEqual(parseHiddenUiThemeIds(serializeHiddenUiThemeIds(ids)), ["macos-sonoma", "snow"]);
  assert.equal(serializeHiddenUiThemeIds([]), "[]");
});

test("appearance tab wires the hidden-theme persistence into swatch rendering", () => {
  const source = read("components/settings/tabs/SettingsAppearanceTab.tsx");
  assert.match(source, /useHiddenUiThemes\(\)/);
  assert.match(source, /hiddenIds/);
  assert.match(source, /hide\(/);
  assert.match(source, /restore\(/);
  assert.match(source, /restoreAll/);
  // Hidden presets must be filtered out of the visible swatch list.
  assert.match(source, /filter\(\(preset\) => !hiddenIds\.includes\(preset\.id\)\)/);
});

test("hidden UI theme storage key is defined and referenced", () => {
  const keys = read("infrastructure/config/storageKeys.ts");
  const hook = read("application/state/useHiddenUiThemes.ts");
  assert.match(keys, /STORAGE_KEY_HIDDEN_UI_THEMES = 'netcatty_hidden_ui_themes_v1'/);
  assert.match(hook, /STORAGE_KEY_HIDDEN_UI_THEMES/);
});

test("follow-app resolver falls back to a lightness-matched terminal theme", () => {
  const resolver = read("domain/terminalAppearance.ts");
  assert.match(resolver, /FOLLOW_APP_MODE_DEFAULT_TERMINAL_THEME/);
  assert.match(resolver, /light: 'netcatty-light'/);
  assert.match(resolver, /dark: 'netcatty-dark'/);
});
