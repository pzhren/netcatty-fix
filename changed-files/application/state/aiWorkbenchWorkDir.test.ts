import { describe, expect, it, beforeEach } from 'vitest';

/**
 * 远程工作目录关联（2026-12-10 用户要求）的持久化纯逻辑验证。
 * aiWorkbenchStore 依赖全局 localStorage；这里用一个最小 stub 驱动它，
 * 验证 server 连接的 workDir 能被写入、读回，且 local 连接不受影响。
 */
const mem = new Map<string, string>();
const localStorageStub = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => Array.from(mem.keys())[i] ?? null,
  get length() { return mem.size; },
};
(globalThis as unknown as { localStorage: Storage }).localStorage = localStorageStub as unknown as Storage;

async function loadStore() {
  // 动态导入，确保在 localStorage stub 装好后再初始化模块级 state
  return import('./aiWorkbenchStore');
}

describe('aiWorkbenchStore 远程 workDir 持久化', () => {
  beforeEach(() => { mem.clear(); });

  it('server 连接写入 workDir 后可读回', async () => {
    const store = await loadStore();
    store.setAiWorkbenchConnection({
      kind: 'server', hostId: 'h1', sessionId: 's1', workDir: '/home/u/proj',
    });
    const raw = mem.get('netcatty.aiWorkbench.connection');
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!)).toMatchObject({
      kind: 'server', hostId: 'h1', sessionId: 's1', workDir: '/home/u/proj',
    });
    expect(store.getAiWorkbenchState().connection).toMatchObject({ workDir: '/home/u/proj' });
  });

  it('未设置 workDir 的 server 连接不含该字段（默认回到 ~）', async () => {
    const store = await loadStore();
    store.setAiWorkbenchConnection({ kind: 'server', hostId: 'h1', sessionId: 's1' });
    expect(JSON.parse(mem.get('netcatty.aiWorkbench.connection')!).workDir).toBeUndefined();
  });

  it('local 连接使用 path，不受 workDir 影响', async () => {
    const store = await loadStore();
    store.setAiWorkbenchConnection({ kind: 'local', path: 'D:/work', sessionId: 's2' });
    expect(JSON.parse(mem.get('netcatty.aiWorkbench.connection')!)).toMatchObject({
      kind: 'local', path: 'D:/work',
    });
  });

  it('dossier 能记住 workDir 供重连恢复', async () => {
    const store = await loadStore();
    store.rememberAiWorkbenchConnectionDossier('s1', {
      kind: 'server', hostId: 'h1', workDir: '/data/project',
    });
    expect(store.readAiWorkbenchConnectionDossiers()['s1']).toMatchObject({
      kind: 'server', workDir: '/data/project',
    });
  });
});
