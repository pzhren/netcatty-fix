/**
 * Pure loopback URL helpers for chat inline artifact cards (no Node deps so
 * renderer can import safely). Kept in sync with monitorLocalArtifactCache.cjs.
 */

export function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:') return false;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch {
    return false;
  }
}

export function normalizeLoopbackUrl(raw: string): string {
  const u = new URL(raw);
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  return u.toString();
}

export function extractLoopbackUrls(text: string, max = 12): string[] {
  if (typeof text !== 'string' || !text) return [];
  const out: string[] = [];
  const re = /https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}(?:\/[^\s<>"'`\]]*)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let raw = m[0].replace(/[，。；、,;：:]+$/g, '');
    while (/[)\]]/.test(raw.slice(-1))) {
      const close = raw.slice(-1);
      const open = close === ')' ? '(' : '[';
      const openCount = raw.split(open).length - 1;
      const closeCount = raw.split(close).length - 1;
      if (closeCount > openCount) raw = raw.slice(0, -1);
      else break;
    }
    raw = raw.replace(/[。，,；;]+$/, '');
    if (!isLoopbackHttpUrl(raw)) continue;
    const norm = normalizeLoopbackUrl(raw);
    if (!out.includes(norm)) out.push(norm);
    if (out.length >= max) break;
  }
  return out;
}
