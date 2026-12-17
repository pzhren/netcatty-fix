import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

/**
 * Order of the three pinned root tabs (Vaults / AI Monitor / SFTP).
 *
 * Pure module: no React and no DOM access unless a storage object is passed in,
 * so the reorder logic stays unit-testable. The order is a view preference only
 * — tab ids, shortcuts and activation are unchanged by it.
 */

export const ROOT_TAB_IDS = ['vault', 'ai-monitor', 'ai-workbench', 'sftp'] as const;
export type RootTabId = typeof ROOT_TAB_IDS[number];

export type RootTabDropSide = 'before' | 'after';

export const DEFAULT_ROOT_TAB_ORDER: readonly RootTabId[] = Object.freeze([
  'vault',
  'ai-monitor',
  'ai-workbench',
  'sftp',
]);

export const ROOT_TAB_ORDER_STORAGE_KEY = 'netcatty_root_tab_order_v1';

function isRootTabId(value: unknown): value is RootTabId {
  return typeof value === 'string'
    && (ROOT_TAB_IDS as readonly string[]).includes(value);
}

/**
 * Accept only a complete permutation of the three ids. Unknown ids, duplicates,
 * partial arrays and legacy/corrupt values fall back to the historical order.
 */
export function normalizeRootTabOrder(raw: unknown): RootTabId[] {
  if (!Array.isArray(raw) || raw.length !== ROOT_TAB_IDS.length) {
    return [...DEFAULT_ROOT_TAB_ORDER];
  }
  const seen = new Set<string>();
  for (const id of raw) {
    if (!isRootTabId(id) || seen.has(id)) return [...DEFAULT_ROOT_TAB_ORDER];
    seen.add(id);
  }
  return raw as RootTabId[];
}

/**
 * Move `draggedId` immediately before/after `targetId`.
 * Invalid ids or a no-op drop return the original array unchanged (identity is
 * preserved so React can skip a re-render).
 */
export function moveRootTab(
  order: readonly RootTabId[],
  draggedId: unknown,
  targetId: unknown,
  side: RootTabDropSide,
): RootTabId[] {
  if (!isRootTabId(draggedId) || !isRootTabId(targetId) || draggedId === targetId) {
    return [...order];
  }
  const source = normalizeRootTabOrder(order);
  if (!source.includes(draggedId) || !source.includes(targetId)) return source;

  const remaining = source.filter((id) => id !== draggedId);
  const rawIndex = remaining.indexOf(targetId);
  const index = side === 'after' ? rawIndex + 1 : rawIndex;
  remaining.splice(index, 0, draggedId);
  return remaining;
}

/** Resolve a drop position from the pointer's x coordinate inside the target tab. */
export function resolveRootTabDropSide(clientX: number, rect: { left: number; width: number }): RootTabDropSide {
  if (!rect.width) return 'before';
  return clientX - rect.left < rect.width / 2 ? 'before' : 'after';
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

function browserStorage(): ReadableStorage & WritableStorage | null {
  // Route through the shared adapter (quota handling, changed events, and the
  // project's no-restricted-globals rule) instead of touching localStorage.
  return {
    getItem: (key) => localStorageAdapter.readString(key),
    setItem: (key, value) => { localStorageAdapter.writeString(key, value); },
  };
}

export function readRootTabOrder(storage: ReadableStorage | null = browserStorage()): RootTabId[] {
  try {
    const raw = storage?.getItem(ROOT_TAB_ORDER_STORAGE_KEY) ?? null;
    if (!raw) return [...DEFAULT_ROOT_TAB_ORDER];
    return normalizeRootTabOrder(JSON.parse(raw));
  } catch {
    return [...DEFAULT_ROOT_TAB_ORDER];
  }
}

export function writeRootTabOrder(
  order: readonly RootTabId[],
  storage: WritableStorage | null = browserStorage(),
): void {
  try {
    storage?.setItem(ROOT_TAB_ORDER_STORAGE_KEY, JSON.stringify(normalizeRootTabOrder(order)));
  } catch {
    // Quota / private mode — the order is a non-critical view preference.
  }
}
