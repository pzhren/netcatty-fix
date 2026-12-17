const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CATALOG_BYTES,
  parseTopLevelString,
  parseCodexCatalog,
  parseClaudeSettings,
  readExternalAgentModelCatalog,
} = require('./externalModelCatalog.cjs');

test('parseTopLevelString reads a quoted TOML assignment and ignores comments', () => {
  const text = [
    'model = "workbuddy/auto"',
    '# model_catalog_json = "ignored.json"',
    '  model_catalog_json = "magpie-desktop-models.json"',
  ].join('\n');
  assert.equal(parseTopLevelString(text, 'model_catalog_json'), 'magpie-desktop-models.json');
  assert.equal(parseTopLevelString(text, 'missing_key'), '');
});

test('parseCodexCatalog keeps only visibility:list models, maps slug/display_name', () => {
  const models = parseCodexCatalog({ models: [
    { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', description: 'Fast', visibility: 'list' },
    { slug: 'auto/deepseek-flash', display_name: 'DeepSeek V4.1 Flash', visibility: 'list' },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
    { slug: 'gpt-6-luna', display_name: 'Duplicate', visibility: 'list' },
    { display_name: 'No slug', visibility: 'list' },
  ] });
  assert.deepEqual(models.map((m) => m.id), ['gpt-6-luna', 'auto/deepseek-flash']);
  assert.equal(models[0].name, 'GPT-6-Luna');
  assert.equal(models[0].description, 'Fast');
});

test('parseClaudeSettings maps modelPicker.options to id/name', () => {
  const models = parseClaudeSettings({ modelPicker: { options: [
    { model: 'group/smart-split[1m]', label: 'Smart · routing group', description: 'via magpie' },
    { model: 'auto/kimi-k3[1m]', label: 'Kimi K3 · routing group' },
    { model: 'group/smart-split[1m]', label: 'Duplicate' },
    { label: 'No model' },
  ] } });
  assert.deepEqual(models.map((m) => m.id), ['group/smart-split[1m]', 'auto/kimi-k3[1m]']);
  assert.equal(models[0].name, 'Smart · routing group');
  assert.deepEqual(parseClaudeSettings({}), []);
});

function injectedCatalog({ config, catalog, settings, sizes = {} } = {}) {
  const files = new Map();
  if (config !== undefined) files.set('/home/.codex/config.toml', config);
  if (catalog !== undefined) files.set('/home/.codex/magpie-desktop-models.json', catalog);
  if (settings !== undefined) files.set('/home/.claude/settings.json', settings);
  return {
    homeDir: '/home',
    codexHome: '/home/.codex',
    claudeHome: '/home/.claude',
    readFile: async (file) => {
      const key = file.replace(/\\/g, '/');
      if (!files.has(key)) throw new Error(`ENOENT ${key}`);
      return files.get(key);
    },
    statFile: async (file) => {
      const key = file.replace(/\\/g, '/');
      if (!files.has(key)) throw new Error(`ENOENT ${key}`);
      return { size: sizes[key] ?? String(files.get(key)).length };
    },
  };
}

test('readExternalAgentModelCatalog merges Codex + Claude catalogs', async () => {
  const result = await readExternalAgentModelCatalog(injectedCatalog({
    config: 'model_catalog_json = "magpie-desktop-models.json"\n',
    catalog: JSON.stringify({ models: [
      { slug: 'auto/deepseek-flash', display_name: 'DeepSeek V4.1 Flash', visibility: 'list' },
      { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
    ] }),
    settings: JSON.stringify({ modelPicker: { options: [
      { model: 'group/smart-split[1m]', label: 'Smart · routing group' },
    ] } }),
  }));
  assert.equal(result.ok, true);
  assert.equal(result.count, 2);
  assert.deepEqual(result.catalogs.codex.map((m) => m.id), ['auto/deepseek-flash']);
  assert.deepEqual(result.catalogs.claude.map((m) => m.id), ['group/smart-split[1m]']);
  assert.deepEqual(result.sources.map((s) => s.backend), ['codex', 'claude']);
});

test('path traversal in model_catalog_json is rejected', async () => {
  const result = await readExternalAgentModelCatalog(injectedCatalog({
    config: 'model_catalog_json = "../../etc/passwd"\n',
    catalog: '{}',
    settings: '{}',
  }));
  assert.deepEqual(result.catalogs.codex, []);
  assert.deepEqual(result.catalogs.claude, []);
});

test('oversized catalog and missing files degrade silently to empty lists', async () => {
  const oversized = await readExternalAgentModelCatalog(injectedCatalog({
    config: 'model_catalog_json = "magpie-desktop-models.json"\n',
    catalog: '{}',
    settings: '{}',
    sizes: { '/home/.codex/magpie-desktop-models.json': MAX_CATALOG_BYTES + 1 },
  }));
  assert.deepEqual(oversized.catalogs.codex, []);
  // The skip must be reported, not silently identical to "no catalog".
  assert.equal(oversized.skipped.length, 1);
  assert.equal(oversized.skipped[0].reason, 'too-large');

  const missing = await readExternalAgentModelCatalog(injectedCatalog({}));
  assert.equal(missing.ok, true);
  assert.equal(missing.count, 0);
});

test('a large but realistic gateway catalog is still read', async () => {
  // Regression: a 388-model magpie catalog is ~8.5 MB. The previous 8 MB cap
  // silently dropped it, so Codex showed no gateway models while Claude did.
  const realistic = 9 * 1024 * 1024;
  assert.ok(realistic < MAX_CATALOG_BYTES, 'cap must cover real gateway sizes');
  const catalog = JSON.stringify({
    models: [
      { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list' },
      { slug: 'auto/deepseek-flash', display_name: 'DeepSeek V4.1 Flash', visibility: 'list' },
    ],
  });
  const result = await readExternalAgentModelCatalog(injectedCatalog({
    config: 'model_catalog_json = "magpie-desktop-models.json"\n',
    catalog,
    settings: '{}',
    sizes: { '/home/.codex/magpie-desktop-models.json': realistic },
  }));
  assert.deepEqual(result.catalogs.codex.map((m) => m.id), ['gpt-6-luna', 'auto/deepseek-flash']);
  assert.deepEqual(result.skipped, []);
});
