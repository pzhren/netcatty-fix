import React, { useEffect, useMemo, useState } from 'react';
import { Maximize2, ExternalLink, X } from 'lucide-react';
import { extractLoopbackUrls } from '../../domain/localArtifactLinks';

interface ArtifactPayload {
  sourceUrl?: string;
  kind?: 'image' | 'html';
  mimeType?: string;
  dataUrl?: string;
  html?: string;
  error?: string;
}

interface BridgeLike {
  monitorEnsureLocalArtifact?: (url: string) => Promise<ArtifactPayload>;
  openExternal?: (url: string) => Promise<void>;
}

const getBridge = (): BridgeLike | undefined =>
  (window as unknown as { netcatty?: BridgeLike }).netcatty;

// Cache promises per URL in module scope so re-mounting message bubbles never
// repeats work (main process also dedupes and reads from disk cache).
const payloadCache = new Map<string, Promise<ArtifactPayload>>();

function fetchPayload(url: string): Promise<ArtifactPayload> {
  const existing = payloadCache.get(url);
  if (existing) return existing;
  const bridge = getBridge();
  if (!bridge?.monitorEnsureLocalArtifact) {
    return Promise.resolve({ error: 'bridge unavailable' });
  }
  const p = bridge.monitorEnsureLocalArtifact(url)
    .then((res) => {
      if (res?.error) payloadCache.delete(url); // don't cache failures forever
      return res;
    })
    .catch((err): ArtifactPayload => {
      payloadCache.delete(url);
      return { error: String(err?.message || err) };
    });
  payloadCache.set(url, p);
  return p;
}

/**
 * Renders images/pages referenced by loopback URLs (e.g. Magpie
 * http://127.0.0.1:3425/a/...) directly inside the assistant chat bubble.
 * Content is cached on PC disk by main process so it survives link expiry and
 * also shows up on phone monitoring.
 */
export const LocalArtifactCards: React.FC<{ content: string; isStreaming?: boolean }> = ({
  content,
  isStreaming = false,
}) => {
  const urls = useMemo(
    () => (isStreaming ? [] : extractLoopbackUrls(content).slice(0, 4)),
    [content, isStreaming],
  );
  const urlsKey = urls.join('|');
  const [payloads, setPayloads] = useState<Record<string, ArtifactPayload>>({});
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!urls.length) { setPayloads({}); return undefined; }
    let cancelled = false;
    void Promise.all(urls.map((u) => fetchPayload(u).then((p) => [u, p] as const))).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, ArtifactPayload> = {};
      for (const [u, p] of pairs) next[u] = p;
      setPayloads(next);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlsKey]);

  useEffect(() => {
    if (!previewUrl) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreviewUrl(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewUrl]);

  const valid = urls.filter((u) => {
    const p = payloads[u];
    return Boolean(p && !p.error && ((p.kind === 'image' && p.dataUrl) || (p.kind === 'html' && p.html)));
  });
  if (!valid.length) return null;

  const openExternal = (u: string) => {
    void getBridge()?.openExternal?.(u);
  };

  const renderBody = (p: ArtifactPayload, large = false) =>
    p.kind === 'image' && p.dataUrl ? (
      <img
        src={p.dataUrl}
        alt="生成的图片"
        className={`block w-full rounded-lg bg-white object-contain ${large ? 'max-h-[86vh]' : 'max-h-[440px] cursor-zoom-in'}`}
        onClick={large ? undefined : () => setPreviewUrl(p.sourceUrl ?? null)}
        data-local-artifact-img="true"
      />
    ) : p.html ? (
      <iframe
        title="生成图页面预览"
        srcDoc={p.html}
        // allow-scripts WITHOUT allow-same-origin keeps local HTML isolated from app origin.
        sandbox="allow-scripts"
        className={`w-full rounded-lg border border-border/40 bg-white ${large ? 'h-[82vh]' : 'h-[340px]'}`}
      />
    ) : null;

  return (
    <>
      <div className="mt-2 flex flex-col gap-2" data-local-artifact-cards="true">
        {valid.map((u) => {
          const p = payloads[u];
          return (
            <div
              key={u}
              className="overflow-hidden rounded-xl border border-border/50 bg-muted/20 p-1.5"
              data-local-artifact-card="true"
            >
              {renderBody(p)}
              <div className="mt-1 flex items-center justify-between px-1 text-[10.5px] text-muted-foreground">
                <span>已内嵌到对话（本地已缓存，手机端也能看）</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewUrl(u)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent/20 hover:text-foreground cursor-pointer"
                  >
                    <Maximize2 size={11} />
                    <span>放大</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openExternal(u)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent/20 hover:text-foreground cursor-pointer"
                    title={u}
                  >
                    <ExternalLink size={11} />
                    <span>原链接</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {previewUrl && payloads[previewUrl] && (
        <div
          className="fixed inset-0 z-[1200] flex flex-col items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setPreviewUrl(null)}
          data-local-artifact-modal="true"
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-5xl flex-col rounded-xl bg-background p-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="truncate text-xs text-muted-foreground">{previewUrl}</span>
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            {renderBody(payloads[previewUrl], true)}
          </div>
        </div>
      )}
    </>
  );
};

export default LocalArtifactCards;
