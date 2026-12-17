import React, { useEffect, useState } from 'react';
import { Clock, Monitor } from 'lucide-react';
import { APP_BOTTOM_BAR_HEIGHT } from './bottomBarMetrics';

const formatClock = (value: Date) =>
  `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;

export interface AppBottomBarProps {
  /** Number of open sessions shown in the left status cluster. */
  sessionCount?: number;
}

/**
 * Persistent bottom bar for the main window.
 *
 * It is a real `shrink-0` child of the root flex column (not an overlay), so
 * the `flex-1` work surface above it is shortened by exactly its height and
 * no content can sit flush against the physical bottom edge of the window.
 * Overlays reserve the same height via `APP_BOTTOM_BAR_HEIGHT` so the bar
 * stays visible while e.g. the settings panel is open.
 *
 * Content is deliberately language-neutral (brand, counts, clock) so it needs
 * no locale keys and reads the same in every UI language.
 */
export const AppBottomBar: React.FC<AppBottomBarProps> = ({ sessionCount = 0 }) => {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div
      data-app-bottom-bar=""
      aria-label="Netcatty status bar"
      className="relative z-10 flex shrink-0 items-center justify-between gap-3 border-t border-border bg-background px-3 text-[11px] leading-none text-muted-foreground select-none"
      style={{ height: APP_BOTTOM_BAR_HEIGHT }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/80" aria-hidden="true" />
        <span className="shrink-0 font-medium tracking-wide text-foreground/80">Netcatty</span>
        <span className="shrink-0 text-border" aria-hidden="true">|</span>
        <Monitor size={12} className="shrink-0 opacity-70" aria-hidden="true" />
        <span className="tabular-nums" data-bottom-bar-session-count="">{sessionCount}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
        <Clock size={12} className="opacity-70" aria-hidden="true" />
        <span data-bottom-bar-clock="">{formatClock(now)}</span>
      </div>
    </div>
  );
};
