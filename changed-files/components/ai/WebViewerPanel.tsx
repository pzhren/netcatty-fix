import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * 🌐 In-panel web viewer — embedded <webview> with clearly visible
 * back/forward/reload controls (user rule: every embedded web surface ships
 * navigation buttons) plus an editable URL bar. Shared by the AI workbench
 * rail and the editor AI side panel.
 */
export const WebViewerPanel: React.FC<{
  t: Translate;
  initialUrl: string;
  onClose: () => void;
  /** Inline mode renders inside the workbench folder panel tab (no overlay). */
  inline?: boolean;
}> = ({ t, initialUrl, onClose, inline = false }) => {
  const viewRef = useRef<Electron.WebviewTag | null>(null);
  const [url, setUrl] = useState(initialUrl);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loading, setLoading] = useState(false);

  // Electron <webview> DOM events carry their fields directly on the event.
  const syncNavState = () => {
    try {
      setCanGoBack(viewRef.current?.canGoBack() ?? false);
      setCanGoForward(viewRef.current?.canGoForward() ?? false);
    } catch { /* guest not attached yet */ }
  };

  const navButtonsClass = (enabled: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded-md border border-border text-sm ${
      enabled ? 'text-foreground hover:bg-muted' : 'text-muted-foreground/50'
    }`;

  return (
    <div
      data-ai-workbench-webviewer="true"
      className={inline
        ? 'flex h-full min-h-0 flex-col bg-background'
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
        <input
          data-webviewer-url="true"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              const value = url.trim();
              if (!value) return;
              const next = /^[a-z]+:\/\//i.test(value) ? value : `https://${value}`;
              setUrl(next);
              try { viewRef.current?.loadURL(next); } catch { /* not attached */ }
            }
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
          className="flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted"
          title={t('aiWorkbench.webOpenExternal')}
        >
          ↗
        </button>
        <button
          type="button"
          data-webviewer-close="true"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted"
          title={t('smartCard.cancel')}
        >
          <X size={14} />
        </button>
      </div>
      <webview
        key={initialUrl}
        ref={viewRef}
        src={initialUrl}
        className="min-h-0 flex-1"
        // @ts-expect-error webview attributes are not in React's typings
        allowpopups="true"
        onDidNavigate={syncNavState}
        onDidNavigateInPage={syncNavState}
        onDomReady={syncNavState}
        onLoadStart={() => setLoading(true)}
        onLoadEnd={() => { setLoading(false); syncNavState(); }}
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
