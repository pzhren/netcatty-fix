import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useEditorTab } from '../../application/state/editorTabStore';
import { getImageTabLoader } from '../../application/state/imageTabLoaderRegistry';

/**
 * Embedded image viewer tab body — rendered inside the workbench split editor
 * region (the same file/editor area used for Markdown/text files above the
 * terminal), never as a full-application overlay.
 */
export const ImageEditorTabView: React.FC<{
  tabId: string;
  visible: boolean;
  onClose: (tabId: string) => void;
}> = ({ tabId, visible, onClose }) => {
  const { t } = useI18n();
  const tab = useEditorTab(tabId);
  const title = tab?.fileName ?? '';
  const mimeType = tab?.imageMimeType ?? 'application/octet-stream';
  const reloadKey = tab?.reloadKey ?? 0;

  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const urlRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);

  const computeFitZoom = useCallback((natW: number, natH: number) => {
    const el = containerRef.current;
    const cw = el?.clientWidth || 800;
    const ch = el?.clientHeight || 480;
    if (natW <= 0 || natH <= 0) return 1;
    return Math.min(1, (cw - 24) / natW, (ch - 24) / natH);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPan({ x: 0, y: 0 });
    setNaturalSize(null);

    const entry = getImageTabLoader(tabId);
    if (!entry) {
      setError(t('sftp.imageViewer.loadFailed'));
      setLoading(false);
      return undefined;
    }

    entry.loadData()
      .then((buf) => {
        if (cancelled) return;
        const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        const nextUrl = URL.createObjectURL(new Blob([u8 as BlobPart], { type: mimeType }));
        urlRef.current = nextUrl;
        setUrl(nextUrl);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, reloadKey, reloadTick]);

  useEffect(() => {
    if (!visible) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(tabId); }
      else if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(16, +(z * 1.25).toFixed(3)));
      else if (e.key === '-') setZoom((z) => Math.max(0.05, +(z / 1.25).toFixed(3)));
      else if (e.key === '0') {
        setZoom(naturalSize ? computeFitZoom(naturalSize.w, naturalSize.h) : 1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, tabId, onClose, naturalSize, computeFitZoom]);

  if (!tab) return null;

  const fitView = () => {
    setZoom(naturalSize ? computeFitZoom(naturalSize.w, naturalSize.h) : 1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-background"
      data-image-viewer="true"
      style={{ pointerEvents: visible ? 'auto' : 'none', visibility: visible ? 'visible' : 'hidden' }}
    >
      {/* Toolbar */}
      <div className="flex flex-none items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground">
        <span className="min-w-0 flex-1 truncate font-medium" title={title}>🖼️ {title}</span>
        {naturalSize && (
          <span className="shrink-0 text-muted-foreground">{naturalSize.w} × {naturalSize.h}</span>
        )}
        <button
          type="button"
          className="rounded p-1 hover:bg-accent/20"
          title={t('sftp.imageViewer.zoomOut')}
          data-image-viewer-zoom-out="true"
          onClick={() => setZoom((z) => Math.max(0.05, +(z / 1.25).toFixed(3)))}
        >
          <Minus size={14} />
        </button>
        <span className="w-12 text-center tabular-nums" data-image-viewer-zoom-label="true">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent/20"
          title={t('sftp.imageViewer.zoomIn')}
          data-image-viewer-zoom-in="true"
          onClick={() => setZoom((z) => Math.min(16, +(z * 1.25).toFixed(3)))}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent/20"
          title={t('sftp.imageViewer.fitWindow')}
          data-image-viewer-fit="true"
          onClick={fitView}
        >
          <Maximize2 size={14} />
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-1 text-[11px] hover:bg-accent/20"
          title={t('sftp.imageViewer.originalSize')}
          onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
        >
          1:1
        </button>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent/20"
          title={t('common.reset')}
          onClick={fitView}
        >
          <RotateCcw size={14} />
        </button>
        {getImageTabLoader(tabId)?.onOpenExternal && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-accent/20"
            title={t('sftp.imageViewer.openExternal')}
            data-image-viewer-external="true"
            onClick={() => getImageTabLoader(tabId)?.onOpenExternal?.()}
          >
            <ExternalLink size={13} />
            <span className="hidden sm:inline">{t('sftp.imageViewer.openExternal')}</span>
          </button>
        )}
        <button
          type="button"
          className="rounded p-1 hover:bg-accent/20"
          title={t('common.close')}
          data-image-viewer-close="true"
          onClick={() => onClose(tabId)}
        >
          <X size={15} />
        </button>
      </div>

      {/* Canvas */}
      <div
        ref={containerRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/15"
        onWheel={(e) => {
          const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
          setZoom((z) => Math.min(16, Math.max(0.05, +(z * factor).toFixed(3))));
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          dragRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
        }}
        onMouseMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          setPan({ x: d.panX + (e.clientX - d.startX), y: d.panY + (e.clientY - d.startY) });
        }}
        onMouseUp={() => { dragRef.current = null; }}
        onMouseLeave={() => { dragRef.current = null; }}
        onDoubleClick={fitView}
      >
        {loading && <div className="text-sm text-muted-foreground">⏳ {t('sftp.imageViewer.loading')}</div>}
        {error && !loading && (
          <div className="max-w-md rounded-lg border border-border bg-background p-4 text-center text-sm text-destructive">
            <p className="mb-3">{t('sftp.imageViewer.loadFailed')}: {error}</p>
            <button
              type="button"
              className="rounded border border-border bg-muted px-3 py-1.5 text-xs text-foreground hover:bg-accent/20"
              onClick={() => setReloadTick((n) => n + 1)}
            >
              ↻ {t('sftp.imageViewer.retry')}
            </button>
          </div>
        )}
        {url && !loading && (
          <img
            src={url}
            alt={title}
            draggable={false}
            data-image-viewer-img="true"
            onLoad={(e) => {
              const w = e.currentTarget.naturalWidth;
              const h = e.currentTarget.naturalHeight;
              setNaturalSize({ w, h });
              setZoom(computeFitZoom(w, h));
            }}
            className="max-w-none flex-none select-none shadow-lg"
            style={{
              width: naturalSize?.w,
              height: naturalSize?.h,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              cursor: zoom > 1 ? 'grab' : 'default',
            }}
          />
        )}
      </div>
    </div>
  );
};

export default ImageEditorTabView;
