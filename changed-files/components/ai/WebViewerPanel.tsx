import React, { useEffect, useRef, useState } from 'react';
import { Plus, Star, X } from 'lucide-react';
import {
  addFavoriteWebSite,
  normalizeFavoriteSiteUrl,
  removeFavoriteWebSite,
  useFavoriteWebSites,
  WEBCHAT_PARTITION,
} from '../../application/state/webFavoriteSites';

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * 🌐 In-panel web viewer — embedded <webview> with clearly visible
 * back/forward/reload controls (user rule: every embedded web surface ships
 * navigation buttons), editable URL bar, and a shared favorite-sites strip
 * synced with ① WebChatSitesPanel (2026-12-29 user request). Uses the webchat
 * partition so third-party AI sites share cookies/UA/proxy with ①.
 */
export const WebViewerPanel: React.FC<{
  t: Translate;
  initialUrl: string;
  /** Bumped by parent to navigate to `initialUrl` inside the existing guest (keeps history). */
  navSeq?: number;
  onClose: () => void;
  /** Inline mode renders inside the workbench folder panel tab (no overlay). */
  inline?: boolean;
}> = ({ t, initialUrl, navSeq = 0, onClose, inline = false }) => {
  const viewRef = useRef<Electron.WebviewTag | null>(null);
  const [url, setUrl] = useState(initialUrl);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const favorites = useFavoriteWebSites();

  const syncNavState = React.useCallback(() => {
    try {
      const view = viewRef.current;
      if (!view) return;
      setCanGoBack(view.canGoBack());
      setCanGoForward(view.canGoForward());
      const current = view.getURL();
      if (current) setUrl(current);
    } catch { /* guest not attached yet */ }
  }, []);

  // Attach native webview listeners so address bar + nav buttons stay in sync
  // even when the user clicks links inside the guest page.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return undefined;
    const onNavigate = () => syncNavState();
    const onDomReady = () => syncNavState();
    const onStart = () => setLoading(true);
    const onEnd = () => { setLoading(false); syncNavState(); };
    view.addEventListener('did-navigate', onNavigate);
    view.addEventListener('did-navigate-in-page', onNavigate);
    view.addEventListener('dom-ready', onDomReady);
    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onEnd);
    return () => {
      view.removeEventListener('did-navigate', onNavigate);
      view.removeEventListener('did-navigate-in-page', onNavigate);
      view.removeEventListener('dom-ready', onDomReady);
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onEnd);
    };
  }, [syncNavState]);

  const navigateTo = React.useCallback((target: string) => {
    const next = normalizeFavoriteSiteUrl(target);
    if (!next) return;
    setUrl(next);
    try { viewRef.current?.loadURL(next); } catch { /* guest not ready */ }
  }, []);

  // Navigate within the mounted guest when parent requests a new chat link or
  // re-clicks an already open URL (seq bump). Skip initial mount (src handles it).
  const prevNavSeqRef = useRef(navSeq);
  const prevInitialUrlRef = useRef(initialUrl);
  useEffect(() => {
    if (prevNavSeqRef.current === navSeq && prevInitialUrlRef.current === initialUrl) return;
    prevNavSeqRef.current = navSeq;
    prevInitialUrlRef.current = initialUrl;
    navigateTo(initialUrl);
  }, [initialUrl, navSeq, navigateTo]);

  const currentCanonical = (() => {
    try { return viewRef.current?.getURL() || url; } catch { return url; }
  })();
  const isCurrentBookmarked = favorites.some((s) => {
    try { return new URL(s.url).origin === new URL(currentCanonical).origin && (s.url === currentCanonical || s.url.endsWith('/')); } catch { return false; }
  });

  const toggleCurrentBookmark = () => {
    const target = currentCanonical || initialUrl;
    const existing = favorites.find((s) => {
      try { return normalizeFavoriteSiteUrl(s.url) === normalizeFavoriteSiteUrl(target); } catch { return s.url === target; }
    });
    if (existing) {
      removeFavoriteWebSite(existing.id);
      return;
    }
    let name = target;
    try { name = new URL(target).hostname.replace(/^www\./, ''); } catch { /* keep */ }
    addFavoriteWebSite({ name, url: target });
  };

  const submitAddFavorite = () => {
    const site = addFavoriteWebSite({ name: newName, url: newUrl || currentCanonical });
    if (!site) return;
    setAdding(false);
    setNewName('');
    setNewUrl('');
    navigateTo(site.url);
  };

  const navButtonsClass = (enabled: boolean) =>
    `flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-sm ${
      enabled ? 'text-foreground hover:bg-muted' : 'text-muted-foreground/50'
    }`;

  return (
    <div
      data-ai-workbench-webviewer="true"
      className={inline
        ? 'relative flex h-full min-h-0 flex-col bg-background'
        : 'absolute inset-0 z-50 flex flex-col bg-background'}
    >
      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
        <button
          type="button"
          data-webviewer-back="true"
          disabled={!canGoBack}
          onClick={() => { try { viewRef.current?.goBack(); } catch { /* noop */ } }}
          className={navButtonsClass(canGoBack)}
          title={t('aiWorkbench.webBack')}
        >
          ←
        </button>
        <button
          type="button"
          data-webviewer-forward="true"
          disabled={!canGoForward}
          onClick={() => { try { viewRef.current?.goForward(); } catch { /* noop */ } }}
          className={navButtonsClass(canGoForward)}
          title={t('aiWorkbench.webForward')}
        >
          →
        </button>
        <button
          type="button"
          data-webviewer-reload="true"
          onClick={() => { try { viewRef.current?.reload(); } catch { /* noop */ } }}
          className={navButtonsClass(true)}
          title={t('aiWorkbench.webReload')}
        >
          ↻
        </button>
        <button
          type="button"
          data-webviewer-bookmark-current="true"
          onClick={toggleCurrentBookmark}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border hover:bg-muted"
          title={isCurrentBookmarked ? t('aiWorkbench.unbookmarkCurrent') : t('aiWorkbench.bookmarkCurrent')}
        >
          <Star size={13} className={isCurrentBookmarked ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground'} />
        </button>
        <input
          data-webviewer-url="true"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') navigateTo(url);
          }}
          className="mx-1 h-7 min-w-0 flex-1 rounded-md border border-border bg-muted/40 px-2.5 text-xs outline-none"
          placeholder={t('aiWorkbench.webUrlPlaceholder')}
        />
        <button
          type="button"
          data-webviewer-open-external="true"
          onClick={() => {
            let current = url;
            try { current = viewRef.current?.getURL() || url; } catch { /* not attached */ }
            void (window as unknown as { netcatty?: { openExternal?: (u: string) => Promise<void> } }).netcatty?.openExternal?.(current);
          }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted"
          title={t('aiWorkbench.webOpenExternal')}
        >
          ↗
        </button>
        <button
          type="button"
          data-webviewer-close="true"
          onClick={onClose}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted"
          title={t('smartCard.cancel')}
        >
          <X size={14} />
        </button>
      </div>

      {/* Shared favorite websites strip — same list as ① (WebChatSitesPanel). */}
      <div
        data-webviewer-favorites="true"
        className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/50 px-1.5 py-1"
      >
        {favorites.map((site) => {
          const isActive = (() => {
            try { return url.startsWith(site.url); } catch { return false; }
          })();
          return (
            <span
              key={site.id}
              className="group/f relative inline-flex shrink-0"
              data-webviewer-favorite-site={site.id}
            >
              <button
                type="button"
                className={`cursor-pointer select-none rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                  isActive ? 'bg-primary/[0.12] text-primary' : 'text-muted-foreground/80 hover:bg-muted hover:text-foreground'
                }`}
                onClick={() => navigateTo(site.url)}
                title={site.url}
              >
                {site.name}
              </button>
              <button
                type="button"
                className="absolute -right-0.5 -top-1 hidden h-3 w-3 items-center justify-center rounded-full bg-muted-foreground/60 text-[8px] leading-none text-background group-hover/f:flex"
                title={t('ai.webChatSites.remove')}
                aria-label={t('ai.webChatSites.remove')}
                data-webviewer-remove-favorite={site.id}
                onClick={(e) => { e.stopPropagation(); removeFavoriteWebSite(site.id); }}
              >
                <X size={8} />
              </button>
            </span>
          );
        })}
        <button
          type="button"
          className={`inline-flex shrink-0 items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] transition-colors ${
            adding ? 'text-primary' : 'text-muted-foreground/80 hover:bg-muted hover:text-foreground'
          }`}
          onClick={() => {
            setNewUrl(currentCanonical);
            setAdding((v) => !v);
          }}
          title={t('ai.webChatSites.addSite')}
          aria-label={t('ai.webChatSites.addSite')}
          data-webviewer-add-favorite="true"
        >
          <Plus size={12} />
        </button>
      </div>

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
            onKeyDown={(e) => { if (e.key === 'Enter') submitAddFavorite(); }}
            autoFocus
            data-webviewer-new-favorite-url="true"
          />
          <button
            type="button"
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-accent/15"
            onClick={submitAddFavorite}
          >
            OK
          </button>
        </div>
      )}

      {/* Single guest kept mounted so chat-link clicks navigate via loadURL and keep history. */}
      <webview
        ref={viewRef}
        src={initialUrl}
        partition={WEBCHAT_PARTITION}
        className="min-h-0 flex-1"
        // @ts-expect-error webview attributes are not in React's typings
        allowpopups="true"
      />
      {loading && (
        <div className="absolute inset-x-0 top-11 h-0.5 overflow-hidden">
          <div className="h-full w-1/3 animate-pulse bg-primary/60" />
        </div>
      )}
    </div>
  );
};

export default WebViewerPanel;
