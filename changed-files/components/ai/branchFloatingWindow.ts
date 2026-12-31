/**
 * Geometry + persistence helpers for the branch chat floating glass window.
 * Pure functions so they can be unit-tested without a DOM.
 */

export interface BranchWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BranchWindowViewport {
  width: number;
  height: number;
}

export type BranchWindowResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const BRANCH_WINDOW_MIN_WIDTH = 340;
export const BRANCH_WINDOW_MIN_HEIGHT = 320;
export const BRANCH_WINDOW_MARGIN = 12;
/** Minimum height of the window header that must remain reachable on screen. */
export const BRANCH_WINDOW_HEADER_PEEK = 40;

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function parseBranchWindowRect(raw: unknown): BranchWindowRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<BranchWindowRect>;
  if (
    typeof candidate.x !== 'number' ||
    typeof candidate.y !== 'number' ||
    typeof candidate.width !== 'number' ||
    typeof candidate.height !== 'number'
  ) {
    return null;
  }
  if (![candidate.x, candidate.y, candidate.width, candidate.height].every(Number.isFinite)) {
    return null;
  }
  return { x: candidate.x, y: candidate.y, width: candidate.width, height: candidate.height };
}

export function clampBranchWindowRect(
  rect: BranchWindowRect,
  viewport: BranchWindowViewport,
): BranchWindowRect {
  const maxWidth = Math.max(240, viewport.width - BRANCH_WINDOW_MARGIN * 2);
  const maxHeight = Math.max(200, viewport.height - BRANCH_WINDOW_MARGIN * 2);
  const width = Math.round(Math.min(maxWidth, Math.max(BRANCH_WINDOW_MIN_WIDTH, rect.width)));
  const height = Math.round(Math.min(maxHeight, Math.max(BRANCH_WINDOW_MIN_HEIGHT, rect.height)));
  const minX = BRANCH_WINDOW_MARGIN;
  const maxX = Math.max(minX, viewport.width - BRANCH_WINDOW_MARGIN - width);
  const minY = BRANCH_WINDOW_MARGIN;
  const maxY = Math.max(minY, viewport.height - BRANCH_WINDOW_MARGIN - height);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, finiteOr(rect.x, minX)))),
    y: Math.round(Math.min(maxY, Math.max(minY, finiteOr(rect.y, minY)))),
    width,
    height,
  };
}

export function moveBranchWindowRect(
  rect: BranchWindowRect,
  deltaX: number,
  deltaY: number,
  viewport: BranchWindowViewport,
): BranchWindowRect {
  // While dragging we only keep the title bar reachable — never force the
  // whole window inside the viewport, otherwise wide windows get stuck in
  // narrow sidebars.
  const minVisibleX = BRANCH_WINDOW_MARGIN - rect.width + 80;
  const maxVisibleX = Math.max(minVisibleX, viewport.width - BRANCH_WINDOW_MARGIN - 80);
  const minVisibleY = BRANCH_WINDOW_MARGIN;
  const maxVisibleY = Math.max(minVisibleY, viewport.height - BRANCH_WINDOW_MARGIN - BRANCH_WINDOW_HEADER_PEEK);
  return {
    x: Math.round(Math.min(maxVisibleX, Math.max(minVisibleX, rect.x + deltaX))),
    y: Math.round(Math.min(maxVisibleY, Math.max(minVisibleY, rect.y + deltaY))),
    width: rect.width,
    height: rect.height,
  };
}

export function resizeBranchWindowRect(
  rect: BranchWindowRect,
  direction: BranchWindowResizeDirection,
  deltaX: number,
  deltaY: number,
  viewport: BranchWindowViewport,
): BranchWindowRect {
  const minWidth = Math.min(BRANCH_WINDOW_MIN_WIDTH, viewport.width - BRANCH_WINDOW_MARGIN * 2);
  const minHeight = Math.min(BRANCH_WINDOW_MIN_HEIGHT, viewport.height - BRANCH_WINDOW_MARGIN * 2);
  let { x, y, width, height } = rect;

  if (direction.includes('e')) {
    width = Math.min(width + deltaX, viewport.width - BRANCH_WINDOW_MARGIN - x);
  }
  if (direction.includes('s')) {
    height = Math.min(height + deltaY, viewport.height - BRANCH_WINDOW_MARGIN - y);
  }
  if (direction.includes('w')) {
    const nextWidth = Math.max(minWidth, width - deltaX);
    // Keep the right edge anchored unless clamped at the left margin.
    const rightEdge = rect.x + rect.width;
    x = Math.max(BRANCH_WINDOW_MARGIN, rightEdge - nextWidth);
    width = rightEdge - x;
  }
  if (direction.includes('n')) {
    const nextHeight = Math.max(minHeight, height - deltaY);
    const bottomEdge = rect.y + rect.height;
    y = Math.max(BRANCH_WINDOW_MARGIN, bottomEdge - nextHeight);
    height = bottomEdge - y;
  }

  // Clamp into viewport so min-size never pushes the window past the screen edge.
  return clampBranchWindowRect(
    { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) },
    viewport,
  );
}

export function defaultBranchWindowRect(
  viewport: BranchWindowViewport,
  preferredWidth?: number | null,
): BranchWindowRect {
  const width = Math.round(
    Math.min(
      Math.max(BRANCH_WINDOW_MIN_WIDTH, viewport.width * 0.42),
      Math.max(BRANCH_WINDOW_MIN_WIDTH, viewport.width - BRANCH_WINDOW_MARGIN * 2),
      typeof preferredWidth === 'number' && Number.isFinite(preferredWidth)
        ? Math.max(preferredWidth, BRANCH_WINDOW_MIN_WIDTH)
        : Number.POSITIVE_INFINITY,
    ),
  );
  const height = Math.round(
    Math.min(Math.max(BRANCH_WINDOW_MIN_HEIGHT, viewport.height * 0.76), viewport.height - BRANCH_WINDOW_MARGIN * 2),
  );
  return clampBranchWindowRect(
    {
      x: viewport.width - width - 24,
      y: Math.max(BRANCH_WINDOW_MARGIN, Math.round((viewport.height - height) / 2)),
      width,
      height,
    },
    viewport,
  );
}
