import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRANCH_WINDOW_MIN_HEIGHT,
  BRANCH_WINDOW_MIN_WIDTH,
  clampBranchWindowRect,
  defaultBranchWindowRect,
  moveBranchWindowRect,
  parseBranchWindowRect,
  resizeBranchWindowRect,
} from './branchFloatingWindow';

const viewport = { width: 1440, height: 900 };

test('parseBranchWindowRect rejects malformed storage values', () => {
  assert.equal(parseBranchWindowRect(null), null);
  assert.equal(parseBranchWindowRect('{}'), null);
  assert.equal(parseBranchWindowRect({ x: 0, y: 0, width: Number.NaN, height: 400 }), null);
  assert.deepEqual(
    parseBranchWindowRect({ x: 100, y: 80, width: 420, height: 560 }),
    { x: 100, y: 80, width: 420, height: 560 },
  );
});

test('defaultBranchWindowRect sits on the right within viewport', () => {
  const rect = defaultBranchWindowRect(viewport);
  assert.ok(rect.width >= BRANCH_WINDOW_MIN_WIDTH);
  assert.ok(rect.height >= BRANCH_WINDOW_MIN_HEIGHT);
  assert.ok(rect.x >= 0 && rect.x + rect.width <= viewport.width);
  assert.ok(rect.y >= 0 && rect.y + rect.height <= viewport.height);
});

test('moveBranchWindowRect moves freely and clamps off-screen positions', () => {
  const start = { x: 800, y: 150, width: 420, height: 560 };
  const moved = moveBranchWindowRect(start, -500, 120, viewport);
  assert.deepEqual(moved, { x: 300, y: 270, width: 420, height: 560 });

  const farOff = moveBranchWindowRect(start, 5000, -5000, viewport);
  assert.ok(farOff.x <= viewport.width - 80);
  assert.ok(farOff.y >= 0);
});

test('resizeBranchWindowRect supports corners/edges and min/max bounds', () => {
  const start = { x: 800, y: 150, width: 420, height: 560 };
  const se = resizeBranchWindowRect(start, 'se', 120, -90, viewport);
  assert.deepEqual(se, { x: 800, y: 150, width: 540, height: 470 });

  const nw = resizeBranchWindowRect(start, 'nw', 80, 60, viewport);
  assert.deepEqual(nw, { x: 880, y: 210, width: 340, height: 500 });

  // Shrinking below minimum must not push the top-left past minimum size.
  const tiny = resizeBranchWindowRect(start, 'nw', 2000, 2000, viewport);
  assert.equal(tiny.width, BRANCH_WINDOW_MIN_WIDTH);
  assert.equal(tiny.height, BRANCH_WINDOW_MIN_HEIGHT);
  assert.equal(tiny.x + tiny.width, start.x + start.width);
  assert.equal(tiny.y + tiny.height, start.y + start.height);

  // Growing east past the viewport must clamp at the right margin.
  const wide = resizeBranchWindowRect(start, 'e', 5000, 0, viewport);
  assert.ok(wide.x + wide.width <= viewport.width);
});

test('clampBranchWindowRect keeps persisted rects valid after window shrinks', () => {
  const clamped = clampBranchWindowRect(
    { x: 1200, y: 800, width: 600, height: 700 },
    { width: 1024, height: 640 },
  );
  assert.ok(clamped.x >= 0);
  assert.ok(clamped.y >= 0);
  assert.ok(clamped.x + clamped.width <= 1024);
  assert.ok(clamped.y + clamped.height <= 640);
});
