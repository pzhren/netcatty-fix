/**
 * Workspace file context for AI composers (2026-12-22).
 *
 * 共享「工作区文件 @ mention」的读取与正文内嵌，供工作台欢迎页与 AI 侧栏
 * （编辑器模式下的 Codex CLI 会话输入框）复用。只给相对路径对外部 CLI / 远端
 * 工作文件夹无效，所以把可读文本直接内嵌进消息正文。
 */
import {
  buildWorkspaceContextTextWithContents,
  joinWorkspacePath,
  relativeWorkspacePath,
  type WorkspaceDirEntry,
  type WorkspaceContextFile,
} from '../../components/ai/workspaceFileUtils';
import type { FileMentionLike } from './taskRouter';

export interface WorkspaceFileTarget {
  rootPath: string;
  isRemote: boolean;
  sessionId?: string;
}

/**
 * A file added to the conversation. `target` overrides the panel's own
 * workspace when the file came from somewhere else (2026-12-26: SFTP tree
 * right-click → 添加到对话), so its body can still be embedded.
 */
export interface WorkspaceFileMention {
  token: string;
  path: string;
  target?: WorkspaceFileTarget;
}

export function mentionTarget(
  mention: WorkspaceFileMention,
  fallback: WorkspaceFileTarget | undefined,
): WorkspaceFileTarget | undefined {
  if (mention.target?.rootPath) return mention.target;
  return fallback;
}

export interface WorkspaceFileBridge {
  listAutocompleteLocalDir?: (
    path: string,
    foldersOnly: boolean,
    filterPrefix?: string,
    limit?: number,
  ) => Promise<{ success: boolean; entries: WorkspaceDirEntry[] }>;
  listAutocompleteRemoteDir?: (
    sessionId: string,
    path: string,
    foldersOnly: boolean,
    filterPrefix?: string,
    limit?: number,
  ) => Promise<{ success: boolean; entries: WorkspaceDirEntry[] }>;
  readLocalFile?: (path: string, options?: { maxBytes?: number }) => Promise<ArrayBuffer>;
  openSftpForSession?: (sessionId: string, options?: Record<string, unknown>) => Promise<string>;
  readSftp?: (sftpId: string, path: string, encoding?: string) => Promise<string>;
  closeSftp?: (sftpId: string) => Promise<void>;
}

const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 32_000;
const MAX_READ_BYTES = 64 * 1024;

interface FileContent {
  text: string;
  truncated: boolean;
}

/** List root-level workspace files for the @ menu (lazy, only when the menu opens). */
export async function listWorkspaceFilesForMention(
  bridge: WorkspaceFileBridge | undefined,
  target: WorkspaceFileTarget | undefined,
): Promise<FileMentionLike[]> {
  if (!bridge || !target?.rootPath) return [];
  try {
    const request = target.isRemote
      ? bridge.listAutocompleteRemoteDir?.(target.sessionId ?? '', target.rootPath, false, '', 200)
      : bridge.listAutocompleteLocalDir?.(target.rootPath, false, '', 200);
    const result = await Promise.resolve(request);
    const entries = result?.success ? result.entries ?? [] : [];
    return entries
      .filter((entry) => entry.type !== 'dir' && entry.type !== 'directory')
      .map((entry) => ({ token: entry.name, path: joinWorkspacePath(target.rootPath, entry.name) }));
  } catch {
    return [];
  }
}

/** Read file bodies with byte/char caps; keep files that fail as path-only. */
async function readFileContents(
  bridge: WorkspaceFileBridge | undefined,
  target: WorkspaceFileTarget,
  fullPaths: string[],
): Promise<Map<string, FileContent>> {
  const result = new Map<string, FileContent>();
  if (!bridge || fullPaths.length === 0) return result;
  let sftpId: string | null = null;
  let used = 0;
  try {
    if (target.isRemote && target.sessionId && bridge.openSftpForSession) {
      try { sftpId = await bridge.openSftpForSession(target.sessionId); } catch { sftpId = null; }
    }
    for (const full of fullPaths) {
      const remaining = MAX_TOTAL_CHARS - used;
      if (remaining <= 0) break;
      try {
        let raw = '';
        let hitByteCap = false;
        if (target.isRemote) {
          if (!sftpId || !bridge.readSftp) continue;
          const value = await bridge.readSftp(sftpId, full);
          raw = typeof value === 'string' ? value : '';
        } else if (bridge.readLocalFile) {
          const buffer = await bridge.readLocalFile(full, { maxBytes: MAX_READ_BYTES });
          if (buffer) {
            hitByteCap = buffer.byteLength >= MAX_READ_BYTES;
            raw = new TextDecoder().decode(buffer);
          }
        }
        if (!raw || raw.includes('\u0000')) continue;
        const limit = Math.min(MAX_FILE_CHARS, remaining);
        const text = raw.length > limit ? raw.slice(0, limit) : raw;
        result.set(full, { text, truncated: raw.length > limit || hitByteCap });
        used += text.length;
      } catch {
        /* unreadable file: keep the path-only mention */
      }
    }
  } finally {
    if (sftpId && bridge.closeSftp) {
      try { await bridge.closeSftp(sftpId); } catch { /* best-effort */ }
    }
  }
  return result;
}

/**
 * Resolve @file tokens in a composer draft into a message with file bodies
 * embedded. Returns the original text unchanged when no mention resolves.
 *
 * Each mention may carry its own target (e.g. an SFTP file added outside the
 * panel's workspace); otherwise the panel's workspace is used.
 */
export async function buildWorkspaceFileContextMessage(params: {
  text: string;
  fileMentions: FileMentionLike[] | WorkspaceFileMention[];
  bridge: WorkspaceFileBridge | undefined;
  target: WorkspaceFileTarget | undefined;
  header: string;
}): Promise<string> {
  const { text, fileMentions, bridge, target, header } = params;
  if (!fileMentions.length || !target) return text;

  const mentions = fileMentions as WorkspaceFileMention[];
  // Group by resolved target so each file is read with its own connection.
  const byTarget = new Map<string, WorkspaceFileMention[]>();
  for (const mention of mentions) {
    const resolved = mentionTarget(mention, target);
    if (!resolved?.rootPath) continue;
    const key = `${resolved.isRemote ? 'r' : 'l'}|${resolved.rootPath}|${resolved.sessionId ?? ''}`;
    const bucket = byTarget.get(key) ?? [];
    bucket.push(mention);
    byTarget.set(key, bucket);
  }

  const contents = new Map<string, FileContent>();
  for (const [, bucket] of byTarget) {
    const resolved = mentionTarget(bucket[0], target);
    if (!resolved) continue;
    const paths = [...new Set(bucket.map((f) => f.path).filter(Boolean))];
    const read = await readFileContents(bridge, resolved, paths);
    for (const [full, hit] of read) contents.set(full, hit);
  }

  const entries: WorkspaceContextFile[] = mentions.map((mention) => {
    const hit = contents.get(mention.path);
    const resolved = mentionTarget(mention, target);
    return hit
      ? {
        path: relativeWorkspacePath(resolved?.rootPath ?? target.rootPath, mention.path),
        content: hit.text,
        truncated: hit.truncated,
      }
      : { path: relativeWorkspacePath(resolved?.rootPath ?? target.rootPath, mention.path) };
  });
  return buildWorkspaceContextTextWithContents(text, entries, header);
}
