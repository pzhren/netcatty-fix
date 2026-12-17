import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';

/**
 * AI workbench typography preferences (2026-12-11).
 *
 * Two independent, user-facing controls surfaced in the middle (AI chat)
 * panel header:
 *  - `chat font size` — pixel size of chat message bodies only. Persisted as
 *    `netcatty_ai_chat_font_size_v1`, applied via `--ai-chat-font-size`.
 *  - `text line height` — line-height multiplier shared by all three workbench
 *    columns (history rail · chat messages · folder tree). Persisted as
 *    `netcatty_ai_text_line_height_v1`, applied via `--nc-text-line-height`.
 *
 * This is a pure module (no React/DOM access except the explicit `apply*`
 * helpers), following the same pattern as aiPanelFontScale / aiPanelLineDensity.
 */

/* ── Chat font size ─────────────────────────────────────────────────────── */

export const AI_CHAT_FONT_SIZE_STORAGE_KEY = 'netcatty_ai_chat_font_size_v1';
/** px options exposed in the header dropdown. 13 matches the historical default. */
export const AI_CHAT_FONT_SIZES = [12, 13, 14, 15, 16, 18] as const;
export const AI_CHAT_FONT_SIZE_DEFAULT = 13;

export function normalizeAiChatFontSize(value: unknown): number {
  const num = Number(value);
  return (AI_CHAT_FONT_SIZES as readonly number[]).includes(num)
    ? num
    : AI_CHAT_FONT_SIZE_DEFAULT;
}

export function readAiChatFontSize(): number {
  try {
    return normalizeAiChatFontSize(localStorageAdapter.readString(AI_CHAT_FONT_SIZE_STORAGE_KEY));
  } catch {
    return AI_CHAT_FONT_SIZE_DEFAULT;
  }
}

export function writeAiChatFontSize(size: number): number {
  const normalized = normalizeAiChatFontSize(size);
  try {
    localStorageAdapter.writeString(AI_CHAT_FONT_SIZE_STORAGE_KEY, String(normalized));
  } catch {
    // Quota / private mode — UI pref is non-critical.
  }
  return normalized;
}

/* ── Text line height (all three workbench columns) ─────────────────────── */

export const AI_TEXT_LINE_HEIGHT_STORAGE_KEY = 'netcatty_ai_text_line_height_v1';
/** Multipliers exposed in the header dropdown. */
export const AI_TEXT_LINE_HEIGHTS = [1, 1.25, 1.5, 1.75, 2] as const;
/** 1.5 closely matches the historical relaxed leading used by message bodies. */
export const AI_TEXT_LINE_HEIGHT_DEFAULT = 1.5;

export function normalizeAiTextLineHeight(value: unknown): number {
  const num = Number(value);
  return (AI_TEXT_LINE_HEIGHTS as readonly number[]).includes(num)
    ? num
    : AI_TEXT_LINE_HEIGHT_DEFAULT;
}

export function readAiTextLineHeight(): number {
  try {
    return normalizeAiTextLineHeight(localStorageAdapter.readString(AI_TEXT_LINE_HEIGHT_STORAGE_KEY));
  } catch {
    return AI_TEXT_LINE_HEIGHT_DEFAULT;
  }
}

export function writeAiTextLineHeight(value: number): number {
  const normalized = normalizeAiTextLineHeight(value);
  try {
    localStorageAdapter.writeString(AI_TEXT_LINE_HEIGHT_STORAGE_KEY, String(normalized));
  } catch {
    // Quota / private mode — UI pref is non-critical.
  }
  return normalized;
}

/* ── CSS variable application ──────────────────────────────────────────── */

export const AI_CHAT_FONT_SIZE_CSS_VAR = '--ai-chat-font-size';
export const AI_TEXT_LINE_HEIGHT_CSS_VAR = '--nc-text-line-height';

/**
 * Write both typography prefs as global CSS custom properties so every
 * workbench column can read them. Values are always written (defaults
 * included) to keep the two controls deterministic across reloads.
 */
export function applyAiTypographyCssVars(fontSize: number, lineHeight: number): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty(AI_CHAT_FONT_SIZE_CSS_VAR, `${normalizeAiChatFontSize(fontSize)}px`);
  root.style.setProperty(AI_TEXT_LINE_HEIGHT_CSS_VAR, String(normalizeAiTextLineHeight(lineHeight)));
}
