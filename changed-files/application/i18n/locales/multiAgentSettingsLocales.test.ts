import test from 'node:test';
import assert from 'node:assert/strict';

import { enAiMessages } from './en/ai.ts';
import { esAiMessages } from './es/ai.ts';
import { ruAiMessages } from './ru/ai.ts';
import { zhCNAiMessages } from './zh-CN/ai.ts';
import { zhTWAiMessages } from './zh-TW/ai.ts';

const MULTI_AGENT_SETTINGS_KEYS = [
  'settings.multiAgent.title',
  'settings.multiAgent.description',
  'settings.multiAgent.role.lead',
  'settings.multiAgent.role.reviewer',
  'settings.multiAgent.role.executor',
  'settings.multiAgent.role.monitor',
  'settings.multiAgent.notSet',
  'settings.multiAgent.emptyHint',
  'settings.multiAgent.familyViolation',
  'settings.multiAgent.hub.title',
  'settings.multiAgent.hub.description',
  'settings.multiAgent.hub.catty',
  'settings.multiAgent.field.name',
  'settings.multiAgent.field.namePlaceholder',
  'settings.multiAgent.unnamedProfile',
  'settings.multiAgent.field.role',
  'settings.multiAgent.field.agent',
  'settings.multiAgent.field.model',
  'settings.multiAgent.field.modelPlaceholder',
  'settings.multiAgent.field.modelDefault',
  'settings.multiAgent.presets.title',
  'settings.multiAgent.presets.hint',
  'settings.multiAgent.preset.classic',
  'settings.multiAgent.preset.minimal',
  'settings.multiAgent.preset.claudeLead',
  'settings.multiAgent.preset.mixed',
  'settings.multiAgent.presetShort.classic',
  'settings.multiAgent.presetShort.minimal',
  'settings.multiAgent.presetShort.claudeLead',
  'settings.multiAgent.presetShort.mixed',
  'settings.multiAgent.preset.rolesCount',
  'settings.multiAgent.field.permission',
  'settings.multiAgent.permission.default',
  'settings.multiAgent.permission.readonly',
  'settings.multiAgent.permission.confirm',
  'settings.multiAgent.permission.auto',
  'settings.multiAgent.agent.catty',
  'settings.multiAgent.newProfileName',
  'settings.multiAgent.addProfile',
  'settings.multiAgent.deleteProfile',
  'settings.multiAgent.panel.details',
] as const;

test('multi-agent settings copy exists in every supported locale', () => {
  const locales = {
    en: enAiMessages,
    es: esAiMessages,
    ru: ruAiMessages,
    'zh-CN': zhCNAiMessages,
    'zh-TW': zhTWAiMessages,
  } as const;

  for (const [locale, messages] of Object.entries(locales)) {
    for (const key of MULTI_AGENT_SETTINGS_KEYS) {
      const value = (messages as Record<string, unknown>)[key];
      assert.equal(typeof value, 'string', `${locale} missing ${key}`);
      assert.ok((value as string).length > 0, `${locale} empty ${key}`);
    }
  }
});

test('familyViolation copy keeps the {reason} interpolation slot', () => {
  for (const messages of [enAiMessages, esAiMessages, ruAiMessages, zhCNAiMessages, zhTWAiMessages]) {
    assert.ok(
      (messages as Record<string, string>)['settings.multiAgent.familyViolation'].includes('{reason}'),
      'familyViolation must interpolate {reason}',
    );
  }
});
