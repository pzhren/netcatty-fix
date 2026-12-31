import React from 'react';
import { ArrowLeft, ExternalLink, Loader2, Minus, Plus, RotateCw, X } from 'lucide-react';
import { useApplicationBackend } from '../../application/state/useApplicationBackend';
import {
  addFavoriteWebSite,
  getFavoriteWebSites,
  getPreferredActiveSiteId,
  removeFavoriteWebSite,
  replaceFavoriteWebSites,
  useFavoriteWebSites,
  WEBCHAT_PARTITION,
} from '../../application/state/webFavoriteSites';

type Translate = (key: string) => string;

/** Kept in sync with electron/bridges/webChatBridge.cjs (shared store source). */
export { WEBCHAT_PARTITION };

const STORAGE_ACTIVE = 'netcatty_webchat_active';
const STORAGE_ZOOM = 'netcatty_webchat_zoom';


/** Zoom presets, cycled in order by the − / + buttons (1 resets). */
const ZOOM_STEPS = [0.8, 0.9, 1, 1.15, 1.3, 1.5];

function readZoom(): number {
  try {
    const raw = Number(window.localStorage.getItem(STORAGE_ZOOM));
    return ZOOM_STEPS.includes(raw) ? raw : 1;
  } catch {
    return 1;
  }
}

function writeZoom(zoom: number): void {
  try { window.localStorage.setItem(STORAGE_ZOOM, String(zoom)); } catch { /* best effort */ }
}

const ICON_BTN =
  'inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-white/[0.05] hover:text-foreground disabled:opacity-40';

type ElectronWebviewElement = HTMLElement & {
  loadURL(url: string): void;
  reload(): void;
  goBack(): void;
  getURL(): string;
  stop(): void;
  setZoomFactor(factor: number): void;
};

/**
 * Rightmost side panel: embedded web AI sites (ChatGPT, Gemini, ...) with
 * user-addable custom URLs. One <webview> guest per panel, dedicated persisted
 * partition (cookies survive restarts); the main process owns UA spoofing,
 * proxy mirroring and popup denial for that partition (webChatBridge.cjs).
 */
export function WebChatSitesPanel({ t }: { t: Translate }) {
  const { openExternal } = useApplicationBackend();
  // Shared favorite sites store — synced live with ② (workbench right browser).
  const sites = useFavoriteWebSites();
  const [activeId, setActiveId] = React.useState<string>(() => getPreferredActiveSiteId(sites));
  const [adding, setAdding] = React.useState(false);
  const [newName, setNewName] = React.useState('');
  const [newUrl, setNewUrl] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [zoom, setZoom] = React.useState<number>(readZoom);
  const viewRef = React.useRef<ElectronWebviewElement | null>(null);

  const activeSite = sites.find((s) => s.id === activeId) ?? sites[0];
  const activeUrl = activeSite?.url ?? '';

  const switchSite = React.useCallback((id: string) => {
    setActiveId(id);
    setFailed(null);
    try { window.localStorage.setItem(STORAGE_ACTIVE, id); } catch { /* best effort */ }
  }, []);

  const startLoading = React.useCallback(() => setLoading(true), []);
  const stopLoading = React.useCallback(() => {
    setLoading(false);
  }, []);
  // A successful main-frame navigation clears any earlier failure card.
  const onNavigated = React.useCallback(() => {
    setLoading(false);
    setFailed(null);
  }, []);

  // The webview is keyed by URL: switching sites remounts the guest so the
  // listeners below always attach to a fresh element before its guest starts
  // navigating (webview methods throw until the guest attaches — never call
  // loadURL imperatively during mount; use the `src` attribute instead).
  React.useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // Re-apply the persisted zoom on every guest mount (webview remounts per
    // site switch); guest methods throw before dom-ready, so also hook it.
    const applyZoom = () => { try { view.setZoomFactor(zoom); } catch { /* not attached yet */ } };
    applyZoom();
    view.addEventListener('dom-ready', applyZoom);
    view.addEventListener('did-start-loading', startLoading);
    view.addEventListener('did-stop-loading', stopLoading);
    view.addEventListener('did-navigate', onNavigated);
    view.addEventListener('did-navigate-in-page', stopLoading);
    view.addEventListener('did-finish-load', onNavigated);
    const onFail = (event: Event) => {
      setLoading(false);
      // Electron <webview> DOM events carry their fields directly on the
      // event object (NOT in CustomEvent.detail). Some builds also expose a
      // `detail`; support both.
      const raw = event as Event & {
        detail?: { isMainFrame?: boolean; errorCode?: number; errorDescription?: string };
        isMainFrame?: boolean; errorCode?: number; errorDescription?: string;
      };
      const d = raw.detail ?? raw;
      const code = d.errorCode;
      const desc = d.errorDescription ?? '';
      // Ignore subframe failures and user/redirect cancellations (ABORTED -3,
      // "ERR_ABORTED"), which fire constantly when switching sites and
      // otherwise produce a false "page failed to load" card over a working page.
      if (d.isMainFrame === false) return;
      if (code === -3 || code === 0 || /ERR_ABORTED/i.test(desc)) return;
      setFailed(desc || 'load failed');
    };
    view.addEventListener('did-fail-load', onFail);
    return () => {
      view.removeEventListener('dom-ready', applyZoom);
      view.removeEventListener('did-start-loading', startLoading);
      view.removeEventListener('did-stop-loading', stopLoading);
      view.removeEventListener('did-navigate', onNavigated);
      view.removeEventListener('did-navigate-in-page', stopLoading);
      view.removeEventListener('did-finish-load', onNavigated);
      view.removeEventListener('did-fail-load', onFail);
      try { view.stop(); } catch { /* detached */ }
    };
  }, [activeUrl, zoom, startLoading, stopLoading, onNavigated]);

  const changeZoom = React.useCallback((dir: 1 | -1) => {
    setZoom((prev) => {
      const idx = ZOOM_STEPS.indexOf(prev);
      const cur = idx >= 0 ? idx : ZOOM_STEPS.indexOf(1);
      const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, cur + dir))];
      writeZoom(next);
      try { viewRef.current?.setZoomFactor(next); } catch { /* not attached yet */ }
      return next;
    });
  }, []);

  const resetZoom = React.useCallback(() => {
    writeZoom(1);
    setZoom(1);
    try { viewRef.current?.setZoomFactor(1); } catch { /* not attached yet */ }
  }, []);

  const handleReload = React.useCallback(() => {
    setFailed(null);
    try { viewRef.current?.reload(); } catch { /* not attached yet */ }
  }, []);
  const handleBack = React.useCallback(() => {
    try { viewRef.current?.goBack(); } catch { /* not attached yet */ }
  }, []);
  const handleOpenExternal = React.useCallback(() => {
    let url = activeUrl;
    try { url = viewRef.current?.getURL() || activeUrl; } catch { /* not attached yet */ }
    void openExternal(url);
  }, [openExternal, activeUrl]);

  const submitAdd = React.useCallback(() => {
    const site = addFavoriteWebSite({ name: newName, url: newUrl });
    if (!site) return;
    setAdding(false);
    setNewName('');
    setNewUrl('');
    switchSite(site.id);
  }, [newName, newUrl, switchSite]);

  const removeSite = React.useCallback((id: string) => {
    const next = sites.filter((s) => s.id !== id);
    removeFavoriteWebSite(id);
    const fallback = next.length > 0 ? next : sites.slice(0, 1);
    if (id === activeId) switchSite(fallback[0]?.id ?? '');
  }, [sites, activeId, switchSite]);

  // ── Drag-to-reorder (native HTML5 DnD) ──
  const dragIdRef = React.useRef<string | null>(null);
  const [dragOverId, setDragOverId] = React.useState<string | null>(null);

  const handleDragStart = React.useCallback((id: string) => (e: React.DragEvent) => {
    dragIdRef.current = id;
    e.dataTransfer.effectAllowed = 'move';
    // Required for Firefox to start the drag; harmless in Chromium.
    try { e.dataTransfer.setData('text/plain', id); } catch { /* ignore */ }
  }, []);
  const handleDragOver = React.useCallback((id: string) => (e: React.DragEvent) => {
    const from = dragIdRef.current;
    if (!from || from === id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverId(id);
    // Live reorder while hovering: swap positions as the chip is dragged over.
    const fromIdx = sites.findIndex((s) => s.id === from);
    const toIdx = sites.findIndex((s) => s.id === id);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = [...sites];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    replaceFavoriteWebSites(next, false);
  }, [sites]);
  const handleDragEnd = React.useCallback(() => {
    // Persist the final order once the drag settles.
    dragIdRef.current = null;
    setDragOverId(null);
    replaceFavoriteWebSites(getFavoriteWebSites(), true);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col" data-ai-webchat-sites="true">
      {/* Site tabs */}
      <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/50 px-1 py-1">
        {sites.map((site) => (
          <span
            key={site.id}
            className={`group/t relative inline-flex shrink-0 ${dragOverId === site.id ? 'ring-1 ring-primary/60 rounded-md' : ''}`}
            draggable
            onDragStart={handleDragStart(site.id)}
            onDragOver={handleDragOver(site.id)}
            onDragLeave={() => setDragOverId((v) => (v === site.id ? null : v))}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={handleDragEnd}
          >
            <button
              type="button"
              className={`cursor-grab select-none rounded-md px-2 py-0.5 text-[11px] transition-colors active:cursor-grabbing ${
                site.id === activeId
                  ? 'bg-primary/[0.12] text-primary'
                  : 'text-muted-foreground/70 hover:bg-white/[0.05] hover:text-foreground'
              }`}
              onClick={() => switchSite(site.id)}
              title={site.url}
            >
              {site.name}
            </button>
            <button
              type="button"
              className="absolute -right-0.5 -top-1 hidden h-3 w-3 items-center justify-center rounded-full bg-muted-foreground/60 text-[8px] leading-none text-background group-hover/t:flex"
              title={t('ai.webChatSites.remove')}
              aria-label={t('ai.webChatSites.remove')}
              onClick={(e) => { e.stopPropagation(); removeSite(site.id); }}
            >
              <X size={8} />
            </button>
          </span>
        ))}
        <button
          type="button"
          className={`inline-flex shrink-0 items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] transition-colors ${
            adding ? 'text-primary' : 'text-muted-foreground/70 hover:bg-white/[0.05] hover:text-foreground'
          }`}
          onClick={() => setAdding((v) => !v)}
          title={t('ai.webChatSites.addSite')}
          aria-label={t('ai.webChatSites.addSite')}
        >
          <Plus size={12} />
        </button>
      </div>

      {/* Add-site form */}
      {adding && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/50 px-2 py-1.5">
          <input
            className="h-6 w-24 rounded-md border border-border bg-transparent px-1.5 text-[11px] text-foreground outline-none focus:border-primary/60"
            placeholder={t('ai.webChatSites.namePlaceholder')}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <input
            className="h-6 min-w-0 flex-1 rounded-md border border-border bg-transparent px-1.5 text-[11px] text-foreground outline-none focus:border-primary/60"
            placeholder={t('ai.webChatSites.urlPlaceholder')}
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submitAdd(); }}
            autoFocus
          />
          <button
            type="button"
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-accent/15"
            onClick={submitAdd}
          >
            OK
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border/50 px-2 py-1">
        <button type="button" className={ICON_BTN} onClick={handleBack} title={t('ai.webChat.back')} aria-label={t('ai.webChat.back')}>
          <ArrowLeft size={12} />
        </button>
        <button type="button" className={ICON_BTN} onClick={handleReload} title={t('ai.webChat.reload')} aria-label={t('ai.webChat.reload')}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RotateCw size={12} />}
        </button>
        <button type="button" className={ICON_BTN} onClick={() => changeZoom(-1)} title={t('ai.webChat.zoomOut')} aria-label={t('ai.webChat.zoomOut')}>
          <Minus size={12} />
        </button>
        <button
          type="button"
          className="inline-flex h-6 min-w-[34px] items-center justify-center rounded-md px-0.5 text-[10px] text-muted-foreground/70 transition-colors hover:bg-white/[0.05] hover:text-foreground"
          onClick={resetZoom}
          title={t('ai.webChat.zoomReset')}
          aria-label={t('ai.webChat.zoomReset')}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" className={ICON_BTN} onClick={() => changeZoom(1)} title={t('ai.webChat.zoomIn')} aria-label={t('ai.webChat.zoomIn')}>
          <Plus size={12} />
        </button>
        <span className="ml-1 flex-1 truncate text-[10px] text-muted-foreground/60">{activeUrl.replace(/^https?:\/\//, '')}</span>
        <button type="button" className={ICON_BTN} onClick={handleOpenExternal} title={t('ai.webChat.openExternal')} aria-label={t('ai.webChat.openExternal')}>
          <ExternalLink size={12} />
        </button>
      </div>

      {/* Guest page — keyed by URL so site switches remount cleanly */}
      <div className="relative min-h-0 flex-1">
        <webview
          key={activeUrl}
          ref={viewRef}
          src={activeUrl}
          partition={WEBCHAT_PARTITION}
          className="h-full w-full bg-background"
          // guest starts loading from `src` once attached; login flows stay
          // inline, popups are denied in the main process
        />
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 px-6 text-center">
            <div className="text-sm font-medium text-foreground">{t('ai.webChat.failedTitle')}</div>
            <div className="max-w-[36ch] text-xs text-muted-foreground">{t('ai.webChat.failedHint')}</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent/15"
                onClick={handleReload}
              >
                {t('ai.webChat.retry')}
              </button>
              <button
                type="button"
                className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/15"
                onClick={handleOpenExternal}
              >
                {t('ai.webChat.openExternal')}
              </button>
            </div>
            <div className="max-w-[48ch] truncate text-[10px] text-muted-foreground/50">{failed}</div>
          </div>
        )}
      </div>
    </div>
  );
}
