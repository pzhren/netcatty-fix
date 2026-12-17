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
