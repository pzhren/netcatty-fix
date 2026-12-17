import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, ExternalLink } from 'lucide-react';
import { openOfficePreview } from '../../application/state/officePreviewStore';
import {
  readPptxDocument,
  type PptxArchive,
  type PptxDocument,
  type PptxShape,
  type PptxSlide,
  type PptxTextBody,
} from './pptxLayout';

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * 📊 In-panel document preview.
 *  - docx  → mammoth (→ HTML)
 *  - xls/xlsx/csv → SheetJS (→ per-sheet HTML tables)
 *  - ppt/pptx → real slide layout (positions/colors/text/images) + outline fallback
 *  - pdf   → Chromium built-in viewer in a data-URL iframe
 *  - md    → marked (→ styled HTML), html → sandboxed iframe with back/forward
 *  - text  → monospace <pre>
 * Multiple files stay open as tabs (see `OfficePreviewHost`).
 */

export type OfficePreviewKind = 'docx' | 'sheet' | 'slides' | 'pdf' | 'markdown' | 'html' | 'text' | 'legacyOffice' | 'unsupported';

const TEXT_EXTS = ['txt', 'log', 'json', 'ts', 'tsx', 'js', 'jsx', 'py', 'css', 'scss', 'yaml', 'yml', 'xml', 'ini', 'sh', 'sql', 'toml'];

export function officePreviewKindOf(name: string): OfficePreviewKind {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'docx') return 'docx';
  if (ext === 'doc' || ext === 'ppt') return 'legacyOffice';
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'tsv' || ext === 'et') return 'sheet';
  if (ext === 'pptx') return 'slides';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (TEXT_EXTS.includes(ext)) return 'text';
  return 'unsupported';
}

export function officePreviewIconOf(name: string): string {
  const kind = officePreviewKindOf(name);
  if (kind === 'slides') return '📽️';
  if (kind === 'sheet') return '📊';
  if (kind === 'markdown') return '📝';
  if (kind === 'pdf') return '📕';
  if (kind === 'docx') return '📘';
  if (kind === 'html') return '🌐';
  if (kind === 'legacyOffice') return name.toLowerCase().endsWith('.ppt') ? '📽️' : '📄';
  return '📄';
}

const MAX_PREVIEW_BYTES = 60 * 1024 * 1024;

interface SheetData {
  name: string;
  html: string;
}

interface SlideData {
  index: number;
  /** Paragraphs, in document order. `level` mirrors lstStyle titles/bullets. */
  paragraphs: { text: string; level: number; isTitle: boolean }[];
}

/** Outline fallback: `<a:t>` runs out of each slide, keeping paragraph levels. */
function parseSlideXml(xml: string, index: number): SlideData {
  const paragraphs: SlideData['paragraphs'] = [];
  const paraRe = /<a:p>([\s\S]*?)<\/a:p>/g;
  let paraMatch: RegExpExecArray | null;
  while ((paraMatch = paraRe.exec(xml))) {
    const body = paraMatch[1];
    const runs = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) =>
      m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'),
    );
    const text = runs.join('').trim();
    if (!text) continue;
    const lvlMatch = /<a:pPr[^>]*\blvl="(\d+)"/.exec(body);
    const level = lvlMatch ? Math.min(3, Number(lvlMatch[1])) : 0;
    const isTitle = /<p:ph[^>]*type="(?:title|ctrTitle)"/.test(xml.slice(0, 2000)) && paragraphs.length === 0;
    paragraphs.push({ text, level, isTitle });
  }
  return { index, paragraphs };
}

/* ------------------------------------------------------- PPTX slide view -- */

function safeFont(family?: string): string | undefined {
  if (!family || family.startsWith('+')) return undefined;
  return family.replace(/["']/g, '');
}

const PptxText: React.FC<{ body: PptxTextBody }> = ({ body }) => {
  const hasText = body.paragraphs.some((p) => p.runs.length > 0);
  if (!hasText) return null;
  const justify = body.anchor === 'middle' ? 'center' : body.anchor === 'bottom' ? 'flex-end' : 'flex-start';
  return (
    <div
      style={{
        width: '100%', height: '100%', boxSizing: 'border-box',
        paddingLeft: body.insets.left, paddingRight: body.insets.right,
        paddingTop: body.insets.top, paddingBottom: body.insets.bottom,
        display: 'flex', flexDirection: 'column', justifyContent: justify,
        overflow: body.wrap ? 'hidden' : 'visible',
      }}
    >
      {body.paragraphs.map((paragraph, pIndex) => (
        <div
          key={pIndex}
          style={{
            textAlign: paragraph.align,
            marginLeft: paragraph.marginLeftPx,
            textIndent: paragraph.indentPx,
            marginTop: paragraph.spaceBeforePx,
            marginBottom: paragraph.spaceAfterPx,
            lineHeight: paragraph.lineHeight ?? 1.2,
            whiteSpace: body.wrap ? 'pre-wrap' : 'pre',
            wordBreak: body.wrap ? 'break-word' : 'normal',
          }}
        >
          {paragraph.bullet && <span style={{ marginRight: 4 }}>{paragraph.bullet}</span>}
          {paragraph.runs.map((run, rIndex) => (
            <span
              key={rIndex}
              style={{
                fontSize: Math.max(6, run.sizePx * body.fontScale),
                fontWeight: run.bold ? 700 : 400,
                fontStyle: run.italic ? 'italic' : 'normal',
                textDecoration: run.underline ? 'underline' : undefined,
                color: run.color,
                fontFamily: safeFont(run.fontFamily),
                letterSpacing: run.letterSpacingPx,
              }}
            >
              {run.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
};

const PptxShapeView: React.FC<{ shape: PptxShape; z: number }> = ({ shape, z }) => {
  const { box } = shape;
  const base: React.CSSProperties = {
    position: 'absolute',
    left: box.x, top: box.y,
    width: Math.max(0, box.w), height: Math.max(0, box.h),
    transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
    transformOrigin: 'center center',
    zIndex: z,
  };
  if (shape.kind === 'image') {
    return <img src={shape.src} alt="" draggable={false} style={{ ...base, objectFit: 'fill' }} />;
  }
  const stroke = shape.stroke;
  return (
    <div
      style={{
        ...base,
        boxSizing: 'border-box',
        background: shape.fill,
        border: stroke ? `${stroke.widthPx}px ${stroke.dashed ? 'dashed' : 'solid'} ${stroke.color}` : undefined,
        borderRadius: shape.radiusPx,
        overflow: shape.text && shape.text.wrap === false ? 'visible' : 'hidden',
      }}
    >
      {shape.text && <PptxText body={shape.text} />}
    </div>
  );
};

/** One 16:9 slide, scaled to the panel width while keeping EMU-accurate layout. */
const PptxSlideCanvas: React.FC<{ slide: PptxSlide }> = ({ slide }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => {
      const available = Math.max(120, el.clientWidth - 8);
      setScale(Math.max(0.08, Math.min(1, available / slide.width)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [slide.width]);
  return (
    <div ref={wrapRef} className="w-full" data-ai-office-preview-slide={slide.index}>
      <div
        data-ai-office-preview-slide-page={slide.index}
        style={{
          width: slide.width * scale,
          height: slide.height * scale,
          position: 'relative',
          overflow: 'hidden',
          background: slide.background,
          border: '1px solid rgba(128,128,128,0.35)',
          borderRadius: 8,
          boxShadow: '0 8px 26px rgba(0,0,0,0.14)',
          margin: '0 auto',
        }}
      >
        <div
          style={{
            position: 'absolute',
            width: slide.width,
            height: slide.height,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {slide.shapes.map((shape, index) => (
            <PptxShapeView key={`${slide.index}-${index}`} shape={shape} z={index + 1} />
          ))}
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------ tab strip -- */

export interface OfficePreviewTab { path: string; name: string }

export const OfficePreviewTabBar: React.FC<{
  t: Translate;
  tabs: OfficePreviewTab[];
  activePath: string;
  onSelect: (path: string) => void;
  onCloseTab: (path: string) => void;
}> = ({ t, tabs, activePath, onSelect, onCloseTab }) => (
  <div
    className="flex shrink-0 items-stretch gap-1 overflow-x-auto border-b border-border bg-muted/40 px-1.5 py-1"
    data-ai-office-preview-tabs="true"
  >
    {tabs.map((tab) => {
      const active = tab.path === activePath;
      return (
        <div
          key={tab.path}
          className={`group flex max-w-[190px] shrink-0 items-center gap-1 rounded-t-md border px-2 py-1 text-[11px] ${
            active
              ? 'border-border border-b-transparent bg-background font-semibold text-foreground shadow-sm'
              : 'border-transparent text-muted-foreground hover:bg-muted'
          }`}
          data-ai-office-preview-tab={tab.path}
          data-ai-office-preview-tab-active={active ? 'true' : 'false'}
        >
          <button
            type="button"
            className="flex min-w-0 items-center gap-1"
            onClick={() => onSelect(tab.path)}
            title={tab.name}
          >
            <span className="shrink-0">{officePreviewIconOf(tab.name)}</span>
            <span className="truncate">{tab.name}</span>
          </button>
          <button
            type="button"
            className="shrink-0 rounded px-1 text-[13px] leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t('aiWorkbench.previewCloseTab')}
            aria-label={t('aiWorkbench.previewCloseTab')}
            onClick={() => onCloseTab(tab.path)}
            data-ai-office-preview-tab-close={tab.path}
          >
            ×
          </button>
        </div>
      );
    })}
  </div>
);

/* --------------------------------------------------------------- panel -- */

export const OfficePreviewPanel: React.FC<{
  t: Translate;
  file: { path: string; name: string };
  /** Open with the system app (fallback for unsupported types). */
  onOpenSystem?: (path: string) => void;
  /** Closes the whole preview host (all tabs). */
  onClose: () => void;
}> = ({ t, file, onOpenSystem, onClose }) => {
  const kind = useMemo(() => officePreviewKindOf(file.name), [file.name]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [docHtml, setDocHtml] = useState('');
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [slides, setSlides] = useState<SlideData[]>([]);
  const [pptx, setPptx] = useState<PptxDocument | null>(null);
  const [slideMode, setSlideMode] = useState<'visual' | 'outline'>('visual');
  const [activeSlide, setActiveSlide] = useState(0);
  const [pdfUrl, setPdfUrl] = useState('');
  const [mdHtml, setMdHtml] = useState('');
  const [htmlSrcDoc, setHtmlSrcDoc] = useState('');
  const [textContent, setTextContent] = useState('');
  const [nav, setNav] = useState({ back: false, forward: false });
  const htmlFrameRef = useRef<HTMLIFrameElement>(null);
  const forwardDepthRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      setDocHtml('');
      setSheets([]);
      setSlides([]);
      setPptx(null);
      setSlideMode('visual');
      setActiveSlide(0);
      setPdfUrl('');
      setMdHtml('');
      setHtmlSrcDoc('');
      setTextContent('');
      setActiveSheet(0);
      forwardDepthRef.current = 0;
      setNav({ back: false, forward: false });
      try {
        const bridge = (window as unknown as {
          netcatty?: {
            readLocalFile?: (path: string, options?: { maxBytes?: number }) => Promise<Uint8Array | string>;
          };
        }).netcatty;
        if (!bridge?.readLocalFile) {
          throw new Error(t('aiWorkbench.docOpenUnavailable'));
        }
        const readBinary = async (): Promise<Uint8Array> => {
          const buf = await bridge.readLocalFile!(file.path, { maxBytes: MAX_PREVIEW_BYTES });
          if (typeof buf === 'string') throw new Error(t('aiWorkbench.docOpenFailed', { error: 'binary read failed' }));
          return new Uint8Array(buf);
        };
        const readText = async (maxBytes = 4 * 1024 * 1024): Promise<string> => {
          const content = await bridge.readLocalFile!(file.path, { maxBytes });
          return typeof content === 'string' ? content : new TextDecoder().decode(content);
        };
        if (kind === 'pdf') {
          const bytes = await readBinary();
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          if (!cancelled) setPdfUrl(`data:application/pdf;base64,${btoa(binary)}`);
          return;
        }
        if (kind === 'docx') {
          const mod = await import('mammoth');
          const mammoth = (mod as { default?: typeof import('mammoth') }).default ?? mod;
          const bytes = await readBinary();
          // mammoth's browser build requires a real ArrayBuffer (not a Buffer).
          const arrayBuffer = new ArrayBuffer(bytes.byteLength);
          new Uint8Array(arrayBuffer).set(bytes);
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (!cancelled) setDocHtml(result.value || `<p>${t('aiWorkbench.previewEmpty')}</p>`);
          return;
        }
        if (kind === 'sheet') {
          const mod = await import('xlsx');
          const XLSX = ((mod as { default?: typeof import('xlsx') }).default ?? mod) as typeof import('xlsx');
          const bytes = await readBinary();
          const wb = XLSX.read(bytes, { type: 'array' });
          const rendered: SheetData[] = wb.SheetNames.map((name) => ({
            name,
            html: XLSX.utils.sheet_to_html(wb.Sheets[name]),
          }));
          if (!cancelled) setSheets(rendered);
          return;
        }
        if (kind === 'slides') {
          const mod = await import('jszip');
          const JSZip = ((mod as { default?: typeof import('jszip') }).default ?? mod) as typeof import('jszip');
          const bytes = await readBinary();
          const zip = await JSZip.loadAsync(bytes);
          const slidePaths = Object.keys(zip.files)
            .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
            .sort((a, b) => {
              const na = Number(/slide(\d+)\.xml$/.exec(a)?.[1] ?? 0);
              const nb = Number(/slide(\d+)\.xml$/.exec(b)?.[1] ?? 0);
              return na - nb;
            });
          const outline: SlideData[] = [];
          for (let i = 0; i < slidePaths.length; i++) {
            const xml = await zip.files[slidePaths[i]].async('string');
            outline.push(parseSlideXml(xml, i + 1));
          }
          const archive: PptxArchive = {
            entries: () => Object.keys(zip.files),
            text: async (p) => zip.file(p).async('string'),
            base64: async (p) => zip.file(p).async('base64'),
          };
          const layout = await readPptxDocument(archive);
          if (!cancelled) {
            setSlides(outline);
            setPptx(layout);
            if (!layout.slides.length) setSlideMode('outline');
          }
          return;
        }
        if (kind === 'markdown') {
          const mod = await import('marked');
          const marked = (mod as { marked?: { parse: (src: string, opts?: unknown) => string } }).marked ?? mod;
          const source = await readText();
          const html = (marked as { parse: (src: string, opts?: unknown) => string }).parse(source, {
            gfm: true,
            breaks: false,
          });
          if (!cancelled) setMdHtml(html || `<p>${t('aiWorkbench.previewEmpty')}</p>`);
          return;
        }
        if (kind === 'html') {
          // `srcdoc` inherits the app origin, unlike a blob: URL iframe (which
          // Chromium treats as cross-origin even with allow-same-origin). That
          // makes contentWindow.history reachable for back/forward controls.
          // Scripts stay blocked because `allow-scripts` is NOT granted.
          if (!cancelled) setHtmlSrcDoc(await readText());
          return;
        }
        if (kind === 'text') {
          if (!cancelled) setTextContent(await readText());
          return;
        }
        if (kind === 'legacyOffice') {
          // Old binary .doc/.ppt cannot be parsed in the renderer; surface a
          // friendly in-panel notice with a "open with system app" action.
          return;
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [file.path, kind, t]);

  const openSystem = useCallback(() => {
    onOpenSystem?.(file.path);
  }, [onOpenSystem, file.path]);

  const syncNav = useCallback(() => {
    const win = htmlFrameRef.current?.contentWindow;
    if (!win) return;
    let length = 1;
    try { length = win.history.length || 1; } catch { /* cross-origin */ }
    setNav({ back: length > 1, forward: forwardDepthRef.current > 0 });
  }, []);

  // Hash/link navigation inside the sandboxed iframe does not always fire
  // `onLoad`, so poll the navigation state while an HTML preview is open.
  useEffect(() => {
    if (!htmlSrcDoc) return undefined;
    const timer = window.setInterval(syncNav, 400);
    return () => window.clearInterval(timer);
  }, [htmlSrcDoc, syncNav]);

  const goNav = useCallback((delta: -1 | 1) => {
    const win = htmlFrameRef.current?.contentWindow;
    if (!win) return;
    if (delta < 0 && nav.back) {
      try { win.history.back(); } catch { return; }
      forwardDepthRef.current += 1;
      setNav((prev) => ({ ...prev, forward: true }));
    } else if (delta > 0 && nav.forward && forwardDepthRef.current > 0) {
      try { win.history.forward(); } catch { return; }
      forwardDepthRef.current -= 1;
      setNav((prev) => ({ ...prev, forward: forwardDepthRef.current > 0 }));
    }
  }, [nav.back, nav.forward]);

  const slideCount = pptx?.slides.length ?? slides.length;
  const effectiveSlideMode = pptx?.slides.length ? slideMode : 'outline';
  const activeSlideData = pptx?.slides[Math.min(activeSlide, Math.max(0, slideCount - 1))];

  const icon = officePreviewIconOf(file.name);

  return (
    <div data-ai-office-preview="true" data-ai-office-preview-kind={kind} className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-2 py-1.5">
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold" title={file.name}>{file.name}</span>
        {kind === 'slides' && !loading && (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground" data-ai-office-preview-slide-count>
            {t('aiWorkbench.previewSlideCount', { n: String(slideCount) })}
          </span>
        )}
        {kind === 'html' && !loading && (
          <div className="flex shrink-0 items-center gap-1" data-ai-office-preview-nav="true">
            <button
              type="button"
              onClick={() => goNav(-1)}
              disabled={!nav.back}
              title={t('aiWorkbench.webBack')}
              className="inline-flex items-center gap-0.5 rounded-md border border-border px-1.5 py-1 text-[10px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:border-muted-foreground/40 disabled:bg-muted/40 disabled:text-muted-foreground"
              data-ai-office-preview-nav-back="true"
            >
              ⬅️ {t('aiWorkbench.webBack')}
            </button>
            <button
              type="button"
              onClick={() => goNav(1)}
              disabled={!nav.forward}
              title={t('aiWorkbench.webForward')}
              className="inline-flex items-center gap-0.5 rounded-md border border-border px-1.5 py-1 text-[10px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:border-muted-foreground/40 disabled:bg-muted/40 disabled:text-muted-foreground"
              data-ai-office-preview-nav-forward="true"
            >
              ➡️ {t('aiWorkbench.webForward')}
            </button>
          </div>
        )}
        {onOpenSystem && (
          <button
            type="button"
            onClick={openSystem}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
            data-ai-office-preview-system="true"
          >
            <ExternalLink size={11} />
            {t('aiWorkbench.previewOpenSystem')}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted"
          title={t('aiWorkbench.previewCloseAll')}
          aria-label={t('aiWorkbench.previewCloseAll')}
          data-ai-office-preview-close="true"
        >
          <X size={14} />
        </button>
      </div>

      {!loading && !error && kind === 'slides' && (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-2 py-1.5" data-ai-office-preview-slide-toolbar="true">
            <div className="inline-flex shrink-0 rounded-md border border-border p-0.5">
              <button
                type="button"
                onClick={() => setSlideMode('visual')}
                className={`rounded px-2 py-0.5 text-[11px] ${effectiveSlideMode === 'visual' ? 'bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:bg-muted'}`}
                data-ai-office-preview-mode-visual="true"
              >
                👁️ {t('aiWorkbench.previewVisualView')}
              </button>
              <button
                type="button"
                onClick={() => setSlideMode('outline')}
                className={`rounded px-2 py-0.5 text-[11px] ${effectiveSlideMode === 'outline' ? 'bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:bg-muted'}`}
                data-ai-office-preview-mode-outline="true"
              >
                📝 {t('aiWorkbench.previewOutlineView')}
              </button>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveSlide((i) => Math.max(0, i - 1))}
                disabled={activeSlide <= 0 || effectiveSlideMode !== 'visual'}
                className="rounded-md border border-border px-1.5 py-1 text-[10px] hover:bg-muted disabled:cursor-not-allowed disabled:border-muted-foreground/40 disabled:bg-muted/40 disabled:text-muted-foreground"
                title={t('aiWorkbench.previewPrevSlide')}
                data-ai-office-preview-prev-slide="true"
              >
                ⬅️ {t('aiWorkbench.previewPrevSlide')}
              </button>
              <span className="min-w-[42px] text-center text-[11px] tabular-nums text-muted-foreground" data-ai-office-preview-slide-position="true">
                {Math.min(activeSlide + 1, slideCount)} / {slideCount}
              </span>
              <button
                type="button"
                onClick={() => setActiveSlide((i) => Math.min(slideCount - 1, i + 1))}
                disabled={activeSlide >= slideCount - 1 || effectiveSlideMode !== 'visual'}
                className="rounded-md border border-border px-1.5 py-1 text-[10px] hover:bg-muted disabled:cursor-not-allowed disabled:border-muted-foreground/40 disabled:bg-muted/40 disabled:text-muted-foreground"
                title={t('aiWorkbench.previewNextSlide')}
                data-ai-office-preview-next-slide="true"
              >
                ➡️ {t('aiWorkbench.previewNextSlide')}
              </button>
            </div>
          </div>
          {slideCount > 1 && effectiveSlideMode === 'visual' && (
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1" data-ai-office-preview-slide-tabs="true">
              {Array.from({ length: slideCount }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => setActiveSlide(index)}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] ${
                    index === activeSlide
                      ? 'border-primary/40 bg-primary/10 font-semibold text-primary'
                      : 'border-border text-muted-foreground hover:bg-muted'
                  }`}
                  data-ai-office-preview-slide-tab={index + 1}
                >
                  📄 {index + 1}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-background" data-ai-office-preview-body="true">
        {loading && <div className="p-4 text-xs text-muted-foreground">{t('aiWorkbench.previewLoading')}</div>}
        {!loading && error && (
          <div className="p-4 text-xs text-red-500" data-ai-office-preview-error="true">{error}</div>
        )}
        {!loading && !error && kind === 'docx' && (
          <div
            className="mx-auto max-w-3xl px-4 py-3 text-[13px] leading-relaxed [&_h1]:mt-3 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-bold [&_h2]:mt-3 [&_h2]:mb-2 [&_h2]:text-sm [&_h2]:font-bold [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-[13px] [&_h3]:font-semibold [&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-1.5 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-1.5 [&_th]:py-1 [&_img]:max-w-full"
            data-ai-office-preview-docx="true"
            dangerouslySetInnerHTML={{ __html: docHtml }}
          />
        )}
        {!loading && !error && kind === 'markdown' && (
          <div
            className="mx-auto max-w-3xl px-4 py-3 text-[13px] leading-relaxed [&_h1]:mt-3 [&_h1]:mb-2 [&_h1]:border-b [&_h1]:border-border [&_h1]:pb-1 [&_h1]:text-base [&_h1]:font-bold [&_h2]:mt-3 [&_h2]:mb-2 [&_h2]:text-sm [&_h2]:font-bold [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-[13px] [&_h3]:font-semibold [&_p]:my-1.5 [&_a]:text-primary [&_a]:underline [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11px] [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:text-[11px] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-1.5 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-1.5 [&_th]:py-1 [&_th]:text-left [&_img]:max-w-full [&_hr]:my-3 [&_hr]:border-border"
            data-ai-office-preview-markdown="true"
            dangerouslySetInnerHTML={{ __html: mdHtml }}
          />
        )}
        {!loading && !error && kind === 'sheet' && (
          <div className="flex min-h-0 flex-1 flex-col">
            {sheets.length > 1 && (
              <div className="flex shrink-0 flex-wrap gap-1 border-b border-border px-2 py-1" data-ai-office-preview-sheets="true">
                {sheets.map((sheet, index) => (
                  <button
                    key={sheet.name}
                    type="button"
                    onClick={() => setActiveSheet(index)}
                    className={`rounded px-2 py-0.5 text-[11px] ${index === activeSheet ? 'bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:bg-muted'}`}
                  >
                    {sheet.name}
                  </button>
                ))}
              </div>
            )}
            <div
              className="flex-1 overflow-auto px-2 py-2 text-[11px] [&_table]:border-collapse [&_table]:text-[11px] [&_td]:border [&_td]:border-border/60 [&_td]:px-1.5 [&_td]:py-0.5 [&_tr:first-child]:bg-muted/60 [&_tr:first-child]:font-medium"
              data-ai-office-preview-sheet-body="true"
              dangerouslySetInnerHTML={{ __html: sheets[activeSheet]?.html || '' }}
            />
          </div>
        )}
        {!loading && !error && kind === 'slides' && (
          <div className="min-h-0" data-ai-office-preview-slides="true">
            {effectiveSlideMode === 'visual' && activeSlideData ? (
              <div className="p-3">
                {pptx?.warnings.length ? (
                  <div className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300" data-ai-office-preview-slide-warning="true">
                    ⚠️ {pptx.warnings.join('；')}
                  </div>
                ) : null}
                <PptxSlideCanvas slide={activeSlideData} />
              </div>
            ) : (
              <div className="flex flex-col gap-2 px-2 py-2">
                {!pptx?.slides.length && (
                  <div className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground" data-ai-office-preview-visual-fallback="true">
                    ⚠️ {t('aiWorkbench.previewVisualFallback')}
                  </div>
                )}
                {slides.length === 0 && (
                  <div className="p-4 text-xs text-muted-foreground">{t('aiWorkbench.previewEmpty')}</div>
                )}
                {slides.map((slide) => (
                  <div
                    key={slide.index}
                    className="rounded-md border border-border bg-card px-3 py-2"
                    data-ai-office-preview-slide={slide.index}
                  >
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span className="rounded bg-muted px-1 py-0.5 font-mono">{slide.index}</span>
                    </div>
                    {slide.paragraphs.length === 0 && (
                      <div className="text-[11px] italic text-muted-foreground">{t('aiWorkbench.previewSlideNoText')}</div>
                    )}
                    {slide.paragraphs.map((para, paraIndex) => (
                      <div
                        key={paraIndex}
                        className={
                          para.isTitle
                            ? 'my-0.5 text-[13px] font-bold text-foreground'
                            : para.level === 0
                              ? 'my-0.5 text-[12px] text-foreground'
                              : 'my-0.5 text-[11.5px] text-muted-foreground'
                        }
                        style={{ paddingLeft: `${para.level * 12}px` }}
                      >
                        {para.level > 0 ? '• ' : ''}{para.text}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {!loading && !error && kind === 'pdf' && pdfUrl && (
          <iframe src={pdfUrl} className="h-full w-full" title={file.name} data-ai-office-preview-pdf="true" />
        )}
        {!loading && !error && kind === 'html' && htmlSrcDoc && (
          <iframe
            ref={htmlFrameRef}
            srcDoc={htmlSrcDoc}
            onLoad={syncNav}
            className="h-full w-full bg-white"
            title={file.name}
            sandbox="allow-same-origin"
            data-ai-office-preview-html="true"
          />
        )}
        {!loading && !error && kind === 'text' && (
          <pre className="whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-relaxed" data-ai-office-preview-text="true">{textContent}</pre>
        )}
        {!loading && !error && kind === 'unsupported' && (
          <div className="p-4 text-xs text-muted-foreground" data-ai-office-preview-unsupported="true">
            {t('aiWorkbench.previewUnsupported')}
          </div>
        )}
        {!loading && !error && kind === 'legacyOffice' && (
          <div className="flex flex-col items-start gap-2 p-4 text-xs text-muted-foreground" data-ai-office-preview-legacy="true">
            <span>{t('aiWorkbench.previewLegacyFormat')}</span>
            {onOpenSystem && (
              <button
                type="button"
                onClick={openSystem}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted"
              >
                <ExternalLink size={11} />
                {t('aiWorkbench.previewOpenSystem')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default OfficePreviewPanel;

/**
 * Bridge for `netcatty:office-preview` events.
 *
 * 2026-12-07: the preview used to portal to <body> as a `fixed` z-100 overlay
 * aligned to the terminal side panel, which covered the AI workbench composer.
 * It is now a headless event bridge: opening a file writes to the shared
 * `officePreviewStore`, and the AI workbench folder panel renders the tabs
 * inline (alongside "工作文件夹" / 🌐 browser) so the input box stays visible.
 *
 * Kept mounted once at the app shell so previews can be requested from any view.
 */
export const OfficePreviewHost: React.FC<{ t: Translate }> = () => {
  useEffect(() => {
    const w = window as unknown as {
      __netcattyOfficePreviewReady?: boolean;
      __netcattyOfficePreviewPending?: { path: string; name: string } | null;
    };
    w.__netcattyOfficePreviewReady = true;
    if (w.__netcattyOfficePreviewPending?.path) {
      openOfficePreview(w.__netcattyOfficePreviewPending.path, w.__netcattyOfficePreviewPending.name);
      w.__netcattyOfficePreviewPending = null;
    }
    const onPreview = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; name?: string }>).detail;
      if (typeof detail?.path === 'string' && typeof detail?.name === 'string') {
        openOfficePreview(detail.path, detail.name);
        w.__netcattyOfficePreviewPending = null;
      }
    };
    window.addEventListener('netcatty:office-preview', onPreview);
    return () => {
      window.removeEventListener('netcatty:office-preview', onPreview);
      w.__netcattyOfficePreviewReady = false;
    };
  }, []);

  return null;
};

/**
 * Inline preview panel used by the AI workbench folder panel sidebar. Unlike
 * the old overlay host this participates in normal flex layout (no `fixed`,
 * no z-index), so it never covers the composer.
 */
export const OfficePreviewInline: React.FC<{
  t: Translate;
  file: { path: string; name: string };
  onClose: () => void;
}> = ({ t, file, onClose }) => (
  <OfficePreviewPanel
    key={file.path}
    t={t}
    file={file}
    onOpenSystem={(targetPath) => {
      const bridge = (window as unknown as {
        netcatty?: { openPath?: (p: string) => Promise<{ error?: string }> };
      }).netcatty;
      void bridge?.openPath?.(targetPath).catch((err) => {
        console.warn('[OfficePreview] openPath failed', err);
      });
    }}
    onClose={onClose}
  />
);
