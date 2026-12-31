import type React from 'react';

/** Event dispatched when a chat markdown link is clicked to open in a sidebar viewer. */
export const OPEN_WEB_IN_SIDEBAR_EVENT = 'netcatty:open-web-in-sidebar';

export function extractHttpHrefFromTarget(target: EventTarget | null, boundary: HTMLElement): string | null {
  if (!target || typeof target !== 'object') return null;
  const el = target as { closest?: (sel: string) => HTMLElement | null };
  const anchor = typeof el.closest === 'function' ? el.closest('a[href]') : null;
  if (!anchor || typeof boundary.contains !== 'function' || !boundary.contains(anchor)) return null;
  const raw = anchor.getAttribute('href') ?? '';
  const propHref = (anchor as unknown as { href?: string }).href;
  const resolved = /^https?:\/\//i.test(raw) ? raw : (propHref ?? raw);
  if (!/^https?:\/\//i.test(resolved)) return null;
  return resolved;
}

/**
 * Capture-phase click handler wrapping Streamdown markdown. Opens http(s)
 * links in the AI workbench right sidebar when clicked inside workbench;
 * otherwise falls back to system external browser so links never go dead.
 */
export function handleMarkdownLinkClickCapture(event: React.MouseEvent<HTMLElement>): void {
  const boundary = event.currentTarget;
  const url = extractHttpHrefFromTarget(event.target, boundary);
  if (!url) return;

  // Prevent Streamdown link-safety modal / target=_blank popup from firing.
  event.preventDefault();
  event.stopPropagation();

  const insideWorkbench = Boolean(boundary.closest('[data-ai-workbench-page]'));
  const custom = new CustomEvent<{ url: string; insideWorkbench: boolean }>(OPEN_WEB_IN_SIDEBAR_EVENT, {
    detail: { url, insideWorkbench },
    cancelable: true,
  });
  const notHandled = window.dispatchEvent(custom);
  if (!notHandled) return; // A workbench listener called event.preventDefault().

  const bridge = (window as unknown as {
    netcatty?: { openExternal?: (u: string) => Promise<void> };
  }).netcatty;
  if (bridge?.openExternal) {
    void bridge.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
