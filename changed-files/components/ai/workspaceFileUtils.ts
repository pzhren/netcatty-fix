/**
 * workspaceFilePicker — pure helpers for the AI workbench "＋" file picker.
 *
 * The picker lists files inside the currently connected working folder (local
 * or remote) and lets the user attach them as context for the next task. All
 * path arithmetic lives here so it can be unit-tested without Electron.
 */

export interface WorkspaceDirEntry {
  name: string;
  type: string;
}

export interface WorkspaceFolderBridge {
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
}

/** Symlinks are treated as directories (matches the folder tree behaviour). */
export function isWorkspaceDirectory(entry: WorkspaceDirEntry): boolean {
  return entry.type !== 'file';
}

/** Join a directory and a child name using the directory's own separator. */
export function joinWorkspacePath(base: string, name: string): string {
  if (!base) return name;
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const trimmed = base.replace(/[\\/]+$/, '');
  return `${trimmed}${separator}${name}`;
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Parent directory, confined to the workspace root. Returns null when the
 * current directory is the root (or would escape above it).
 */
export function parentWorkspacePath(current: string, root: string): string | null {
  if (!current || !root) return null;
  const normalizedRoot = normalizePath(root);
  const normalizedCurrent = normalizePath(current);
  if (normalizedCurrent === normalizedRoot) return null;

  const trimmed = current.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  let parent: string;
  if (idx <= 0) {
    // "/home" -> "/" ; a bare drive root has nowhere to go.
    if (!trimmed.startsWith('/') || trimmed.length <= 1) return null;
    parent = '/';
  } else {
    parent = trimmed.slice(0, idx) || '/';
  }
  const normalizedParent = normalizePath(parent);
  if (normalizedParent !== normalizedRoot && !normalizedParent.startsWith(`${normalizedRoot}/`)) {
    return null;
  }
  return normalizedParent === normalizedRoot ? root : parent;
}

/** Display/context path relative to the workspace root (falls back to full). */
export function relativeWorkspacePath(root: string, fullPath: string): string {
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedFull = fullPath.replace(/\\/g, '/');
  if (normalizedFull.toLowerCase() === normalizedRoot.toLowerCase()) return '';
  if (normalizedFull.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
    return normalizedFull.slice(normalizedRoot.length + 1);
  }
  return normalizedFull;
}

/** Directories first, then case-insensitive alphabetical order. */
export function sortWorkspaceEntries(entries: WorkspaceDirEntry[]): WorkspaceDirEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = isWorkspaceDirectory(a);
    const bDir = isWorkspaceDirectory(b);
    if (aDir !== bDir) return aDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

/**
 * Filter the current listing. Directories always stay visible so the user can
 * still navigate into subfolders while searching for a file name.
 */
export function filterWorkspaceEntries(entries: WorkspaceDirEntry[], query: string): WorkspaceDirEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter((entry) => isWorkspaceDirectory(entry) || entry.name.toLowerCase().includes(needle));
}

/** Toggle a full file path in the selection (pure, preserves order). */
export function toggleWorkspaceFile(selected: string[], filePath: string): string[] {
  if (selected.includes(filePath)) return selected.filter((item) => item !== filePath);
  return [...selected, filePath];
}

/** Add every visible file of the current directory, without duplicates. */
export function selectAllWorkspaceFiles(selected: string[], entries: WorkspaceDirEntry[], directory: string): string[] {
  const next = [...selected];
  for (const entry of entries) {
    if (isWorkspaceDirectory(entry)) continue;
    const full = joinWorkspacePath(directory, entry.name);
    if (!next.includes(full)) next.push(full);
  }
  return next;
}

/**
 * Append attached workspace files to the task text. The AI runs inside the
 * working folder, so relative paths are enough context.
 */
export function buildWorkspaceContextText(text: string, filePaths: string[], header = 'Context files'): string {
  const clean = text.trim();
  if (!filePaths.length || !clean) return clean;
  const unique = [...new Set(filePaths.map((item) => item.trim()).filter(Boolean))];
  if (!unique.length) return clean;
  return `${clean}\n\n📎 ${header}\n${unique.map((item) => `- ${item}`).join('\n')}`;
}

export interface WorkspaceContextFile {
  /** Workspace-relative label shown to the model. */
  path: string;
  /** File text embedded in the prompt; omitted/empty keeps a path-only line. */
  content?: string;
  /** True when the content was cut to fit the context budget. */
  truncated?: boolean;
}

/**
 * Build the context block for @file and "＋" picker attachments.
 *
 * 2026-12-22（用户）：@上下文 在协作/监督/外部 CLI 模式下不生效。根因是只给出
 * 相对路径列表：外部 CLI 的工作目录不一定是工作文件夹，远端服务器上的文件本地
 * CLI 也根本读不到。因此把文件内容（有上限）直接内嵌进消息文本，所有模式与
 * 所有执行代理拿到的 prompt 都自带上下文，不再依赖执行方的 cwd / 权限。
 */
export function buildWorkspaceContextTextWithContents(
  text: string,
  files: WorkspaceContextFile[],
  header = 'Context files',
): string {
  const clean = text.trim();
  if (!clean) return '';
  const entries = (files ?? [])
    .map((file) => ({
      path: (file?.path ?? '').trim(),
      content: (file?.content ?? '').trim(),
      truncated: Boolean(file?.truncated),
    }))
    .filter((file) => file.path);
  if (!entries.length) return clean;
  const seen = new Set<string>();
  const unique = entries.filter((file) => {
    if (seen.has(file.path)) return false;
    seen.add(file.path);
    return true;
  });
  const lines = [clean, '', `📎 ${header}`];
  for (const file of unique) {
    lines.push(`- ${file.path}`);
    if (!file.content) continue;
    lines.push(`<<<FILE ${file.path}${file.truncated ? ' (truncated)' : ''}>>>`);
    lines.push(file.content);
    lines.push(`<<<END FILE ${file.path}>>>`);
  }
  return lines.join('\n');
}

/**
 * Split a workbench payload back into the user's own task text and the context
 * block appended by buildWorkspaceContextText*.
 *
 * 2026-12-22：正文内嵌后，@agent 解析、语义模式判定与编队提案只能看用户写的
 * 任务部分——否则文件正文里的 "@codex" 之类文本会被误当成 mention（还会被从
 * 正文里剥掉），32k 字符的正文也会拖慢模式判定与提案的模型调用。
 */
export function splitWorkspaceContextText(text: string): { task: string; context: string } {
  const value = text ?? '';
  const marker = '\n\n📎 ';
  const index = value.indexOf(marker);
  if (index < 0) return { task: value.trim(), context: '' };
  return { task: value.slice(0, index).trim(), context: value.slice(index) };
}
