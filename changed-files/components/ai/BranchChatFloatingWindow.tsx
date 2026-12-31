import React from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { localStorageAdapter } from '../../infrastructure/persistence/localStorageAdapter';
import {
  STORAGE_KEY_AI_BRANCH_FLOATING_WINDOW,
  STORAGE_KEY_AI_BRANCH_PANEL_WIDTH,
} from '../../infrastructure/config/storageKeys';
import {
  clampBranchWindowRect,
  defaultBranchWindowRect,
  moveBranchWindowRect,
  parseBranchWindowRect,
  resizeBranchWindowRect,
  type BranchWindowRect,
  type BranchWindowResizeDirection,
} from './branchFloatingWindow';

interface BranchChatFloatingWindowProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  closeLabel: string;
  resizeLabel: string;
  dragLabel: string;
  resetLabel: string;
  children: React.ReactNode;
}

const RESIZE_HANDLES: Array<{
  direction: BranchWindowResizeDirection;
  className: string;
  cursor: string;
}> = [
  { direction: 'n', className: 'left-4 right-4 top-0 h-2', cursor: 'ns-resize' },
  { direction: 's', className: 'bottom-0 left-4 right-4 h-2', cursor: 'ns-resize' },
  { direction: 'w', className: 'bottom-4 left-0 top-4 w-2', cursor: 'ew-resize' },
  { direction: 'e', className: 'bottom-4 right-0 top-4 w-2', cursor: 'ew-resize' },
  { direction: 'nw', className: 'left-0 top-0 h-4 w-4', cursor: 'nwse-resize' },
  { direction: 'ne', className: 'right-0 top-0 h-4 w-4', cursor: 'nesw-resize' },
  { direction: 'sw', className: 'bottom-0 left-0 h-4 w-4', cursor: 'nesw-resize' },
  { direction: 'se', className: 'bottom-0 right-0 h-4 w-4', cursor: 'nwse-resize' },
];

const currentViewport = () => ({
  width: window.innerWidth,
  height: window.innerHeight,
});

function readInitialRect(): BranchWindowRect {
  const viewport = currentViewport();
  const persisted = parseBranchWindowRect(
    localStorageAdapter.read<unknown>(STORAGE_KEY_AI_BRANCH_FLOATING_WINDOW),
  );
  if (persisted) return clampBranchWindowRect(persisted, viewport);
  // Migrate the old inline-sidebar width so the first floating open keeps
  // the width the user had already tuned.
  const legacyWidth = localStorageAdapter.readNumber(STORAGE_KEY_AI_BRANCH_PANEL_WIDTH);
  return defaultBranchWindowRect(viewport, legacyWidth);
}

function persistRect(rect: BranchWindowRect) {
  localStorageAdapter.write(STORAGE_KEY_AI_BRANCH_FLOATING_WINDOW, rect);
}

/**
 * Branch chat as a glass floating window (2026-12-28 user request):
 * drag the title bar to move, drag any edge/corner to resize, and the
 * position + size are remembered across opens and restarts. Double-click
 * the title bar (or the reset button) restores the default placement.
 * Rendered in a portal so it floats over the terminal/workbench instead
 * of squeezing the main chat like the old inline sidebar did. z-40 keeps
 * it below modal dialogs and composer popovers (z-50).
 */
export const BranchChatFloatingWindow: React.FC<BranchChatFloatingWindowProps> = ({
  title,
  subtitle,
  onClose,
  closeLabel,
  resizeLabel,
  dragLabel,
  resetLabel,
  children,
}) => {
  const [rect, setRect] = React.useState<BranchWindowRect>(readInitialRect);
  const [interacting, setInteracting] = React.useState(false);
  const cleanupRef = React.useRef<(() => void) | null>(null);

  // App window resized: pull the floating window back into view.
  React.useEffect(() => {
    const onResize = () => {
      setRect((prev) => clampBranchWindowRect(prev, currentViewport()));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  React.useEffect(() => () => cleanupRef.current?.(), []);

  const startInteraction = React.useCallback((
    mode: 'move' | BranchWindowResizeDirection,
    cursor: string,
    event: React.PointerEvent,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();

    const startRect = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = 'none';
    setInteracting(true);

    const compute = (clientX: number, clientY: number): BranchWindowRect => {
      const viewport = currentViewport();
      return mode === 'move'
        ? moveBranchWindowRect(startRect, clientX - startX, clientY - startY, viewport)
        : resizeBranchWindowRect(startRect, mode, clientX - startX, clientY - startY, viewport);
    };
    const onMove = (moveEvent: PointerEvent) => {
      setRect(compute(moveEvent.clientX, moveEvent.clientY));
    };
    const onUp = (upEvent: PointerEvent) => {
      const next = compute(upEvent.clientX, upEvent.clientY);
      setRect(next);
      persistRect(next);
      cleanup();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      setInteracting(false);
      cleanupRef.current = null;
    };
    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [rect]);

  const resetWindow = React.useCallback(() => {
    const next = defaultBranchWindowRect(currentViewport());
    setRect(next);
    persistRect(next);
  }, []);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      data-section="ai-chat-branch-pane"
      data-branch-floating-window="true"
      className={cn(
        'app-no-drag fixed z-40 flex flex-col overflow-hidden rounded-2xl',
        // Glass: translucent theme surface + heavy blur/saturate, bright rim,
        // deep soft shadow. Works on both light and dark themes.
        'border border-white/50 bg-background/65 shadow-[0_24px_70px_-12px_rgba(0,0,0,0.38)] ring-1 ring-black/5',
        'backdrop-blur-2xl backdrop-saturate-150',
        'dark:border-white/15 dark:bg-background/55 dark:ring-white/10',
        interacting && 'select-none',
      )}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    >
      {/* Glass top highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-gradient-to-r from-transparent via-white/70 to-transparent dark:via-white/30"
      />
      {/* Title bar = drag handle */}
      <div
        data-branch-drag-handle="true"
        title={dragLabel}
        className={cn(
          'relative flex shrink-0 cursor-grab items-center gap-2 border-b border-white/40 bg-white/25 px-3 py-2.5',
          'dark:border-white/10 dark:bg-white/[0.06]',
          interacting && 'cursor-grabbing',
        )}
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button')) return;
          startInteraction('move', 'grabbing', event);
        }}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('button')) return;
          resetWindow();
        }}
      >
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/50 bg-white/40 text-sm shadow-sm dark:border-white/15 dark:bg-white/10"
        >
          🌿
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold leading-tight text-foreground">{title}</div>
          {subtitle ? (
            <div className="truncate text-xs leading-tight text-muted-foreground">{subtitle}</div>
          ) : null}
        </div>
        <button
          type="button"
          title={resetLabel}
          aria-label={resetLabel}
          data-branch-reset-window="true"
          onClick={resetWindow}
          className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/50 hover:text-foreground dark:hover:bg-white/10 cursor-pointer"
        >
          <RotateCcw size={14} />
        </button>
        <button
          type="button"
          title={closeLabel}
          aria-label={closeLabel}
          data-branch-close="true"
          onClick={onClose}
          className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/50 hover:text-foreground dark:hover:bg-white/10 cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">{children}</div>

      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.direction}
          role="separator"
          aria-label={resizeLabel}
          data-branch-resize={handle.direction}
          className={cn('absolute z-20 touch-none', handle.className)}
          style={{ cursor: handle.cursor }}
          onPointerDown={(event) => startInteraction(handle.direction, handle.cursor, event)}
        />
      ))}
    </div>,
    document.body,
  );
};

export default BranchChatFloatingWindow;
