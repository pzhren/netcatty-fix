import React, { Suspense, lazy, useEffect, useState } from 'react';
import type { useSettingsState } from '../application/state/useSettingsState';
import type { useAppLockState } from '../application/state/useAppLockState';
import { useSyncExternalStore } from 'react';
import {
  closeSettingsOverlay,
  isSettingsOverlayOpen,
  subscribeSettingsOverlay,
} from '../application/state/settingsOverlay';
import { APP_BOTTOM_BAR_HEIGHT } from './bottomBarMetrics';

const LazySettingsPage = lazy(() => import('./SettingsPage'));

type SettingsState = ReturnType<typeof useSettingsState>;
type AppLockState = ReturnType<typeof useAppLockState>;

/** Bottom edge of the top chrome (tab bar / OS titlebar row) when present. */
function measureTopChromeOffset(): number {
  let top = 0;
  const titlebar = document.querySelector('[data-tab-window-titlebar]');
  if (titlebar && titlebar.clientHeight > 0) {
    top = titlebar.getBoundingClientRect().bottom;
  }
  const tabsRoot = document.querySelector('[data-top-tabs-root]');
  if (tabsRoot) {
    const rect = tabsRoot.getBoundingClientRect();
    // Only counts when the tab bar is docked at the top of the window.
    if (rect.top <= 1 && rect.bottom > top) top = rect.bottom;
  }
  return Math.max(0, Math.round(top));
}

/**
 * A render error in the in-app settings panel must never blank the main
 * window — show a recoverable card instead (same pattern as the settings
 * window route in index.tsx).
 */
class SettingsOverlayErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center bg-background text-foreground">
        <div className="max-w-[560px] rounded-xl border border-border bg-card p-7 leading-relaxed">
          <div className="mb-2.5 text-lg font-semibold">设置加载失败 / Settings failed to load</div>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{error.message}</pre>
          <button
            type="button"
            className="mt-3 rounded-lg border-0 bg-primary px-4 py-2 text-primary-foreground"
            onClick={() => this.setState({ error: null })}
          >
            重试 / Retry
          </button>
        </div>
      </div>
    );
  }
}

function SettingsOverlayFallback() {
  return (
    <div className="flex h-full items-center justify-center bg-background">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground/70" />
    </div>
  );
}

interface SettingsOverlayHostProps {
  settings: SettingsState;
  appLock: AppLockState;
}

/**
 * In-app settings panel for the main window. Mounts the real SettingsPage
 * (same component the separate settings window renders) filling the whole
 * window below the top chrome, so the top bar stays visible and clickable.
 * The settings gear toggles the panel; the page itself has no close button
 * (hideClose), so open/close is driven entirely by the gear entry points.
 */
export const SettingsOverlayHost: React.FC<SettingsOverlayHostProps> = ({ settings, appLock }) => {
  const open = useSyncExternalStore(subscribeSettingsOverlay, isSettingsOverlayOpen, isSettingsOverlayOpen);
  const [topOffset, setTopOffset] = useState(0);

  // Keep the panel below the top chrome (tab bar / OS titlebar row).
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const next = measureTopChromeOffset();
      setTopOffset((current) => (next === current ? current : next));
    };
    measure();
    window.addEventListener('resize', measure);
    const tabsRoot = document.querySelector('[data-top-tabs-root]');
    const observer = typeof ResizeObserver !== 'undefined' && tabsRoot
      ? new ResizeObserver(measure)
      : null;
    if (observer && tabsRoot) observer.observe(tabsRoot);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [open]);

  // Clicking anything in the top chrome (server tabs, other tabs, the "+"
  // button, the window titlebar) closes the settings panel first, then the
  // original click handler switches the tab as usual. Clicks inside the
  // overlay itself are ignored, and so are clicks on the settings gear:
  // React 18 flushes passive effects synchronously within a discrete event,
  // so when the gear OPENS the panel, this listener is attached before the
  // same click finishes bubbling to document — without the gear exclusion
  // the panel would be closed the instant it opens.
  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest) return;
      if (target.closest('[data-settings-overlay]')) return;
      if (target.closest('[data-settings-gear]')) return;
      if (target.closest('[data-top-tabs-root], [data-tab-window-titlebar]')) {
        closeSettingsOverlay();
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [open]);

  // Escape closes the overlay too — the panel has no other window-level exit
  // affordance besides the gear and the header ✕.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSettingsOverlay();
    };
    // Capture phase: settings widgets (search, selects, dialogs) may consume
    // Escape on bubble; the overlay must still be closable from anywhere.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);

  // Never show settings above the app lock screen.
  if (!open || appLock.locked) return null;
  return (
    <div
      className="fixed inset-x-0 z-[9999] overflow-hidden bg-background"
      // Leave the persistent bottom bar visible and give the panel content
      // breathing room above the physical bottom edge of the window.
      style={{ top: topOffset, bottom: APP_BOTTOM_BAR_HEIGHT }}
      data-settings-overlay="open"
    >
      <SettingsOverlayErrorBoundary>
        <Suspense fallback={<SettingsOverlayFallback />}>
          <LazySettingsPage settings={settings} appLock={appLock} hideClose fillViewport />
        </Suspense>
      </SettingsOverlayErrorBoundary>
    </div>
  );
};
