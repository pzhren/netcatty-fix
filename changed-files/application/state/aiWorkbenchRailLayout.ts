/**
 * Width (px) of the AI Workbench left rail (new chat / history / skills).
 *
 * The rail used to be a hard-coded `w-56` (224px). A drag handle on its right
 * edge now lets the user pick any width in [MIN, MAX]. Keeping the clamp in a
 * pure module makes the boundary rules unit-testable and lets the drag handler
 * also respect the current window width (never squeeze the working area away).
 */

export const AI_WORKBENCH_RAIL_WIDTH_STORAGE_KEY = 'netcatty.aiWorkbench.railWidth';

/** Matches the old `w-56` Tailwind class exactly. */
export const AI_WORKBENCH_RAIL_DEFAULT_WIDTH = 224;
export const AI_WORKBENCH_RAIL_MIN_WIDTH = 180;
export const AI_WORKBENCH_RAIL_MAX_WIDTH = 480;

/** Keep at least this much room for the main working area on narrow windows. */
const MIN_MAIN_AREA_WIDTH = 320;

/**
 * Clamp a candidate rail width. `viewportWidth` (when supplied) caps the rail
 * so the main area never gets narrower than MIN_MAIN_AREA_WIDTH, but the cap is
 * never pushed below the rail minimum on very small windows.
 */
export function clampWorkbenchRailWidth(width: number, viewportWidth?: number): number {
  if (!Number.isFinite(width)) return AI_WORKBENCH_RAIL_DEFAULT_WIDTH;
  let max = AI_WORKBENCH_RAIL_MAX_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    max = Math.max(
      AI_WORKBENCH_RAIL_MIN_WIDTH,
      Math.min(AI_WORKBENCH_RAIL_MAX_WIDTH, Math.round(viewportWidth) - MIN_MAIN_AREA_WIDTH),
    );
  }
  return Math.min(max, Math.max(AI_WORKBENCH_RAIL_MIN_WIDTH, Math.round(width)));
}
