import { describe, expect, it } from 'vitest';
import {
  buildFolderMenuGroups,
  buildHistoryTree,
  hostDisplayLabel,
  isFolderMenuGroupCollapsed,
  remoteWorkspacePathOf,
  workspaceNameOf,
} from './workbenchHistoryTree';
import type { Host } from '../../domain/models/connection';
import type { TerminalSession } from '../../domain/models/terminal';
import type { AISession } from '../../infrastructure/ai/types';

const host = (over: Partial<Host>): Host => ({
  id: 'h1', label: 'pzhren-h20', hostname: '192.168.208.230', username: 'pzhren',
  tags: [], os: 'linux', ...over,
} as Host);

const terminal = (over: Partial<TerminalSession>): TerminalSession => ({
  id: 't1', hostId: 'h1', hostLabel: 'pzhren-h20', username: 'pzhren',
  hostname: '192.168.208.230', status: 'connected', ...over,
} as TerminalSession);

const chat = (over: Partial<AISession>): AISession => ({
  id: 'c1', title: '修个小 bug', agentId: 'catty',
  scope: { type: 'terminal', targetId: 't1' },
  messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: 1 }] as AISession['messages'],
  createdAt: 1, updatedAt: 10, ...over,
} as AISession);

describe('workspaceNameOf', () => {
  it('取路径末段，兼容 / 与 \\ 及结尾分隔符', () => {
    expect(workspaceNameOf('/home/pzhren/projects/netcatty/')).toBe('netcatty');
    expect(workspaceNameOf('C:\\Users\\me\\proj')).toBe('proj');
    expect(workspaceNameOf('')).toBe('');
  });
});

describe('hostDisplayLabel', () => {
  it('分组取最后一级并前置：分组-服务器名称', () => {
    expect(hostDisplayLabel(host({ group: 'PCL' }), 'x')).toBe('PCL-pzhren-h20');
    expect(hostDisplayLabel(host({ group: 'SYSU/GPU' }), 'x')).toBe('GPU-pzhren-h20');
  });

  it('无分组时只显示服务器名', () => {
    expect(hostDisplayLabel(host({}), 'x')).toBe('pzhren-h20');
  });

  it('主机缺失时回退到给定名称', () => {
    expect(hostDisplayLabel(undefined, '已断开')).toBe('已断开');
  });
});

describe('remoteWorkspacePathOf', () => {
  it('实时 cwd 优先于初始 cwd', () => {
    expect(remoteWorkspacePathOf({ lastCwd: '/a/b', pendingInitialCwd: '/x' })).toBe('/a/b');
    expect(remoteWorkspacePathOf({ lastCwd: '', pendingInitialCwd: '/x' })).toBe('/x');
  });
});

describe('buildHistoryTree', () => {
  const base = {
    hosts: [host({ group: 'PCL' })],
    sessionMeta: {},
    dossiers: {},
    chatAnchor: 't1',
    liveSessionId: 't1',
    localLabel: '本地',
    lostLabel: '已断开的连接',
  };

  it('按 服务器 → 工作区 → 会话 三层组织', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [chat({ id: 'c1' }), chat({ id: 'c2', updatedAt: 20 })],
      sessions: [terminal({ lastCwd: '/home/pzhren/projects/netcatty' })],
    });
    expect(tree).toHaveLength(1);
    expect(tree[0].label).toBe('PCL-pzhren-h20');
    expect(tree[0].sessionCount).toBe(2);
    expect(tree[0].current).toBe(true);
    expect(tree[0].workspaces).toHaveLength(1);
    expect(tree[0].workspaces[0].label).toBe('netcatty');
    expect(tree[0].workspaces[0].items.map((i) => i.session.id)).toEqual(['c2', 'c1']);
  });

  it('同一服务器的不同工作目录拆成两个工作区', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [
        chat({ id: 'c1', scope: { type: 'terminal', targetId: 't1' } }),
        chat({ id: 'c2', scope: { type: 'terminal', targetId: 't2' } }),
      ],
      sessions: [
        terminal({ id: 't1', lastCwd: '/work/alpha' }),
        terminal({ id: 't2', lastCwd: '/work/beta' }),
      ],
      chatAnchor: 't1',
      liveSessionId: 't1',
    });
    expect(tree[0].workspaces.map((w) => w.label).sort()).toEqual(['alpha', 'beta']);
  });

  it('本地会话归入「本地」服务器节点', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [chat({ id: 'c1', scope: { type: 'terminal', targetId: 't9' } })],
      sessions: [terminal({ id: 't9', hostId: 'local', localShellName: 'Zsh', localStartDir: 'D:\\work\\proj' })],
      chatAnchor: '',
      liveSessionId: undefined,
    });
    expect(tree[0].label).toBe('本地');
    expect(tree[0].isLocal).toBe(true);
    expect(tree[0].workspaces[0].label).toBe('proj');
  });

  it('终端已消失但有回连档案时，服务器名回退为「已断开-标签」', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [chat({ id: 'c1', scope: { type: 'terminal', targetId: 'gone' } })],
      sessions: [],
      dossiers: { gone: { kind: 'server', hostId: 'h9', label: 'oldsrv', updatedAt: 1 } },
      chatAnchor: '',
      liveSessionId: undefined,
    });
    // 主机不在 vault 里 → 用档案标签兜底
    expect(tree[0].label).toBe('已断开的连接-oldsrv');
    expect(tree[0].connectable).toBe(false);
  });

  it('搜索只保留标题命中的会话', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [chat({ id: 'c1', title: '部署脚本' }), chat({ id: 'c2', title: '调样式' })],
      sessions: [terminal({ lastCwd: '/w/app' })],
      query: '部署',
    });
    expect(tree[0].sessionCount).toBe(1);
    expect(tree[0].workspaces[0].items[0].session.id).toBe('c1');
  });
});

// 🗂️ 工作文件夹菜单分组（2026-12-10）
describe('buildFolderMenuGroups', () => {
  const list = [
    host({ id: 'a', label: 'PCL-h20', group: 'PCL' }),
    host({ id: 'b', label: 'A17-zutao', group: 'PCL' }),
    host({ id: 'c', label: 'SYSU-10924', group: 'SYSU/GPU' }),
    host({ id: 'd', label: 'SYSU-20835', group: 'SYSU' }),
    host({ id: 'e', label: 'loose-1', group: '  ' }),
  ];

  it('按 group 分组，组名升序，组内按 label 升序', () => {
    const groups = buildFolderMenuGroups(list);
    expect(groups.map((g) => g.group)).toEqual(['PCL', 'SYSU', 'SYSU/GPU', '']);
    expect(groups[0].hosts.map((h) => h.id)).toEqual(['b', 'a']);
  });

  it('有分组的可折叠，空分组（散主机）不可折叠', () => {
    const groups = buildFolderMenuGroups(list);
    expect(groups.filter((g) => g.group).every((g) => g.collapsible)).toBe(true);
    expect(groups.find((g) => g.group === '')?.collapsible).toBe(false);
  });

  it('空输入返回空数组', () => {
    expect(buildFolderMenuGroups([])).toEqual([]);
  });
});

describe('isFolderMenuGroupCollapsed', () => {
  it('未记录即展开', () => {
    expect(isFolderMenuGroupCollapsed({}, 'PCL')).toBe(false);
  });
  it('记录 true 即折叠', () => {
    expect(isFolderMenuGroupCollapsed({ PCL: true }, 'PCL')).toBe(true);
  });
  it('空分组永远不算折叠', () => {
    expect(isFolderMenuGroupCollapsed({ '': true }, '')).toBe(false);
  });
});

describe('会话工作目录归属不随终端实时 cwd 漂移（2026-12-30 用户反馈修复）', () => {
  const base = {
    hosts: [host({ group: 'PCL' })],
    sessionMeta: {},
    dossiers: {},
    chatAnchor: 't1',
    liveSessionId: 't1',
    localLabel: '本地',
    lostLabel: '已断开的连接',
  };

  it('终端 cd 回 /home/pzhren 时，绑定 multi-agent 的会话仍归入 multi-agent', () => {
    const tree = buildHistoryTree({
      ...base,
      aiSessions: [chat({ id: 'c1' })],
      sessions: [terminal({ lastCwd: '/home/pzhren', pendingInitialCwd: '/home/pzhren/code/multi-agent' })],
    });
    expect(tree[0].workspaces[0].label).toBe('multi-agent');
  });

  it('持久化的会话 meta.workDir 优先于终端实时 lastCwd', () => {
    const tree = buildHistoryTree({
      ...base,
      sessionMeta: { c1: { workDir: '/home/pzhren/code/multi-agent' } },
      aiSessions: [chat({ id: 'c1' })],
      sessions: [terminal({ lastCwd: '/home/pzhren' })],
    });
    expect(tree[0].workspaces[0].label).toBe('multi-agent');
  });

  it('当前会话使用连接 workDir（activeWorkDir），不串用同主机其他 dossier 目录也不污染别的会话', () => {
    const tree = buildHistoryTree({
      ...base,
      activeWorkDir: '/srv/multi-agent',
      aiSessions: [
        chat({ id: 'c1', scope: { type: 'terminal', targetId: 't1' } }),
        chat({ id: 'c2', scope: { type: 'terminal', targetId: 't2' } }),
      ],
      sessions: [
        terminal({ id: 't1', lastCwd: '/home/pzhren' }),
        terminal({ id: 't2', lastCwd: '/work/other-proj' }),
      ],
      dossiers: {
        t99: { kind: 'server', hostId: 'h1', workDir: '/home/pzhren', updatedAt: 99 },
      },
      chatAnchor: 't1',
      liveSessionId: 't1',
    });
    const ws = tree[0].workspaces;
    expect(ws.map((w) => w.label).sort()).toEqual(['multi-agent', 'other-proj']);
    const multi = ws.find((w) => w.label === 'multi-agent');
    expect(multi?.items.map((i) => i.session.id)).toEqual(['c1']);
  });
});

describe('跨重连老会话按当前展示会话与手动指定目录归组（第二轮修复）', () => {
  const base = {
    hosts: [host({ group: 'PCL' })],
    sessionMeta: {},
    dossiers: {},
    chatAnchor: 't-anchor-other',
    liveSessionId: 't-live-new',
    localLabel: '本地',
    lostLabel: '已断开的连接',
  };

  it('会话 scope.targetId 与连接 chatScopeId 不一致，但它是当前展示的会话时，应用 activeWorkDir', () => {
    const tree = buildHistoryTree({
      ...base,
      activeAiSessionId: 'c1',
      activeWorkDir: '/home/pzhren/renpengzhen/code/multi-agent',
      aiSessions: [chat({ id: 'c1', scope: { type: 'terminal', targetId: 't-old-anchor' } })],
      sessions: [terminal({ id: 't-old-anchor', lastCwd: '/home/pzhren' })],
    });
    expect(tree[0].workspaces[0].label).toBe('multi-agent');
  });

  it('手动指定的 meta.workDir 优先于 activeWorkDir（不被自动逻辑覆盖）', () => {
    const tree = buildHistoryTree({
      ...base,
      activeAiSessionId: 'c1',
      activeWorkDir: '/srv/auto-dir',
      sessionMeta: { c1: { workDir: '/srv/manual-dir', manualWorkDir: true } },
      aiSessions: [chat({ id: 'c1', scope: { type: 'terminal', targetId: 't-old-anchor' } })],
      sessions: [terminal({ id: 't-old-anchor', lastCwd: '/home/pzhren' })],
    });
    expect(tree[0].workspaces[0].label).toBe('manual-dir');
  });
});
