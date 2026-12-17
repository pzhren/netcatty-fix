/**
 * Catty 内置 Agent 的模型列表：单元级验证（不依赖浏览器会话）。
 *
 * 背景：用户 2026-12-09 反馈底栏「Agent 与模型」里内置 Catty 只有一个模型，
 * 而 Claude Code / Codex CLI 等能列出多项。根因是 Catty 走 buildBuiltinPresets，
 * 只读 provider 的 seed（custom provider 无 curated presets），从不读
 * /models 发现结果。本测试覆盖修复后的两条链路：
 *   1) buildProviderSeedModels / seedProviderModelCatalog —— 仍是纯 seed；
 *   2) provider 目录广播（notify/subscribe + version）—— 面板据此重算列表。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('custom provider 的 seed 只有默认模型（这就是修复前的表现）', async () => {
  const { seedProviderModelCatalog } = await import('./cattyProviderModels.ts');
  const seed = seedProviderModelCatalog({
    id: 'p1',
    providerId: 'custom',
    name: 'Web-Claude',
    baseURL: 'http://localhost:3456/v1',
    enabled: true,
    defaultModel: 'workbuddy/auto',
  } as never);
  assert.deepEqual(seed.models.map((model) => model.id), ['workbuddy/auto']);
});

test('目录广播：订阅者收到通知，版本号单调递增', async () => {
  const mod = await import('./cattyProviderModels.ts');
  const seen: string[] = [];
  const unsubscribe = mod.subscribeProviderModelCatalog((providerId: string) => seen.push(providerId));
  const before = mod.getProviderModelCatalogVersion();

  mod.__setProviderModelCatalogForTest(
    { id: 'p-broadcast', providerId: 'custom', enabled: true, defaultModel: 'm0' } as never,
    ['m1', 'm2', 'm3'],
  );

  assert.deepEqual(seen, ['p-broadcast'], 'observer must be notified with the provider id');
  assert.ok(mod.getProviderModelCatalogVersion() > before, 'version must advance');
  const hit = mod.readCachedProviderModelCatalog({
    id: 'p-broadcast',
    providerId: 'custom',
    enabled: true,
    defaultModel: 'm0',
  } as never);
  assert.deepEqual(hit?.map((model) => model.id), ['m1', 'm2', 'm3'], 'cache must serve the discovered list');
  unsubscribe();
  assert.equal(mod.getProviderModelCatalogVersion() >= before + 1, true);
});

test('退订后不再收到通知', async () => {
  const mod = await import('./cattyProviderModels.ts');
  let hits = 0;
  const unsubscribe = mod.subscribeProviderModelCatalog(() => { hits += 1; });
  unsubscribe();
  mod.__setProviderModelCatalogForTest(
    { id: 'p-unsub', providerId: 'custom', enabled: true, defaultModel: 'u0' } as never,
    ['u1'],
  );
  assert.equal(hits, 0);
});
