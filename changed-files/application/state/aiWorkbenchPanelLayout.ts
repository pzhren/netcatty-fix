/**
 * Width (px) of the AI Workbench right side panel (folder / browser / previews).
 *
 * Mirrors aiWorkbenchRailLayout.ts: the panel used to be a hard-coded `w-72`
 * (288px). A drag handle on its left edge now lets the user pick any width in
 * [MIN, MAX]. The clamp respects the viewport so the chat area never gets
 * squeezed away on narrow windows.
 */

export const AI_WORKBENCH_PANEL_WIDTH_STORAGE_KEY = 'netcatty.aiWorkbench.panelWidth';

/** Matches the old `w-72` Tailwind class exactly. */
export const AI_WORKBENCH_PANEL_DEFAULT_WIDTH = 288;
export const AI_WORKBENCH_PANEL_MIN_WIDTH = 200;
export const AI_WORKBENCH_PANEL_MAX_WIDTH = 720;

/** Keep at least this much room for the chat/working area on narrow windows. */
const MIN_MAIN_AREA_WIDTH = 320;

/**
 * Clamp a candidate side-panel width. `viewportWidth` (when supplied) caps the
 * panel so the main area keeps MIN_MAIN_AREA_WIDTH, but the cap is never
 * pushed below the panel minimum on very small windows.
 */
export function clampWorkbenchPanelWidth(width: number, viewportWidth?: number): number {
  if (!Number.isFinite(width)) return AI_WORKBENCH_PANEL_DEFAULT_WIDTH;
  let max = AI_WORKBENCH_PANEL_MAX_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    max = Math.max(
      AI_WORKBENCH_PANEL_MIN_WIDTH,
      Math.min(AI_WORKBENCH_PANEL_MAX_WIDTH, Math.round(viewportWidth) - MIN_MAIN_AREA_WIDTH),
    );
  }
  return Math.min(max, Math.max(AI_WORKBENCH_PANEL_MIN_WIDTH, Math.round(width)));
}
