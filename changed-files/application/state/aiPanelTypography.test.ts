import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_CHAT_FONT_SIZES,
  AI_CHAT_FONT_SIZE_DEFAULT,
  AI_TEXT_LINE_HEIGHTS,
  AI_TEXT_LINE_HEIGHT_DEFAULT,
  normalizeAiChatFontSize,
  normalizeAiTextLineHeight,
} from './aiPanelTypography';

test('aiPanelTypography: font size only accepts advertised px options', () => {
  for (const size of AI_CHAT_FONT_SIZES) {
    assert.equal(normalizeAiChatFontSize(size), size);
    assert.equal(normalizeAiChatFontSize(String(size)), size);
  }
  assert.equal(normalizeAiChatFontSize(13), AI_CHAT_FONT_SIZE_DEFAULT);
  assert.equal(normalizeAiChatFontSize(999), AI_CHAT_FONT_SIZE_DEFAULT, 'junk falls back');
  assert.equal(normalizeAiChatFontSize('abc'), AI_CHAT_FONT_SIZE_DEFAULT);
  assert.equal(normalizeAiChatFontSize(undefined), AI_CHAT_FONT_SIZE_DEFAULT);
  assert.equal(normalizeAiChatFontSize(14.5), AI_CHAT_FONT_SIZE_DEFAULT, 'off-list value rejected');
});

test('aiPanelTypography: line height only accepts advertised multipliers', () => {
  for (const value of AI_TEXT_LINE_HEIGHTS) {
    assert.equal(normalizeAiTextLineHeight(value), value);
    assert.equal(normalizeAiTextLineHeight(String(value)), value);
  }
  assert.equal(normalizeAiTextLineHeight(1.5), AI_TEXT_LINE_HEIGHT_DEFAULT);
  assert.equal(normalizeAiTextLineHeight(1.3), AI_TEXT_LINE_HEIGHT_DEFAULT, 'junk falls back');
  assert.equal(normalizeAiTextLineHeight('x'), AI_TEXT_LINE_HEIGHT_DEFAULT);
  assert.equal(normalizeAiTextLineHeight(null), AI_TEXT_LINE_HEIGHT_DEFAULT);
});

test('aiPanelTypography: option lists include historical defaults', () => {
  assert.ok((AI_CHAT_FONT_SIZES as readonly number[]).includes(13), '13px default is selectable');
  assert.ok((AI_TEXT_LINE_HEIGHTS as readonly number[]).includes(1.5), '1.5 default is selectable');
  assert.ok(AI_TEXT_LINE_HEIGHTS.includes(1), '1.0 option present (user example)');
  assert.ok(AI_TEXT_LINE_HEIGHTS.includes(1.25), '1.25 option present (user example)');
});
