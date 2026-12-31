/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Terminal workbench layout sections (VS Code-style layout):
 *
 *  - TerminalFileSidebarSection: left SFTP file browser that follows the
 *    focused terminal session's host. Double-clicking a text file opens it in
 *    the split editor region instead of a full-screen editor tab.
 *  - TerminalEditorSplitSection: top editor region sharing the terminal
 *    workspace column; terminal panes shrink to the space below it.
 *
 * Both live inside TerminalLayerView so they automatically sit between the
 * host-tree sidebar (app level) and the right-docked AI side panel.
 */
import React, { Suspense, lazy, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';

import { editorTabStore, useEditorTabs } from '../../application/state/editorTabStore';
import { pruneImageTabLoaders } from '../../application/state/imageTabLoaderRegistry';
import {
  getSidePanelLiveSnapshot,
  SIDE_PANEL_INACTIVE_LIVE_SNAPSHOT,
  subscribeSidePanelLiveSnapshot,
} from '../../application/state/sidePanelLiveStore';
import {
  EDITOR_SPLIT_DEFAULT_HEIGHT,
  terminalWorkbenchStore,
  useEditorSplitHeight,
  useFileSidebarOpen,
  useFileSidebarWidth,
} from '../../application/state/terminalWorkbenchStore';
import { getLanguageId } from '../../lib/sftpFileUtils';
import { SftpSidePanel } from '../SftpSidePanel';
import { cn } from '../../lib/utils';

const LazyTextEditorTabView = lazy(() => import('../editor/TextEditorTabView'));
const LazyImageEditorTabView = lazy(() => import('../sftp/SftpImageViewerHost'));

type WorkbenchContext = Record<string, any>;

/** Slim rail width shown while the file sidebar is collapsed (reopen affordance). */
const FILE_SIDEBAR_COLLAPSED_STRIP_WIDTH = 24;

function useWorkbenchLiveSnapshot(subscribe: boolean) {
  return useSyncExternalStore(
    (listener) => subscribeSidePanelLiveSnapshot(subscribe, listener),
    subscribe ? () => getSidePanelLiveSnapshot(true) : () => SIDE_PANEL_INACTIVE_LIVE_SNAPSHOT,
    () => SIDE_PANEL_INACTIVE_LIVE_SNAPSHOT,
  );
}

/** Editor tab id shown in the split region (runtime state). */
export function useSplitEditorActiveId(): string | null {
  return useSyncExternalStore(
    terminalWorkbenchStore.subscribe,
    terminalWorkbenchStore.getSplitEditorActiveId,
    terminalWorkbenchStore.getSplitEditorActiveId,
  );
}

// ---------------------------------------------------------------------------
// Left file sidebar
// ---------------------------------------------------------------------------

function TerminalFileSidebarSectionInner({ ctx }: { ctx: WorkbenchContext }) {
  const open = useFileSidebarOpen();
  const width = useFileSidebarWidth();
  const visible = open && !!ctx.isTerminalLayerVisible;
  const live = useWorkbenchLiveSnapshot(open);

  const {
    effectiveHosts,
    hosts,
    sessions,
    keys,
    identities,
    knownHosts,
    updateHosts,
    handleAddKnownHost,
    sftpDefaultViewMode,
    sftpDoubleClickBehavior,
    sftpAutoSync,
    sftpShowHiddenFiles,
    sftpUseCompressedUpload,
    hotkeyScheme,
    keyBindings,
    editorWordWrap,
    setEditorWordWrap,
    getTerminalCwd,
    sftpFollowTerminalCwd,
    setSftpFollowTerminalCwd,
    refocusActiveTerminalSession,
    terminalSettings,
  } = ctx;

  // Keep the latest wrap setting readable from the stable open callback.
  const editorWordWrapRef = useRef(editorWordWrap);
  editorWordWrapRef.current = editorWordWrap;

  // The sidebar always opens files into the split editor region.
  const editorOpenModeRef = useRef<'tab' | 'split'>('split');

  const handleOpenInSplitEditor = useCallback((info: {
    sessionId: string;
    sftpTabId: string;
    hostId: string;
    remotePath: string;
    fileName: string;
    content: string;
  }) => {
    const editorId = editorTabStore.openOrFocus({
      sessionId: info.sessionId,
      sftpTabId: info.sftpTabId,
      hostId: info.hostId,
      remotePath: info.remotePath,
      fileName: info.fileName,
      languageId: getLanguageId(info.fileName),
      content: info.content,
      baselineContent: info.content,
      wordWrap: editorWordWrapRef.current,
      viewState: null,
    }, 'split');
    terminalWorkbenchStore.setSplitEditorActiveId(editorId);
  }, []);

  const handleResizePointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = terminalWorkbenchStore.getFileSidebarWidth();
    const onMove = (ev: PointerEvent) => {
      terminalWorkbenchStore.setFileSidebarWidth(startWidth + (ev.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // focusedHost (not sftpActiveHost): the latter is gated on the tab's side
  // panel having the SFTP tool open, which never holds for this workbench
  // sidebar — it must always follow the focused terminal session's host.
  const activeHost = visible ? (live.focusedHost ?? null) : null;

  return (
    <div
      data-section="terminal-file-sidebar"
      className="relative h-full flex-none overflow-hidden border-r border-border bg-background"
      style={{ width: open ? width : FILE_SIDEBAR_COLLAPSED_STRIP_WIDTH }}
    >
      <div className="flex h-full min-w-0 flex-col" style={{ width }}>
        <div className="flex h-7 flex-none items-center justify-between border-b border-border px-2">
          <span className="text-xs font-medium text-muted-foreground">文件</span>
          <button
            type="button"
            title="收起文件列表"
            className="rounded p-0.5 text-muted-foreground hover:bg-accent/15 hover:text-foreground"
            onClick={() => terminalWorkbenchStore.setFileSidebarOpen(false)}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <SftpSidePanel
            transferOwnerId="files-sidebar"
            ownerTabId="files-sidebar"
            hosts={effectiveHosts}
            writableHosts={hosts}
            sessions={sessions}
            keys={keys}
            identities={identities}
            knownHosts={knownHosts}
            updateHosts={updateHosts}
            onAddKnownHost={handleAddKnownHost}
            sftpDefaultViewMode={sftpDefaultViewMode}
            activeHost={activeHost}
            activeSessionId={visible ? live.focusedSessionId : null}
            focusedSessionId={visible ? live.focusedSessionId : null}
            initialLocation={null}
            onInitialLocationApplied={() => {}}
            onCurrentPathChange={() => {}}
            onActiveTransfersChange={() => {}}
            onActiveExternalEditsChange={() => {}}
            showWorkspaceHostHeader={false}
            isVisible={visible}
            ownerPanelOpen={open}
            renderOverlays={visible}
            pendingUpload={null}
            onPendingUploadHandled={() => {}}
            sftpDoubleClickBehavior={sftpDoubleClickBehavior}
            sftpAutoSync={visible ? sftpAutoSync : false}
            sftpShowHiddenFiles={sftpShowHiddenFiles}
            sftpUseCompressedUpload={sftpUseCompressedUpload}
            hotkeyScheme={hotkeyScheme}
            keyBindings={keyBindings}
            editorWordWrap={editorWordWrap}
            setEditorWordWrap={setEditorWordWrap}
            onGetTerminalCwd={getTerminalCwd}
            activeTerminalCwd={visible ? live.activeTerminalCwd : null}
            activeTerminalCwdTrusted={visible ? live.activeTerminalCwdTrusted : false}
            sftpFollowTerminalCwd={sftpFollowTerminalCwd}
            onSftpFollowTerminalCwdChange={(enabled: boolean) => setSftpFollowTerminalCwd(enabled)}
            onRequestTerminalFocus={refocusActiveTerminalSession}
            terminalSettings={terminalSettings}
            editorOpenModeRef={editorOpenModeRef}
            onOpenInSplitEditor={handleOpenInSplitEditor}
          />
        </div>
      </div>
      {open && (
        <div
          className="group absolute inset-y-0 right-0 z-10 w-1.5 cursor-ew-resize"
          data-section="terminal-file-sidebar-resizer"
          onPointerDown={handleResizePointerDown}
        >
          {/* Same VS Code sash style as the editor-split resizer */}
          <div className="pointer-events-none absolute inset-y-0 right-0 w-0.5 bg-primary/70 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-active:opacity-100" />
        </div>
      )}
      {!open && (
        <div
          className="absolute inset-y-0 left-0 z-10 flex w-6 flex-col items-center border-r border-border bg-background pt-1.5"
          data-section="terminal-file-sidebar-collapsed-rail"
        >
          <button
            type="button"
            title="打开文件列表"
            aria-label="打开文件列表"
            className="rounded p-1 text-muted-foreground hover:bg-accent/15 hover:text-foreground"
            onClick={() => terminalWorkbenchStore.setFileSidebarOpen(true)}
          >
            <PanelLeftOpen size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

export const TerminalFileSidebarSection = React.memo(TerminalFileSidebarSectionInner);
TerminalFileSidebarSection.displayName = 'TerminalFileSidebarSection';

// ---------------------------------------------------------------------------
// Top editor split region
// ---------------------------------------------------------------------------

function TerminalEditorSplitSectionInner({ ctx }: { ctx: WorkbenchContext }) {
  const height = useEditorSplitHeight();
  const activeId = useSplitEditorActiveId();
  const allTabs = useEditorTabs();

  const { hotkeyScheme, keyBindings, hostMap, isTerminalLayerVisible } = ctx;

  // Only tabs created for (or moved into) the split surface live here; the
  // top-tab chrome list excludes them symmetrically.
  const tabs = useMemo(
    () => allTabs.filter((tab) => tab.placement === 'split'),
    [allTabs],
  );

  React.useEffect(() => {
    pruneImageTabLoaders(new Set(allTabs.map((t) => t.id)));
  }, [allTabs]);

  const activeTab = activeId ? tabs.find((tab) => tab.id === activeId) : null;

  const handleCloseEditorTab = useCallback((tabId: string) => {
    const tab = editorTabStore.getTab(tabId);
    if (!tab) return;
    if (tab.content !== tab.baselineContent) {
      if (!window.confirm(`${tab.fileName} 有未保存的修改，丢弃并关闭？`)) return;
    }
    editorTabStore.close(tabId);
    if (terminalWorkbenchStore.getSplitEditorActiveId() === tabId) {
      const remaining = editorTabStore.getTabs().filter((t) => t.placement === 'split');
      terminalWorkbenchStore.setSplitEditorActiveId(
        remaining.length ? remaining[remaining.length - 1].id : null,
      );
    }
  }, []);

  const handleHeightPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = terminalWorkbenchStore.getEditorSplitHeight();
    const onMove = (ev: PointerEvent) => {
      terminalWorkbenchStore.setEditorSplitHeight(startHeight + (ev.clientY - startY));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  const handleHeightDoubleClick = useCallback(() => {
    terminalWorkbenchStore.setEditorSplitHeight(EDITOR_SPLIT_DEFAULT_HEIGHT);
  }, []);

  if (!activeTab || !isTerminalLayerVisible) return null;

  return (
    <div
      data-section="terminal-editor-split"
      className="relative flex flex-none flex-col border-b border-border bg-background"
      style={{ height }}
    >
      <div className="flex h-7 flex-none items-center gap-1 overflow-x-auto border-b border-border px-1">
        {tabs.map((tab) => {
          const isDirty = tab.content !== tab.baselineContent;
          const isActive = tab.id === activeTab.id;
          return (
            <div
              key={tab.id}
              className={cn(
                'group flex max-w-48 flex-none items-center gap-1 rounded px-2 py-0.5 text-xs',
                isActive ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/15/60',
              )}
            >
              <button
                type="button"
                className="truncate"
                title={`${tab.fileName}`}
                onClick={() => terminalWorkbenchStore.setSplitEditorActiveId(tab.id)}
              >
                {tab.fileType === 'image' ? '🖼️ ' : ''}{tab.fileName}
                {isDirty ? ' •' : ''}
              </button>
              <button
                type="button"
                title="关闭"
                className="rounded p-0.5 opacity-0 hover:bg-background group-hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseEditorTab(tab.id);
                }}
              >
                <svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true">
                  <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" fill="none" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <Suspense key={tab.id} fallback={null}>
            {tab.fileType === 'image' ? (
              <LazyImageEditorTabView
                tabId={tab.id}
                visible={tab.id === activeTab.id}
                onClose={handleCloseEditorTab}
              />
            ) : (
              <LazyTextEditorTabView
                tabId={tab.id}
                fillContainer
                visibleOverride={tab.id === activeTab.id}
                hotkeyScheme={hotkeyScheme}
                keyBindings={keyBindings}
                hostById={hostMap ?? new Map()}
                onRequestClose={handleCloseEditorTab}
              />
            )}
          </Suspense>
        ))}
      </div>
      <div
        className="group absolute inset-x-0 bottom-0 z-20 h-3 cursor-ns-resize"
        data-section="terminal-editor-split-resizer"
        onPointerDown={handleHeightPointerDown}
        onDoubleClick={handleHeightDoubleClick}
        title="拖动调整编辑器高度 · 双击恢复默认"
      >
        {/* VS Code sash style: invisible until hover, then a highlighted line */}
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-primary/70 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-active:opacity-100" />
      </div>
    </div>
  );
}

export const TerminalEditorSplitSection = React.memo(TerminalEditorSplitSectionInner);
TerminalEditorSplitSection.displayName = 'TerminalEditorSplitSection';
