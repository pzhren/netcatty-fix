/**
 * WorkspaceFilePicker — popover opened by the "＋" button on the workbench
 * welcome composer. Lists files inside the connected working folder (local or
 * remote) and lets the user attach them as context for the next task.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ChevronLeft, Folder, RefreshCw, X } from 'lucide-react';
import {
  filterWorkspaceEntries,
  isWorkspaceDirectory,
  joinWorkspacePath,
  parentWorkspacePath,
  relativeWorkspacePath,
  selectAllWorkspaceFiles,
  sortWorkspaceEntries,
  toggleWorkspaceFile,
  type WorkspaceDirEntry,
  type WorkspaceFolderBridge,
} from './workspaceFileUtils';

type Translate = (key: string, params?: Record<string, string>) => string;

export interface WorkspaceFilePickerProps {
  t: Translate;
  /** Root of the connected working folder (local path, or "~" for remote). */
  rootPath: string;
  /** Terminal session id — required for remote SFTP listing. */
  sessionId?: string;
  isRemote: boolean;
  /** Full paths of currently attached files. */
  selectedFiles: string[];
  onSelectionChange: (files: string[]) => void;
  /** Expand the right-hand working-folder panel (old "＋" behaviour). */
  onOpenFolderPanel: () => void;
  onClose: () => void;
}

function getBridge(): WorkspaceFolderBridge | undefined {
  return (window as Window & { netcatty?: WorkspaceFolderBridge }).netcatty;
}

export const WorkspaceFilePicker: React.FC<WorkspaceFilePickerProps> = ({
  t,
  rootPath,
  sessionId,
  isRemote,
  selectedFiles,
  onSelectionChange,
  onOpenFolderPanel,
  onClose,
}) => {
  const [path, setPath] = useState(rootPath);
  const [entries, setEntries] = useState<WorkspaceDirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');
  // Fixed positioning anchored to the "＋" button, clamped to the viewport so
  // the footer actions are always reachable on short windows.
  const [placement, setPlacement] = useState({ left: 24, top: 120, maxHeight: 440 });

  useLayoutEffect(() => {
    const update = () => {
      const anchor = document.querySelector('[data-ai-workbench-add-file]');
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = 380;
      const top = Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 300));
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const maxHeight = Math.max(260, window.innerHeight - top - 12);
      setPlacement({ left, top, maxHeight });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  useEffect(() => {
    setPath(rootPath);
    setQuery('');
  }, [rootPath]);

  const load = useCallback(async () => {
    const bridge = getBridge();
    const request = isRemote
      ? bridge?.listAutocompleteRemoteDir?.(sessionId ?? '', path, false, '', 200)
      : bridge?.listAutocompleteLocalDir?.(path, false, '', 200);
    if (!request) {
      setEntries([]);
      setLoadFailed(true);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    try {
      const result = await request;
      setEntries(result?.success ? (result.entries ?? []) : []);
      setLoadFailed(!result?.success);
    } catch {
      setEntries([]);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [isRemote, sessionId, path]);

  useEffect(() => {
    void load();
  }, [load]);

  const sorted = useMemo(() => sortWorkspaceEntries(entries), [entries]);
  const visible = useMemo(() => filterWorkspaceEntries(sorted, query), [sorted, query]);
  const parent = useMemo(() => parentWorkspacePath(path, rootPath), [path, rootPath]);
  const visibleFiles = useMemo(
    () => visible.filter((entry) => !isWorkspaceDirectory(entry)),
    [visible],
  );
  const selectedSet = useMemo(() => new Set(selectedFiles), [selectedFiles]);

  return (
    <div
      data-ai-workbench-file-picker="true"
      className="fixed z-40 flex w-[380px] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-sm">📎</span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold">{t('aiWorkbench.filePickerTitle')}</span>
        <button
          type="button"
          data-ai-workbench-file-picker-close="true"
          onClick={onClose}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('aiWorkbench.filePickerDone')}
        >
          <X size={13} />
        </button>
      </div>

      <div className="shrink-0 border-b border-border px-3 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
        {t('aiWorkbench.filePickerHint')}
      </div>

      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2.5 py-1.5">
        <button
          type="button"
          data-ai-workbench-file-picker-up="true"
          disabled={!parent}
          onClick={() => parent && setPath(parent)}
          className="flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-40"
          title={t('aiWorkbench.parentDir')}
        >
          <ChevronLeft size={12} /> ..
        </button>
        <button
          type="button"
          data-ai-workbench-file-picker-refresh="true"
          onClick={() => { void load(); }}
          className="rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted"
          title={t('aiWorkbench.treeRefresh')}
        >
          <RefreshCw size={12} />
        </button>
        <span
          data-ai-workbench-file-picker-path="true"
          className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground"
          title={rootPath}
        >
          {relativeWorkspacePath(rootPath, path) || rootPath}
        </span>
      </div>

      <div className="shrink-0 border-b border-border px-2.5 py-1.5">
        <input
          data-ai-workbench-file-picker-search="true"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('aiWorkbench.filePickerSearch')}
          className="w-full rounded-md border border-border bg-transparent px-2 py-1 text-xs outline-none placeholder:text-muted-foreground/60"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1" data-ai-workbench-file-picker-list="true">
        {!rootPath ? (
          <div className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {t('aiWorkbench.filePickerNoFolder')}
          </div>
        ) : loading ? (
          <div className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {t('aiWorkbench.listing')}
          </div>
        ) : loadFailed ? (
          <div className="px-3 py-4 text-center text-[11px] text-rose-500">
            {t('aiWorkbench.filePickerLoadFailed')}
          </div>
        ) : visible.length === 0 ? (
          <div className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {query ? t('aiWorkbench.filePickerEmpty') : t('aiWorkbench.emptyDir')}
          </div>
        ) : (
          <ul>
            {visible.map((entry) => {
              const full = joinWorkspacePath(path, entry.name);
              if (isWorkspaceDirectory(entry)) {
                return (
                  <li key={`dir-${entry.name}`}>
                    <button
                      type="button"
                      data-ai-workbench-file-picker-dir={entry.name}
                      onClick={() => { setPath(full); setQuery(''); }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted"
                      title={full}
                    >
                      <Folder size={12} className="ti-amber shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">›</span>
                    </button>
                  </li>
                );
              }
              const checked = selectedSet.has(full);
              return (
                <li key={`file-${entry.name}`}>
                  <button
                    type="button"
                    data-ai-workbench-file-picker-file="true"
                    data-file-name={entry.name}
                    data-file-path={full}
                    data-selected={checked ? 'true' : 'false'}
                    onClick={() => onSelectionChange(toggleWorkspaceFile(selectedFiles, full))}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted ${checked ? 'bg-primary/10 text-primary' : ''}`}
                    title={relativeWorkspacePath(rootPath, full)}
                  >
                    <span className="shrink-0 text-[11px]">{checked ? '☑' : '☐'}</span>
                    <span className="shrink-0 text-[11px]">📄</span>
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!loading && !loadFailed && sorted.length >= 200 && (
          <div className="px-3 py-1 text-center text-[10px] text-muted-foreground">
            {t('aiWorkbench.filePickerTruncated')}
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border px-2.5 py-2">
        <span
          data-ai-workbench-file-picker-count="true"
          className="mr-auto text-[10.5px] text-muted-foreground"
        >
          {t('aiWorkbench.filePickerSelected', { count: String(selectedFiles.length) })}
        </span>
        <button
          type="button"
          data-ai-workbench-file-picker-select-all="true"
          disabled={visibleFiles.length === 0}
          onClick={() => onSelectionChange(selectAllWorkspaceFiles(selectedFiles, visibleFiles, path))}
          className="rounded border border-border px-2 py-0.5 text-[10.5px] hover:bg-muted disabled:opacity-40"
        >
          {t('aiWorkbench.filePickerSelectAll')}
        </button>
        <button
          type="button"
          data-ai-workbench-file-picker-clear="true"
          disabled={selectedFiles.length === 0}
          onClick={() => onSelectionChange([])}
          className="rounded border border-border px-2 py-0.5 text-[10.5px] hover:bg-muted disabled:opacity-40"
        >
          {t('aiWorkbench.filePickerClear')}
        </button>
        <button
          type="button"
          data-ai-workbench-file-picker-open-panel="true"
          onClick={() => { onClose(); onOpenFolderPanel(); }}
          className="rounded border border-border px-2 py-0.5 text-[10.5px] hover:bg-muted"
          title={t('aiWorkbench.panelTitle')}
        >
          📁 {t('aiWorkbench.filePickerOpenPanel')}
        </button>
        <button
          type="button"
          data-ai-workbench-file-picker-done="true"
          onClick={onClose}
          className="rounded bg-primary px-2.5 py-0.5 text-[10.5px] text-primary-foreground"
        >
          {t('aiWorkbench.filePickerDone')}
        </button>
      </div>
    </div>
  );
};
