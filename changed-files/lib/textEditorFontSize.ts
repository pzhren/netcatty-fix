/**
 * Device-local font size for the built-in text editor (SFTP / local file tabs).
 *
 * One shared value across all editor tabs, so changing it in one tab updates
 * every other open editor immediately. Monaco reads it through
 * `TextEditorPane`; the markdown WYSIWYG surface reads it via the
 * `--netcatty-editor-font-size` CSS variable on the pane root.
 */
import { STORAGE_KEY_TEXT_EDITOR_FONT_SIZE } from '../infrastructure/config/storageKeys';

export const DEFAULT_TEXT_EDITOR_FONT_SIZE = 14;
export const TEXT_EDITOR_FONT_SIZE_RANGE = { min: 10, max: 24 } as const;

/** Same-window broadcast (the native `storage` event only fires in other windows). */
export const TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT = 'netcatty:text-editor-font-size-changed';

export function clampTextEditorFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TEXT_EDITOR_FONT_SIZE;
  return Math.max(
    TEXT_EDITOR_FONT_SIZE_RANGE.min,
    Math.min(TEXT_EDITOR_FONT_SIZE_RANGE.max, Math.round(value)),
  );
}

export function readTextEditorFontSize(): number {
  if (typeof globalThis.localStorage === 'undefined') return DEFAULT_TEXT_EDITOR_FONT_SIZE;
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY_TEXT_EDITOR_FONT_SIZE);
    if (raw === null) return DEFAULT_TEXT_EDITOR_FONT_SIZE;
    return clampTextEditorFontSize(Number(raw));
  } catch {
    return DEFAULT_TEXT_EDITOR_FONT_SIZE;
  }
}

/** Persist + broadcast. Returns the clamped value that was actually stored. */
export function writeTextEditorFontSize(size: number): number {
  const next = clampTextEditorFontSize(size);
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY_TEXT_EDITOR_FONT_SIZE, String(next));
  } catch {
    // Storage can be unavailable (private mode / quota). The in-memory change
    // still applies to this tab through the caller's state update.
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT, { detail: { fontSize: next } }),
    );
  }
  return next;
}

/** Subscribe to changes from this window and other windows. Returns an unsubscribe fn. */
export function subscribeTextEditorFontSize(listener: (size: number) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onSameWindow = (event: Event) => {
    const raw = (event as CustomEvent<{ fontSize?: number }>).detail?.fontSize;
    listener(typeof raw === 'number' ? clampTextEditorFontSize(raw) : readTextEditorFontSize());
  };
  const onOtherWindow = (event: StorageEvent) => {
    if (event.key !== null && event.key !== STORAGE_KEY_TEXT_EDITOR_FONT_SIZE) return;
    listener(readTextEditorFontSize());
  };
  window.addEventListener(TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT, onSameWindow);
  window.addEventListener('storage', onOtherWindow);
  return () => {
    window.removeEventListener(TEXT_EDITOR_FONT_SIZE_CHANGED_EVENT, onSameWindow);
    window.removeEventListener('storage', onOtherWindow);
  };
}
