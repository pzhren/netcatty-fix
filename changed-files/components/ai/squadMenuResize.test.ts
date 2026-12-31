import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SQUAD_MENU_MIN_WIDTH,
  clampSquadMenuBox,
  parseSquadMenuBox,
  resizeSquadMenuBox,
} from './squadMenuResize.ts';

test('right edge drag widens/narrows and keeps left anchored', () => {
  const start = { width: 380, left: 0 };
  assert.deepEqual(resizeSquadMenuBox(start, 120, 'right', 1600), { width: 500, left: 0 });
  assert.equal(resizeSquadMenuBox(start, -200, 'right', 1600).width, SQUAD_MENU_MIN_WIDTH);
});

test('left edge drag keeps right edge anchored and respects viewport left bound', () => {
  const start = { width: 380, left: 100 }; // right edge at 480
  const wider = resizeSquadMenuBox(start, -100, 'left', 1600);
  assert.equal(wider.width, 480);
  assert.equal(wider.left + wider.width, 480, 'right edge must stay anchored');

  // Drag far left past allowed offset -> clamped at min left offset (-240)
  const clamped = resizeSquadMenuBox(start, -500, 'left', 1280);
  assert.ok(clamped.left >= -240);
  assert.equal(clamped.left + clamped.width, 480, 'right edge still anchored after clamp');
});

test('parseSquadMenuBox persists and restores width/left, falls back on bad data', () => {
  const box = { width: 460, left: 40 };
  const raw = JSON.stringify(box);
  assert.deepEqual(parseSquadMenuBox(raw, 1440), box);
  assert.deepEqual(parseSquadMenuBox('{bad json', 1440), { width: 380, left: 0 });
  assert.deepEqual(parseSquadMenuBox('520', 1440), { width: 520, left: 0 });
  // Out-of-bounds stored values clamped safely on next launch.
  const c = parseSquadMenuBox(JSON.stringify({ width: 9000, left: 8000 }), 1024);
  assert.ok(c.width <= 920);
  assert.ok(c.left <= 320);
});
