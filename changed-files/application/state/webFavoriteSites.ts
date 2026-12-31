import { useSyncExternalStore } from 'react';
import { STORAGE_KEY_WEB_CHAT_SITES } from '../../infrastructure/config/storageKeys';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

/** Same session partition as WebChatSitesPanel so ① and ② share cookies/UA/proxy. */
export const WEBCHAT_PARTITION = 'persist:webchat-chatgpt';

export interface WebFavoriteSite {
  id: string;
  name: string;
  url: string;
}

export const DEFAULT_FAVORITE_WEB_SITES: WebFavoriteSite[] = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { id: 'kimi', name: 'Kimi', url: 'https://www.kimi.com/' },
  { id: 'tongyi', name: '通义', url: 'https://www.tongyi.com/' },
  { id: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat/' },
];

const CHANGED_EVENT = 'netcatty:web-favorite-sites-changed';
const LEGACY_ACTIVE_KEY = 'netcatty_webchat_active';

export function normalizeFavoriteSiteUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

function parseSitesJson(json: string | null): WebFavoriteSite[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((s): s is WebFavoriteSite => {
        const item = s as Partial<WebFavoriteSite> | null;
        return Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.url === 'string');
      });
  } catch {
    return null;
  }
}

let snapshotSites: WebFavoriteSite[] = readSitesFromStorage();
let initialized = false;

function readSitesFromStorage(): WebFavoriteSite[] {
  try {
    const fromRaw = parseSitesJson(localStorage.getItem(STORAGE_KEY_WEB_CHAT_SITES));
    if (!fromRaw || fromRaw.length === 0) return DEFAULT_FAVORITE_WEB_SITES;
    return fromRaw;
  } catch {
    return DEFAULT_FAVORITE_WEB_SITES;
  }
}

function refreshSnapshot() {
  snapshotSites = readSitesFromStorage();
}

function persistSites(sites: WebFavoriteSite[]) {
  const effective = sites.length > 0 ? sites : DEFAULT_FAVORITE_WEB_SITES;
  localStorageAdapter.write(STORAGE_KEY_WEB_CHAT_SITES, effective);
  snapshotSites = effective;
}

function emitChange() {
  refreshSnapshot();
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
    } catch { /* best effort */ }
  }
}

function ensureGlobalListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY_WEB_CHAT_SITES || event.key === null) emitChange();
  });
  // localStorageAdapter emits this in the current window after any write.
  window.addEventListener('netcatty:local-storage-adapter-changed', (event) => {
    const key = (event as CustomEvent<{ key?: string }>).detail?.key;
    if (key === STORAGE_KEY_WEB_CHAT_SITES) emitChange();
  });
  window.addEventListener(CHANGED_EVENT, () => {
    refreshSnapshot();
  });
}

function subscribe(callback: () => void): () => void {
  ensureGlobalListeners();
  window.addEventListener(CHANGED_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(CHANGED_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

export function getFavoriteWebSites(): WebFavoriteSite[] {
  ensureGlobalListeners();
  return snapshotSites;
}

export function useFavoriteWebSites(): WebFavoriteSite[] {
  return useSyncExternalStore(subscribe, getFavoriteWebSites, () => DEFAULT_FAVORITE_WEB_SITES);
}

/** Used by ① to mirror its legacy active-site id when removing the active chip. */
export function getPreferredActiveSiteId(sites: WebFavoriteSite[]): string {
  try {
    const saved = window.localStorage.getItem(LEGACY_ACTIVE_KEY);
    if (saved && sites.some((s) => s.id === saved)) return saved;
  } catch { /* ignore */ }
  return sites[0]?.id ?? '';
}

export function addFavoriteWebSite(input: { name?: string; url: string }): WebFavoriteSite | null {
  ensureGlobalListeners();
  const url = normalizeFavoriteSiteUrl(input.url);
  if (!url) return null;
  const name = (input.name ?? '').trim() || (() => {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  })();
  const existing = snapshotSites.find((s) => s.url === url);
  if (existing) return existing;
  const site: WebFavoriteSite = {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    url,
  };
  persistSites([...snapshotSites, site]);
  emitChange();
  return site;
}

export function removeFavoriteWebSite(id: string) {
  ensureGlobalListeners();
  const next = snapshotSites.filter((s) => s.id !== id);
  persistSites(next); // falls back to defaults when emptied, matching legacy behavior
  emitChange();
}

export function replaceFavoriteWebSites(next: WebFavoriteSite[], persist = true) {
  ensureGlobalListeners();
  if (persist) persistSites(next);
  else snapshotSites = next;
  emitChange();
}
