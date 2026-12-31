// 验证 `<modelId>/<effort>` 的拆分与显示名解析。
// 2026-12-26 用户反馈：界面显示 group/openaiclaude/medium，
// 与 Magpie 目录的显示名（free-最强-国外 · routing group）不一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitModelEffort, modelDisplayLabel, buildModelOptions } from './modelPickerOptions';

const PRESETS = [
  { id: 'group/openaiclaude', name: 'free-最强-国外 · routing group' },
  { id: 'group/free', name: '国外-免费 · routing group' },
  { id: 'workbuddy/auto', name: 'auto · routing group' },
];

test('splitModelEffort strips a trailing /effort suffix', () => {
  assert.deepEqual(splitModelEffort('group/openaiclaude/medium'), {
    modelId: 'group/openaiclaude',
    effort: 'medium',
  });
  assert.deepEqual(splitModelEffort('group/openaiclaude'), {
    modelId: 'group/openaiclaude',
    effort: '',
  });
  assert.deepEqual(splitModelEffort('workbuddy/auto/high/xhigh'), {
    modelId: 'workbuddy/auto/high',
    effort: 'xhigh',
  });
  assert.deepEqual(splitModelEffort(''), { modelId: '', effort: '' });
});

test('modelDisplayLabel shows the catalog name, not the raw id', () => {
  assert.equal(modelDisplayLabel('group/openaiclaude/medium', PRESETS), 'free-最强-国外 · medium');
  assert.equal(modelDisplayLabel('group/free', PRESETS), '国外-免费');
});

test('modelDisplayLabel drops the routing-group suffix from the catalog name', () => {
  assert.equal(modelDisplayLabel('group/openaiclaude/medium', PRESETS), 'free-最强-国外 · medium');
  assert.doesNotMatch(modelDisplayLabel('group/openaiclaude/medium', PRESETS), /routing group/i);
});

test('modelDisplayLabel keeps the effort suffix and falls back to the raw id when unknown', () => {
  assert.equal(modelDisplayLabel('unknown-model/medium', PRESETS), 'unknown-model · medium');
});

test('buildModelOptions labels a configured-but-unknown current value through the same helper', () => {
  const options = buildModelOptions('group/openaiclaude/medium', false, PRESETS, 'CLI default');
  const hit = options.find((option) => option.value === 'group/openaiclaude/medium');
  assert.ok(hit, 'the configured model must stay selectable');
  assert.equal(hit!.label, 'free-最强-国外 · medium');
  assert.equal(hit!.sublabel, 'custom');
});

test('buildModelOptions keeps the CLI-default first option', () => {
  const options = buildModelOptions('', false, PRESETS, 'CLI default');
  assert.equal(options[0].value, '');
  assert.equal(options[0].label, 'CLI default');
});
