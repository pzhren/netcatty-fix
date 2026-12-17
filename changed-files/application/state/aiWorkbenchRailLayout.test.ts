import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_WORKBENCH_RAIL_DEFAULT_WIDTH,
  AI_WORKBENCH_RAIL_MIN_WIDTH,
  AI_WORKBENCH_RAIL_MAX_WIDTH,
  clampWorkbenchRailWidth,
} from './aiWorkbenchRailLayout';

test('falls back to the default width for non-finite input', () => {
  assert.equal(clampWorkbenchRailWidth(NaN), AI_WORKBENCH_RAIL_DEFAULT_WIDTH);
  assert.equal(clampWorkbenchRailWidth(Infinity), AI_WORKBENCH_RAIL_DEFAULT_WIDTH);
  assert.equal(clampWorkbenchRailWidth(-Infinity), AI_WORKBENCH_RAIL_DEFAULT_WIDTH);
});

test('clamps to min/max and rounds to whole pixels', () => {
  assert.equal(clampWorkbenchRailWidth(10), AI_WORKBENCH_RAIL_MIN_WIDTH);
  assert.equal(clampWorkbenchRailWidth(9999), AI_WORKBENCH_RAIL_MAX_WIDTH);
  assert.equal(clampWorkbenchRailWidth(300.6), 301);
  assert.equal(clampWorkbenchRailWidth(300), 300);
});

test('viewport width caps the rail so the main area keeps 320px', () => {
  // 700 - 320 = 380, so a 450px drag must stop at 380.
  assert.equal(clampWorkbenchRailWidth(450, 700), 380);
  // Wide window: the static 480 cap wins.
  assert.equal(clampWorkbenchRailWidth(450, 1600), 450);
  assert.equal(clampWorkbenchRailWidth(9999, 1600), AI_WORKBENCH_RAIL_MAX_WIDTH);
  // Very narrow window: never cap below the rail minimum.
  assert.equal(clampWorkbenchRailWidth(450, 420), AI_WORKBENCH_RAIL_MIN_WIDTH);
});

test('invalid viewport values are ignored', () => {
  assert.equal(clampWorkbenchRailWidth(450, 0), 450);
  assert.equal(clampWorkbenchRailWidth(450, NaN), 450);
  assert.equal(clampWorkbenchRailWidth(450, -100), 450);
});
