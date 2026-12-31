/**
 * Pure geometry + persistence helpers for the "🤝 Agent 编队" popover width/offset
 * (user request 2026-12-30: drag left/right edges freely to resize, keep model
 * dropdowns readable, remember position/width across opens).
 */

export interface SquadMenuBox {
  width: number;
  left: number;
}

export const SQUAD_MENU_MIN_WIDTH = 280;
export const SQUAD_MENU_DEFAULT_WIDTH = 380;

export function maxSquadMenuWidth(viewportWidth: number): number {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  return Math.max(SQUAD_MENU_MIN_WIDTH, Math.min(920, vw - 32));
}

export const SQUAD_MENU_MIN_LEFT_OFFSET = -240;
export const SQUAD_MENU_MAX_LEFT_OFFSET = 320;

export function clampSquadMenuBox(box: SquadMenuBox, viewportWidth: number): SquadMenuBox {
  const maxW = maxSquadMenuWidth(viewportWidth);
  let width = Math.round(Number(box.width));
  if (!Number.isFinite(width)) width = SQUAD_MENU_DEFAULT_WIDTH;
  width = Math.max(SQUAD_MENU_MIN_WIDTH, Math.min(maxW, width));
  let left = Number(box.left);
  if (!Number.isFinite(left)) left = 0;
  // `left` is the offset relative to the trigger's left edge (default 0 = aligned).
  left = Math.max(SQUAD_MENU_MIN_LEFT_OFFSET, Math.min(SQUAD_MENU_MAX_LEFT_OFFSET, Math.round(left)));
  return { width, left };
}

/**
 * Resize from left or right edge. Right edge: width changes, left stays put.
 * Left edge: left offset shifts (may go negative to grow leftwards), right edge stays put.
 */
export function resizeSquadMenuBox(
  start: SquadMenuBox,
  deltaX: number,
  edge: 'left' | 'right',
  viewportWidth: number,
): SquadMenuBox {
  const maxW = maxSquadMenuWidth(viewportWidth);
  if (edge === 'right') {
    const width = Math.max(SQUAD_MENU_MIN_WIDTH, Math.min(maxW, Math.round(start.width + deltaX)));
    return clampSquadMenuBox({ width, left: start.left }, viewportWidth);
  }
  const rightEdge = start.left + start.width;
  const desiredWidth = Math.max(SQUAD_MENU_MIN_WIDTH, Math.min(maxW, Math.round(start.width - deltaX)));
  const left = Math.max(
    SQUAD_MENU_MIN_LEFT_OFFSET,
    Math.min(SQUAD_MENU_MAX_LEFT_OFFSET, rightEdge - desiredWidth, rightEdge - SQUAD_MENU_MIN_WIDTH),
  );
  const width = Math.max(SQUAD_MENU_MIN_WIDTH, Math.round(rightEdge - left));
  return { width, left };
}

export function parseSquadMenuBox(raw: string | null | undefined, viewportWidth: number): SquadMenuBox {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<SquadMenuBox> | number;
      if (typeof parsed === 'number') return clampSquadMenuBox({ width: parsed, left: 0 }, viewportWidth);
      if (parsed && typeof parsed === 'object' && typeof parsed.width === 'number') {
        return clampSquadMenuBox({ width: parsed.width, left: typeof parsed.left === 'number' ? parsed.left : 0 }, viewportWidth);
      }
    } catch { /* fall through to default */ }
  }
  return clampSquadMenuBox({ width: SQUAD_MENU_DEFAULT_WIDTH, left: 0 }, viewportWidth);
}
