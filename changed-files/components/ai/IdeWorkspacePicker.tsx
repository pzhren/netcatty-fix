/**
 * IdeWorkspacePicker — the IDE panel's working-folder picker (2026-12-24).
 *
 * The IDE-mode AI panel had no way to set a working folder, so its @file
 * mention list was always empty ("请先连接一个工作文件夹"). This chip + popover
 * binds the panel to a CONCRETE DIRECTORY — never just a server/host:
 *  - local  → native folder picker → absolute path;
 *  - remote → pick a connected terminal session, browse its directories
 *    (or type a path), confirm a concrete directory path on that server.
 *
 * The binding is per-application (persisted), NOT per-session, and is separate
 * from the workbench's own working folder.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen, Folder, ChevronDown, ChevronRight, ChevronLeft, Loader2, Check } from 'lucide-react';
import {
  getIdeWorkspace,
  ideWorkspaceLabel,
  setIdeWorkspace,
  subscribeIdeWorkspace,
  type IdeWorkspace,
} from '../../application/state/ideWorkspaceStore';

export interface IdeWorkspaceRemoteOption {
  /** Terminal session id. */
  sessionId: string;
  /** Display label (host / session). */
  label: string;
}

export interface IdeWorkspaceDirEntry {
  name: string;
  type: string;
}

export interface IdeWorkspacePickerProps {
  t: (key: string, params?: Record<string, string>) => string;
  /** Connected terminal sessions that can serve as a remote workspace. */
  remoteOptions?: IdeWorkspaceRemoteOption[];
  /** Picks a local directory. Returns the absolute path, or null. */
  onPickLocalDirectory?: () => Promise<string | null>;
  /** Lists directories under a remote session's path. */
  onListRemoteDir?: (sessionId: string, path: string) => Promise<IdeWorkspaceDirEntry[]>;
  disabled?: boolean;
}

function joinRemotePath(dir: string, name: string): string {
  const trimmed = dir.replace(/[/\\]+$/, '');
  return `${trimmed || '/'}/${name}`;
}

function parentRemotePath(dir: string): string | null {
  if (!dir || dir === '~' || dir === '/') return null;
  const trimmed = dir.replace(/[/\\]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (idx <= 0) return '/';
  return trimmed.slice(0, idx) || '/';
}

interface MenuPosition {
  left: number;
  bottom: number;
  width: number;
  maxHeight?: number;
}

export function IdeWorkspacePicker({
  t,
  remoteOptions = [],
  onPickLocalDirectory,
  onListRemoteDir,
  disabled,
}: IdeWorkspacePickerProps) {
  const [workspace, setWorkspace] = useState<IdeWorkspace>(() => getIdeWorkspace());
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  // Remote directory browser state. Only active when the user drills into a
  // session — picking a session NEVER immediately binds "the server".
  const [remoteSession, setRemoteSession] = useState<IdeWorkspaceRemoteOption | null>(null);
  const [remotePath, setRemotePath] = useState('~');
  const [remoteInput, setRemoteInput] = useState('');
  const [remoteDirs, setRemoteDirs] = useState<IdeWorkspaceDirEntry[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 2026-12-24 遮挡修复：菜单此前 absolute 跟随 chip，向下展开时会直接压住
  // 输入框（chip 在 composer 底部，上方就是 textarea）。改成 portal + fixed，
  // 以输入框（form）为锚点：优先放输入框上方，放不下才放下方；两边都不够
  // 则 max-height 滚动，任何情况下都不覆盖 textarea。
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  useEffect(() => subscribeIdeWorkspace(() => setWorkspace(getIdeWorkspace())), []);

  // 遮挡修复：测量 form（composer）与菜单实高，按可用空间定位。
  // 菜单内容高度会随远程目录加载变化，所以把内容状态一起作为依赖。
  useEffect(() => {
    if (!open) {
      setMenuPos(null);
      return undefined;
    }
    const update = () => {
      const form = wrapRef.current?.closest('form');
      const anchor = form?.getBoundingClientRect();
      const menu = menuRef.current?.getBoundingClientRect();
      if (!anchor || !menu) return;
      const width = Math.max(200, Math.min(280, Math.round(anchor.width) - 8));
      const left = Math.max(8, Math.min(anchor.left + 4, window.innerWidth - width - 8));
      const spaceAbove = anchor.top - 8;
      const spaceBelow = window.innerHeight - anchor.bottom - 8;
      const height = menu.height;
      if (height <= spaceAbove) {
        // 默认：贴在输入框上方（向外向上展开）
        setMenuPos({ left, bottom: window.innerHeight - anchor.top + 8, width });
      } else if (height <= spaceBelow) {
        // 上方空间不足时才落到输入框下方
        setMenuPos({ left, bottom: window.innerHeight - anchor.bottom - 8, width });
      } else {
        // 两边都不够：限制高度并滚动，绝不遮住输入框
        setMenuPos({
          left,
          bottom: window.innerHeight - anchor.top + 8,
          width,
          maxHeight: Math.max(120, spaceAbove),
        });
      }
    };
    update();
    const frame = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, remoteSession, remotePath, remoteLoading, remoteDirs.length, remoteError]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && wrapRef.current?.contains(target)) return;
      // 菜单已 portal 到 body，不在 wrapRef 子树内，点击菜单内部不应关闭。
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
      setRemoteSession(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Load directories whenever the remote browser is open on a path.
  useEffect(() => {
    if (!remoteSession || !onListRemoteDir) return;
    let alive = true;
    setRemoteLoading(true);
    setRemoteError('');
    onListRemoteDir(remoteSession.sessionId, remotePath)
      .then((dirs) => {
        if (!alive) return;
        setRemoteDirs(dirs);
        setRemoteLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setRemoteDirs([]);
        setRemoteError(t('ai.chat.workspaceDirListFailed'));
        setRemoteLoading(false);
      });
    return () => { alive = false; };
  }, [remoteSession, remotePath, onListRemoteDir, t]);

  const label = useMemo(() => ideWorkspaceLabel(workspace), [workspace]);

  const handlePickLocal = useCallback(async () => {
    if (!onPickLocalDirectory || picking) return;
    setPicking(true);
    try {
      const path = await onPickLocalDirectory();
      if (path) {
        setIdeWorkspace({ kind: 'local', path });
        setOpen(false);
        setRemoteSession(null);
      }
    } finally {
      setPicking(false);
    }
  }, [onPickLocalDirectory, picking]);

  const enterRemote = useCallback((option: IdeWorkspaceRemoteOption) => {
    setRemoteSession(option);
    setRemotePath('~');
    setRemoteInput('');
  }, []);

  const confirmRemote = useCallback((path: string) => {
    if (!remoteSession || !path.trim()) return;
    setIdeWorkspace({
      kind: 'remote',
      sessionId: remoteSession.sessionId,
      path: path.trim(),
      // Label is the concrete directory name, never the server name.
      label: path.trim().split('/').filter(Boolean).pop() || path.trim(),
    });
    setOpen(false);
    setRemoteSession(null);
  }, [remoteSession]);

  const handleClear = useCallback(() => {
    setIdeWorkspace(null);
    setOpen(false);
    setRemoteSession(null);
  }, []);

  const chipClassName =
    'inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] text-foreground/72';

  // 首次绘制还不能测量，先把菜单按隐藏布局渲染（visibility:hidden）再定位，
  // 避免先闪一下错误位置。
  const menuStyle: React.CSSProperties = menuPos
    ? {
      position: 'fixed',
      left: menuPos.left,
      bottom: menuPos.bottom,
      width: menuPos.width,
      maxHeight: menuPos.maxHeight,
      zIndex: 2000,
    }
    : {
      position: 'fixed',
      left: -9999,
      bottom: 0,
      width: 280,
      zIndex: 2000,
      visibility: 'hidden',
    };

  return (
    <div ref={wrapRef} className="relative shrink-0" data-ide-workspace-picker="true">
      <button
        type="button"
        data-ide-workspace-chip="true"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={t('ai.chat.workspaceFolder')}
        title={workspace ? `${t('ai.chat.workspaceFolder')}：${workspace.path}` : t('ai.chat.workspaceFolderUnset')}
        className={`${chipClassName} ${disabled ? 'opacity-50' : 'cursor-pointer hover:bg-muted/24 transition-colors'}`}
      >
        <FolderOpen size={11} className="shrink-0 text-muted-foreground/60" />
        <span className="max-w-[96px] truncate">{label || t('ai.chat.workspaceFolderUnset')}</span>
        <ChevronDown size={9} className="shrink-0 text-muted-foreground/50" />
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          data-ide-workspace-menu="true"
          role="menu"
          style={menuStyle}
          className="overflow-y-auto overscroll-contain rounded-lg border border-border/50 bg-popover shadow-lg"
        >
          <div className="flex items-center gap-1 border-b border-border/40 px-2.5 py-2 text-[11px] font-medium text-foreground/85">
            {remoteSession && (
              <button
                type="button"
                data-ide-workspace-back="true"
                onClick={() => setRemoteSession(null)}
                className="mr-0.5 rounded p-0.5 hover:bg-muted/50"
                title={t('ai.chat.workspaceBack')}
              >
                <ChevronLeft size={12} />
              </button>
            )}
            <span className="min-w-0 flex-1 truncate">
              {remoteSession ? `${t('ai.chat.workspaceChooseDir')} · ${remoteSession.label}` : t('ai.chat.workspaceFolder')}
            </span>
          </div>

          {!remoteSession ? (
            <div className="p-1">
              <button
                type="button"
                data-ide-workspace-pick-local="true"
                disabled={!onPickLocalDirectory || picking}
                onClick={handlePickLocal}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-foreground/90 hover:bg-muted/50 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {picking
                  ? <Loader2 size={12} className="shrink-0 animate-spin text-muted-foreground/60" />
                  : <Folder size={12} className="shrink-0 text-muted-foreground/60" />}
                <span className="min-w-0 flex-1 truncate">{t('ai.chat.workspacePickLocal')}</span>
              </button>

              {remoteOptions.length > 0 && (
                <>
                  <div className="px-2 pb-0.5 pt-1.5 text-[10px] text-muted-foreground/60">
                    {t('ai.chat.workspaceRemoteSessions')}
                  </div>
                  <div className="max-h-[160px] overflow-y-auto">
                    {remoteOptions.map((option) => (
                      <button
                        key={option.sessionId}
                        type="button"
                        data-ide-workspace-pick-remote={option.sessionId}
                        onClick={() => enterRemote(option)}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-foreground/90 hover:bg-muted/50"
                      >
                        <ChevronRight size={11} className="shrink-0 text-muted-foreground/60" />
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {workspace && (
                <button
                  type="button"
                  data-ide-workspace-clear="true"
                  onClick={handleClear}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-muted-foreground hover:bg-muted/50"
                >
                  <span className="min-w-0 flex-1 truncate">{t('ai.chat.workspaceClear')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="p-1.5" data-ide-workspace-dir-browser="true">
              <div className="mb-1.5 flex items-center gap-1">
                <input
                  type="text"
                  value={remoteInput || remotePath}
                  onChange={(e) => setRemoteInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const next = remoteInput.trim() || remotePath;
                      setRemoteInput('');
                      setRemotePath(next);
                    }
                  }}
                  placeholder={t('ai.chat.workspacePathPlaceholder')}
                  aria-label={t('ai.chat.workspacePathPlaceholder')}
                  data-ide-workspace-path-input="true"
                  className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-background px-1.5 font-mono text-[10.5px] text-foreground outline-none focus:border-primary/50"
                />
                <button
                  type="button"
                  data-ide-workspace-path-go="true"
                  onClick={() => {
                    const next = remoteInput.trim() || remotePath;
                    setRemoteInput('');
                    setRemotePath(next);
                  }}
                  className="shrink-0 rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-foreground/80 hover:bg-muted/50"
                >
                  {t('ai.chat.workspaceGo')}
                </button>
                <button
                  type="button"
                  data-ide-workspace-select-current="true"
                  onClick={() => confirmRemote(remoteInput.trim() || remotePath)}
                  className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground hover:opacity-90"
                >
                  {t('ai.chat.workspaceSelectDir')}
                </button>
              </div>
              {parentRemotePath(remotePath) && (
                <button
                  type="button"
                  data-ide-workspace-parent="true"
                  onClick={() => { setRemoteInput(''); setRemotePath(parentRemotePath(remotePath) ?? '/'); }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-muted/50"
                >
                  <Folder size={11} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">..</span>
                </button>
              )}
              <div className="max-h-[180px] overflow-y-auto">
                {remoteLoading && (
                  <div className="flex items-center gap-1.5 px-2 py-2 text-[11px] text-muted-foreground/60">
                    <Loader2 size={11} className="animate-spin" />
                    {t('ai.chat.workspaceDirLoading')}
                  </div>
                )}
                {remoteError && !remoteLoading && (
                  <div className="px-2 py-2 text-[11px] text-amber-600">{remoteError}</div>
                )}
                {!remoteLoading && !remoteError && remoteDirs.map((dir) => {
                  const full = joinRemotePath(remotePath, dir.name);
                  const active = workspace?.kind === 'remote'
                    && workspace.sessionId === remoteSession.sessionId
                    && workspace.path === full;
                  return (
                    <button
                      key={full}
                      type="button"
                      data-ide-workspace-dir={dir.name}
                      onClick={() => { setRemoteInput(''); setRemotePath(full); }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11px] text-foreground/90 hover:bg-muted/50"
                    >
                      <Folder size={11} className="shrink-0 text-muted-foreground/60" />
                      <span className="min-w-0 flex-1 truncate">{dir.name}</span>
                      {active && <Check size={11} className="shrink-0 text-primary" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
