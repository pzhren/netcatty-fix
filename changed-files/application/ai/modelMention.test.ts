import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getModelMentionLabel,
  resolveFavoriteModels,
  servableFavoriteModels,
  parseSupervisorModelSegments,
  favoriteModelToTaskModel,
  resolveModelDisplayName,
  toModelMentionToken,
  favoriteModelSublabel,
  stripRoutingGroupSuffix,
} from './modelMention';
import { splitMentionSegments } from './taskRouter';

const POOL = [
  { modelId: 'gpt-5', label: 'GPT-5', vendor: 'OpenAI', backend: { kind: 'provider' as const, providerId: 'p-openai' } },
  { modelId: 'deepseek-chat', label: 'DeepSeek Chat', vendor: 'DeepSeek', backend: { kind: 'provider' as const, providerId: 'p-ds' } },
  { modelId: 'claude-sonnet-4', label: 'Claude', vendor: 'Codex CLI', backend: { kind: 'agent' as const, agentId: 'discovered_codex' } },
];

test('getModelMentionLabel produces short word-free @tokens', () => {
  assert.equal(getModelMentionLabel('gpt-5'), 'GPT');
  assert.equal(getModelMentionLabel('deepseek-chat'), 'DeepSeek');
  assert.equal(getModelMentionLabel('claude-sonnet-4'), 'Claude');
  assert.equal(getModelMentionLabel('custom/agnes-3.0-flash'), 'agnes');
});

test('resolveFavoriteModels maps pinned prefs to pool backends and unique tokens', () => {
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-openai', modelId: 'gpt-5' },
      { providerId: 'p-ds', modelId: 'deepseek-chat' },
      { modelId: 'claude-sonnet-4' },
      { providerId: 'p-openai', modelId: 'gpt-5' }, // dedup
    ],
    modelPool: POOL,
  });
  assert.deepEqual(favs.map((f) => f.token), ['GPT', 'DeepSeek', 'Claude']);
  assert.equal(favs[0].providerId, 'p-openai');
  assert.equal(favs[1].providerId, 'p-ds');
  assert.equal(favs[2].agentId, 'discovered_codex');
});

test('resolveFavoriteModels disambiguates colliding short tokens', () => {
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-a', modelId: 'gpt-5' },
      { providerId: 'p-b', modelId: 'gpt-4o' },
    ],
    modelPool: [
      { modelId: 'gpt-5', label: 'GPT-5', vendor: 'A', backend: { kind: 'provider' as const, providerId: 'p-a' } },
      { modelId: 'gpt-4o', label: 'GPT-4o', vendor: 'B', backend: { kind: 'provider' as const, providerId: 'p-b' } },
    ],
  });
  assert.equal(new Set(favs.map((f) => f.token)).size, 2, 'tokens must stay unique');
});

test('servableFavoriteModels keeps only models the current agent can serve', () => {
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-openai', modelId: 'gpt-5' },
      { modelId: 'claude-sonnet-4' },
    ],
    modelPool: POOL,
  });
  assert.deepEqual(servableFavoriteModels(favs, 'catty').map((f) => f.modelId), ['gpt-5']);
  assert.deepEqual(servableFavoriteModels(favs, 'discovered_codex').map((f) => f.modelId), ['claude-sonnet-4']);
  assert.deepEqual(servableFavoriteModels(favs, '').map((f) => f.modelId), ['gpt-5']);
});

test('parseSupervisorModelSegments splits @GPT ... @DeepSeek into ordered stages', () => {
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }, { providerId: 'p-ds', modelId: 'deepseek-chat' }],
    modelPool: POOL,
  });
  const stages = parseSupervisorModelSegments(
    '@GPT帮我检查下代码bug，交给@DeepSeek具体执行修改',
    favs,
  );
  assert.equal(stages.length, 2);
  assert.equal(stages[0].goal, '帮我检查下代码bug');
  assert.deepEqual(stages[0].taskModel, { providerId: 'p-openai', modelId: 'gpt-5' });
  assert.equal(stages[1].goal, '具体执行修改');
  assert.deepEqual(stages[1].taskModel, { providerId: 'p-ds', modelId: 'deepseek-chat' });
});

test('text before the first @model runs on the configured default model', () => {
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }],
    modelPool: POOL,
  });
  const stages = parseSupervisorModelSegments('先看一下仓库，@GPT再检查bug', favs);
  assert.equal(stages.length, 2);
  assert.equal(stages[0].goal, '先看一下仓库');
  assert.equal(stages[0].taskModel, null);
  assert.equal(stages[1].goal, '再检查bug');
  assert.deepEqual(stages[1].taskModel, { providerId: 'p-openai', modelId: 'gpt-5' });
});

test('no @model restores the configured default model (single stage, null override)', () => {
  const favs = resolveFavoriteModels({ pinned: [{ modelId: 'gpt-5' }], modelPool: POOL });
  const stages = parseSupervisorModelSegments('帮我检查下代码bug', favs);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].goal, '帮我检查下代码bug');
  assert.equal(stages[0].taskModel, null);
});

test('a stage that is only a hand-off connector is dropped, not sent as an empty goal', () => {
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }, { providerId: 'p-ds', modelId: 'deepseek-chat' }],
    modelPool: POOL,
  });
  const stages = parseSupervisorModelSegments('@GPT检查bug然后@DeepSeek', favs);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].goal, '检查bug');
  assert.deepEqual(stages[0].taskModel, { providerId: 'p-openai', modelId: 'gpt-5' });
});

test('an email-like token is not treated as a model mention', () => {
  const favs = resolveFavoriteModels({ pinned: [{ modelId: 'gpt-5' }], modelPool: POOL });
  const stages = parseSupervisorModelSegments('联系 user@GPT.com 确认', favs);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].taskModel, null);
});

test('favoriteModelToTaskModel follows the entry backend, not the run agent', () => {
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }, { modelId: 'claude-sonnet-4' }],
    modelPool: POOL,
  });
  // External CLI authenticates itself → bare model id only.
  assert.deepEqual(favoriteModelToTaskModel(favs[1]), { modelId: 'claude-sonnet-4' });
  // Provider model needs its providerId or the request cannot be routed.
  assert.deepEqual(favoriteModelToTaskModel(favs[0]), { providerId: 'p-openai', modelId: 'gpt-5' });
});

test('a token is recognised by the splitter exactly when it is highlighted', () => {
  const favs = resolveFavoriteModels({ pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }], modelPool: POOL });
  const models = favs.map((f) => ({ token: f.token }));
  for (const text of ['@GPT帮我检查', '交给@GPT', '@GPT 检查', '联系 user@GPT.com', '先看仓库，@GPT再查bug']) {
    const highlightedTokens = splitMentionSegments(text, [], [], { models })
      .filter((seg) => seg.mention && seg.kind === 'model')
      .map((seg) => seg.text);
    const stages = parseSupervisorModelSegments(text, favs);
    // Not highlighted → must never produce a model override (e.g. an email).
    if (!highlightedTokens.length) {
      assert.ok(stages.every((stage) => stage.taskModel === null), `unexpected override for ${text}`);
    }
    // Highlighted → the token must never survive into a dispatched goal,
    // otherwise the model the user sees is not the model that runs.
    for (const token of highlightedTokens) {
      for (const stage of stages) {
        assert.ok(!stage.goal.includes(token), `leftover ${token} in goal for ${text}: ${stage.goal}`);
      }
    }
  }
});

test('an instruction with only a hand-off word and a model yields no stage', () => {
  const favs = resolveFavoriteModels({ pinned: [{ providerId: 'p-openai', modelId: 'gpt-5' }], modelPool: POOL });
  // No task to run — the caller must ask for a goal instead of dispatching
  // a meaningless "交给" instruction.
  assert.deepEqual(parseSupervisorModelSegments('交给@GPT', favs), []);
});

// --- 2026-12-24: the @收藏模型 list must name models like the model picker ---

test('a favorited model is named exactly like the model picker row', () => {
  // Real case: the gateway provider reports `group/openaiclaude` as
  // "国外-免费" and `group/free` as "free-最强-国内". The mention list used to
  // guess "@Claude" / "@free" from the model id, which the user never saw in
  // the picker.
  const catalogNames = new Map([
    ['p-magpie::group/openaiclaude', '国外-免费'],
    ['p-magpie::group/free', 'free-最强-国内'],
  ]);
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-magpie', modelId: 'group/openaiclaude' },
      { providerId: 'p-magpie', modelId: 'group/free' },
    ],
    modelPool: [
      { modelId: 'group/openaiclaude', label: 'group/openaiclaude', vendor: 'Magpie', backend: { kind: 'provider' as const, providerId: 'p-magpie' } },
      { modelId: 'group/free', label: 'group/free', vendor: 'Magpie', backend: { kind: 'provider' as const, providerId: 'p-magpie' } },
    ],
    catalogNames,
    providerNames: new Map([['p-magpie', 'Magpie']]),
  });
  assert.deepEqual(favs.map((f) => f.label), ['国外-免费', 'free-最强-国内']);
  assert.deepEqual(favs.map((f) => f.token), ['国外-免费', 'free-最强-国内']);
  assert.deepEqual(favs.map((f) => f.vendor), ['Magpie', 'Magpie']);
});

test('a Chinese catalog name still splits into a stage', () => {
  const catalogNames = new Map([['p-magpie::group/openaiclaude', '国外-免费']]);
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-magpie', modelId: 'group/openaiclaude' }],
    catalogNames,
  });
  const stages = parseSupervisorModelSegments('@国外-免费帮我检查下代码bug', favs);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].goal, '帮我检查下代码bug');
  assert.deepEqual(stages[0].taskModel, { providerId: 'p-magpie', modelId: 'group/openaiclaude' });
});

test('the Chinese display name is highlighted exactly when it is split', () => {
  const catalogNames = new Map([['p-magpie::group/openaiclaude', '国外-免费']]);
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-magpie', modelId: 'group/openaiclaude' }],
    catalogNames,
  });
  const models = favs.map((f) => ({ token: f.token }));
  const text = '@国外-免费帮我检查';
  const highlighted = splitMentionSegments(text, [], [], { models })
    .filter((seg) => seg.mention && seg.kind === 'model')
    .map((seg) => seg.text);
  assert.deepEqual(highlighted, ['@国外-免费']);
  const stages = parseSupervisorModelSegments(text, favs);
  assert.ok(stages.every((stage) => !stage.goal.includes('@国外-免费')));
});

test('a display name with whitespace becomes a typeable @token', () => {
  // Only whitespace and "@" are dropped — they would split or terminate a
  // mention token. Everything else (dots, dashes, CJK) is kept, so the token
  // stays as close to the picker's name as possible.
  assert.equal(toModelMentionToken('free-最强-国内'), 'free-最强-国内');
  assert.equal(toModelMentionToken('GPT 5.1 (preview)'), 'GPT5.1(preview)');
  assert.equal(toModelMentionToken('  '), '');
});

test('without a catalog name a provider model falls back to its raw id', () => {
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-openai', modelId: 'gpt-5' },
      { modelId: 'claude-sonnet-4' },
    ],
    modelPool: POOL,
  });
  // A provider model's pool label is the raw model id, so without a catalog
  // name the id is the display name — and the token falls back to the short
  // guess ("@GPT"), which is what the feature did before.
  assert.equal(favs[0].label, 'gpt-5');
  assert.equal(favs[0].token, 'GPT');
  // An external CLI preset's pool label IS its display name.
  assert.equal(favs[1].label, 'Claude');
  assert.equal(favs[1].token, 'Claude');
  // No pool entry at all → the raw model id is the display name.
  const bare = resolveFavoriteModels({ pinned: [{ providerId: 'p-x', modelId: 'mystery-1' }] });
  assert.equal(bare[0].label, 'mystery-1');
});

test('resolveModelDisplayName prefers the catalog over the pool label', () => {
  const catalogNames = new Map([['p-magpie::group/free', 'free-最强-国内']]);
  assert.equal(
    resolveModelDisplayName({ modelId: 'group/free', providerId: 'p-magpie', catalogNames, fallbackLabel: 'group/free' }),
    'free-最强-国内',
  );
  assert.equal(
    resolveModelDisplayName({ modelId: 'group/free', providerId: 'p-magpie', fallbackLabel: 'group/free' }),
    'group/free',
  );
});

test('the favorite menu row names the model and keeps the vendor', () => {
  const favs = resolveFavoriteModels({
    pinned: [{ providerId: 'p-magpie', modelId: 'group/free' }],
    catalogNames: new Map([['p-magpie::group/free', 'free-最强-国内']]),
    providerNames: new Map([['p-magpie', 'Magpie']]),
  });
  assert.equal(favoriteModelSublabel(favs[0]), 'free-最强-国内 · Magpie');
});

test('gateway routing-group suffixes are stripped from the menu name and @token', () => {
  assert.equal(stripRoutingGroupSuffix('国外-免费 · routing group'), '国外-免费');
  assert.equal(stripRoutingGroupSuffix('free-最强-国内·routinggroup'), 'free-最强-国内');
  const favs = resolveFavoriteModels({
    pinned: [
      { providerId: 'p-magpie', modelId: 'group/openaiclaude' },
      { providerId: 'p-magpie', modelId: 'group/free' },
    ],
    catalogNames: new Map([
      ['p-magpie::group/openaiclaude', '国外-免费 · routing group'],
      ['p-magpie::group/free', 'free-最强-国内 · routing group'],
    ]),
    providerNames: new Map([['p-magpie', 'routing group · discovered_claude']]),
  });
  assert.equal(favs[0].label, '国外-免费');
  assert.equal(favs[0].token, '国外-免费');
  assert.equal(favs[1].label, 'free-最强-国内');
  assert.equal(favs[1].token, 'free-最强-国内');
  const stages = parseSupervisorModelSegments('@国外-免费 你是谁？', favs);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].goal, '你是谁？');
  assert.deepEqual(stages[0].taskModel, { providerId: 'p-magpie', modelId: 'group/openaiclaude' });
});
