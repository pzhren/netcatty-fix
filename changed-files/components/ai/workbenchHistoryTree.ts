import type { Host } from '../../domain/models/connection';
import type { TerminalSession } from '../../domain/models/terminal';
import type { AISession } from '../../infrastructure/ai/types';
import type { AiWorkbenchConnectionDossier, AiWorkbenchSessionMeta } from '../../application/state/aiWorkbenchStore';

/**
 * 三级会话树（服务器 → 工作区 → 会话）。
 *
 * 2026-12-09 用户要求：
 *  - 第一级 服务器（本地文件夹也算一等「本地」节点）；
 *  - 第二级 工作区 = 该项目工作目录的文件夹名；
 *  - 第三级 会话；
 *  - 每级可折叠，折叠状态持久化；
 *  - 服务器标签显示「分组-服务器名称」，而不是 username@host。
 *
 * 该模块为纯逻辑（不依赖 React / DOM），便于单测。
 */

export interface HistoryTreeSessionItem {
  session: AISession;
  meta: AiWorkbenchSessionMeta;
}

export interface HistoryWorkspaceNode {
  key: string;
  /** 工作目录文件夹名（工作区名）。 */
  label: string;
  /** 完整工作目录路径，作为 tooltip。 */
  path: string;
  items: HistoryTreeSessionItem[];
  /** 该工作区下有会话正在工作台打开。 */
  current: boolean;
  /** 绑定的终端仍然存活（可点击直接切过去）。 */
  connectable: boolean;
  latest: number;
}

export interface HistoryServerNode {
  key: string;
  /** 「分组-服务器名称」或「本地」。 */
  label: string;
  /** 分组的完整路径（多级分组用 / 分隔），用于二级提示。 */
  groupPath: string;
  isLocal: boolean;
  /** 服务器本身是否可达（主机还在 vault 里 / 本地总是可用）。 */
  reachable: boolean;
  current: boolean;
  connectable: boolean;
  workspaces: HistoryWorkspaceNode[];
  sessionCount: number;
  latest: number;
}

/** 折叠状态：server=<serverKey>、ws=<serverKey>::<workspaceKey>。 */
export type HistoryCollapseState = Record<string, boolean>;

export const HISTORY_TREE_COLLAPSE_KEY = 'netcatty.aiWorkbench.historyTreeCollapsed';

/** 取路径最后一段作为工作区名（兼容 / 与 \，忽略结尾分隔符）。 */
export function workspaceNameOf(rawPath: string | null | undefined): string {
  const trimmed = (rawPath ?? '').trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const name = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return name || trimmed;
}

/** 远程会话的工作目录：实时 cwd 优先，其次初始 cwd，最后 home 标记。 */
export function remoteWorkspacePathOf(session: Pick<TerminalSession, 'lastCwd' | 'pendingInitialCwd'>): string {
  return (session.lastCwd || session.pendingInitialCwd || '').trim();
}

/**
 * 服务器显示名：「分组-服务器名称」。
 * 分组是多级路径（`PCL/GPU`）时取最后一级；与现有侧栏「分组 / 主机」口径一致。
 */
export function hostDisplayLabel(host: Pick<Host, 'label' | 'hostname' | 'group'> | undefined, fallback: string): string {
  if (!host) return fallback;
  const label = (host.label || host.hostname || fallback).trim();
  const groupLeaf = workspaceNameOf(host.group ?? '');
  return groupLeaf ? `${groupLeaf}-${label}` : label;
}

function resolveTerminal(
  targetId: string,
  sessions: TerminalSession[],
  liveSessionId: string | undefined,
): TerminalSession | undefined {
  const direct = sessions.find((candidate) => candidate.id === targetId);
  if (direct) return direct;
  if (liveSessionId && targetId === liveSessionId) {
    return sessions.find((candidate) => candidate.id === liveSessionId);
  }
  return undefined;
}

export interface BuildHistoryTreeInput {
  aiSessions: AISession[];
  sessions: TerminalSession[];
  hosts: Host[];
  sessionMeta: Record<string, AiWorkbenchSessionMeta>;
  dossiers: Record<string, AiWorkbenchConnectionDossier>;
  /** 当前工作台连接锚点（chatScopeId ?? sessionId）。 */
  chatAnchor: string;
  /** 当前存活终端的 sessionId（回连后与 chatAnchor 不同）。 */
  liveSessionId: string | undefined;
  /** 本地节点的展示名（i18n）。 */
  localLabel: string;
  /** 丢失连接的服务器占位名（i18n）。 */
  lostLabel: string;
  /** 当前工作台连接的 workDir（用于当前工作台展示的 AI 会话，不影响其他会话）。 */
  activeWorkDir?: string;
  /** 当前工作台实际展示的 AI 会话 id（跨终端重连后仍准确，优先于 scope.targetId 判断）。 */
  activeAiSessionId?: string;
  query?: string;
}

export function buildHistoryTree(input: BuildHistoryTreeInput): HistoryServerNode[] {
  const {
    aiSessions,
    sessions,
    hosts,
    sessionMeta,
    dossiers,
    chatAnchor,
    liveSessionId,
    localLabel,
    lostLabel,
    activeWorkDir,
    activeAiSessionId,
    query,
  } = input;
  const q = (query ?? '').trim().toLowerCase();
  const servers = new Map<string, HistoryServerNode>();

  const ensureServer = (
    key: string,
    init: Omit<HistoryServerNode, 'workspaces' | 'sessionCount' | 'latest' | 'current' | 'connectable'>,
  ): HistoryServerNode => {
    const existing = servers.get(key);
    if (existing) return existing;
    const node: HistoryServerNode = {
      ...init,
      current: false,
      connectable: false,
      workspaces: [],
      sessionCount: 0,
      latest: 0,
    };
    servers.set(key, node);
    return node;
  };

  for (const session of aiSessions) {
    if (session.kind === 'branch') continue;
    if (session.scope?.type !== 'terminal' || !session.scope.targetId) continue;
    if (session.messages.length === 0) continue;
    const title = session.title ?? '';
    if (q && !title.toLowerCase().includes(q)) continue;

    const targetId = session.scope.targetId;
    const terminal = resolveTerminal(targetId, sessions, liveSessionId);
    const isCurrent = Boolean(chatAnchor) && targetId === chatAnchor;
    const dossier = dossiers[targetId];
    const hostId = terminal?.hostId ?? dossier?.hostId;
    const isLocal = terminal
      ? (terminal.hostId === 'local' || Boolean(terminal.localShellName) || hosts.find((h) => h.id === terminal.hostId)?.protocol === 'local')
      : dossier?.kind === 'local';
    const host = !isLocal && hostId ? hosts.find((candidate) => candidate.id === hostId) : undefined;

    // ---- 服务器节点 ----
    const serverKey = isLocal ? '__local__' : (hostId ? `host:${hostId}` : `lost:${targetId}`);
    const serverLabel = isLocal
      ? localLabel
      : host
        ? hostDisplayLabel(host, lostLabel)
        : (dossier?.label ? `${lostLabel}-${dossier.label}` : `${lostLabel}-${targetId.slice(-6)}`);
    const server = ensureServer(serverKey, {
      key: serverKey,
      label: serverLabel,
      groupPath: host?.group ?? '',
      isLocal,
      reachable: isLocal ? true : Boolean(host),
    });
    if (terminal) server.connectable = true;
    if (isCurrent) server.current = true;

    // ---- 工作区节点 ----
    // 2026-12-30 用户反馈：会话最初在工作目录 multi-agent 构建，后来终端 cd 回
    // /home/pzhren，历史分组因为先取 lastCwd 变成了「pzhren」。归属应按会话
    // 绑定的工作目录算，不随终端实时 cwd 漂移；也不再按 hostId 乱抓同机其他
    // dossier 的 workDir（会把 A 项目目录安到 B 项目的会话头上）。
    // 远程优先级：当前活跃连接 workDir（仅当前会话）> 会话持久 meta.workDir >
    // 精确匹配的 dossier.workDir（含重连后 liveSessionId 对应的 dossier）>
    // 终端初始 pendingInitialCwd > dossier.path > 实时 lastCwd 兜底。
    const liveDossier = isCurrent && liveSessionId ? dossiers[liveSessionId] : undefined;
    const exactDossierWorkDir = (dossier?.workDir || liveDossier?.workDir || '').trim();
    const isActiveChat = activeAiSessionId ? session.id === activeAiSessionId : isCurrent;
    const curActiveWorkDir = isActiveChat ? (activeWorkDir ?? '').trim() : '';
    const metaWorkDir = (sessionMeta[session.id]?.workDir ?? '').trim();
    const remotePath = metaWorkDir
      || curActiveWorkDir
      || exactDossierWorkDir
      || (terminal?.pendingInitialCwd || '').trim()
      || (dossier?.path || liveDossier?.path || '').trim()
      || remoteWorkspacePathOf(terminal ?? { lastCwd: '', pendingInitialCwd: '' });
    const rawPath = isLocal
      ? (metaWorkDir || connectionPathOf(terminal, dossier) || '')
      : remotePath;
    // 服务器节点名 = 「分组-服务器名」；把它从工作区名兜底里剔除，
    // 否则没有路径时工作区会显示成和服务器一样的名字，看不出是「工作区」。
    const hostLabels = new Set(
      [serverLabel, host?.label, host?.hostname, terminal?.hostname]
        .map((value) => (value ?? '').trim())
        .filter(Boolean) as string[],
    );
    const pathName = workspaceNameOf(rawPath);
    const wsName = (pathName && !hostLabels.has(pathName) ? pathName : '')
      || (isLocal ? localLabel : (hostId ? `#${hostId.slice(-6)}` : serverLabel));
    const workspaceKey = `${serverKey}::${isLocal ? rawPath || '__root__' : (wsName || '__root__')}`;
    let workspace = server.workspaces.find((candidate) => candidate.key === workspaceKey);
    if (!workspace) {
      workspace = {
        key: workspaceKey,
        label: wsName,
        path: rawPath,
        items: [],
        current: false,
        connectable: false,
        latest: 0,
      };
      server.workspaces.push(workspace);
    }
    workspace.items.push({ session, meta: sessionMeta[session.id] ?? {} });
    workspace.latest = Math.max(workspace.latest, session.updatedAt);
    if (isCurrent) workspace.current = true;
    if (terminal) workspace.connectable = true;
    server.sessionCount += 1;
    server.latest = Math.max(server.latest, session.updatedAt);
  }

  const rank = (meta: AiWorkbenchSessionMeta) => (meta.pinned ? 2 : meta.favorite ? 1 : 0);

  return [...servers.values()]
    .map((server) => ({
      ...server,
      workspaces: server.workspaces
        .map((workspace) => ({
          ...workspace,
          items: workspace.items.sort((left, right) => {
            const diff = rank(right.meta) - rank(left.meta);
            return diff !== 0 ? diff : right.session.updatedAt - left.session.updatedAt;
          }),
        }))
        .sort((left, right) => {
          if (left.current !== right.current) return left.current ? -1 : 1;
          return right.latest - left.latest;
        }),
    }))
    .sort((left, right) => {
      if (left.current !== right.current) return left.current ? -1 : 1;
      return right.latest - left.latest;
    });
}

function connectionPathOf(
  terminal: TerminalSession | undefined,
  dossier: AiWorkbenchConnectionDossier | undefined,
): string {
  const start = (terminal?.localStartDir ?? '').trim();
  if (start) return start;
  const live = (terminal?.lastCwd ?? '').trim();
  if (live) return live;
  return (dossier?.path ?? '').trim();
}

// ---------------------------------------------------------------------------
// 🗂️ 工作文件夹菜单「连接服务器」的分组（2026-12-10 用户要求）
//
// 同一层级的两个入口（连接服务器 / 连接本地文件夹）之下，主机按 host.group
// 分组展示，且每个分组可折叠、折叠状态持久化。逻辑抽在这里便于单测。
// ---------------------------------------------------------------------------

export interface FolderMenuGroup {
  /** 分组名（host.group 的 trim 结果；无分组为空串）。 */
  group: string;
  hosts: Host[];
  /** 空串分组（散主机）不折叠。 */
  collapsible: boolean;
}

/**
 * 按 host.group 分组，组名升序，组内按 label || hostname 升序。
 * 空分组排在最后（散主机平铺展示，不折叠）。
 */
export function buildFolderMenuGroups(hosts: Host[]): FolderMenuGroup[] {
  const buckets = new Map<string, Host[]>();
  for (const host of hosts) {
    const group = (host.group ?? '').trim();
    const list = buckets.get(group) ?? [];
    list.push(host);
    buckets.set(group, list);
  }
  return [...buckets.entries()]
    .sort((left, right) => {
      // 空分组永远排最后
      if (!left[0] !== !right[0]) return left[0] ? -1 : 1;
      return left[0].localeCompare(right[0]);
    })
    .map(([group, list]) => ({
      group,
      collapsible: Boolean(group),
      hosts: [...list].sort((a, b) =>
        (a.label || a.hostname).localeCompare(b.label || b.hostname),
      ),
    }));
}

/** 某分组当前是否折叠（折叠状态表里没有记录 = 展开）。 */
export function isFolderMenuGroupCollapsed(
  collapsed: Record<string, boolean>,
  group: string,
): boolean {
  return Boolean(group) && Boolean(collapsed[group]);
}
