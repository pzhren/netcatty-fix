/**
 * Holds per-image-tab byte loaders and external-open callbacks outside
 * `editorTabStore` so tab records stay serializable (and never carry closures).
 */
export interface ImageTabLoaderEntry {
  loadData: () => Promise<ArrayBuffer | Uint8Array>;
  onOpenExternal?: () => void;
}

const loaders = new Map<string, ImageTabLoaderEntry>();

export function registerImageTabLoader(tabId: string, entry: ImageTabLoaderEntry): void {
  loaders.set(tabId, entry);
}

export function getImageTabLoader(tabId: string): ImageTabLoaderEntry | undefined {
  return loaders.get(tabId);
}

export function pruneImageTabLoaders(validTabIds: ReadonlySet<string>): void {
  for (const id of Array.from(loaders.keys())) {
    if (!validTabIds.has(id)) loaders.delete(id);
  }
}
