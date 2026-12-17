import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_WORKBENCH_PANEL_DEFAULT_WIDTH,
  AI_WORKBENCH_PANEL_MIN_WIDTH,
  AI_WORKBENCH_PANEL_MAX_WIDTH,
  clampWorkbenchPanelWidth,
} from './aiWorkbenchPanelLayout';

test('panel width defaults match the old w-72 (288px)', () => {
  assert.equal(AI_WORKBENCH_PANEL_DEFAULT_WIDTH, 288);
});

test('clamps widths below the minimum up to MIN', () => {
  assert.equal(clampWorkbenchPanelWidth(0), AI_WORKBENCH_PANEL_MIN_WIDTH);
  assert.equal(clampWorkbenchPanelWidth(-50), AI_WORKBENCH_PANEL_MIN_WIDTH);
});

test('clamps widths above the maximum down to MAX', () => {
  assert.equal(clampWorkbenchPanelWidth(2000), AI_WORKBENCH_PANEL_MAX_WIDTH);
});

test('respects the viewport so the main area keeps room', () => {
  // 1024px viewport − 320px main area minimum → 704px cap (below MAX 720).
  assert.equal(clampWorkbenchPanelWidth(720, 1024), 704);
  // Very narrow window: cap never goes below MIN.
  assert.equal(clampWorkbenchPanelWidth(720, 300), AI_WORKBENCH_PANEL_MIN_WIDTH);
});

test('rounds fractional widths and falls back on non-finite input', () => {
  assert.equal(clampWorkbenchPanelWidth(300.6), 301);
  assert.equal(clampWorkbenchPanelWidth(Number.NaN), AI_WORKBENCH_PANEL_DEFAULT_WIDTH);
  assert.equal(clampWorkbenchPanelWidth(Number.POSITIVE_INFINITY), AI_WORKBENCH_PANEL_DEFAULT_WIDTH);
});
