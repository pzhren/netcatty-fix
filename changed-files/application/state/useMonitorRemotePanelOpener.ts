/**
 * useMonitorRemotePanelOpener — app-level listener for remote phone commands.
 *
 * The AI chat side panel (and therefore useMonitorBridge, the only consumer of
 * `netcatty:monitor:send`) is mounted lazily: it exists only when the side
 * panel's "ai" tab is active. A phone /api/send used to be broadcast into the
 * void whenever the desktop sat on the "AI 监控台" page or another side panel.
 *
 * The main process now broadcasts `netcatty:monitor:ensure-ai-panel` together
 * with each queued command. This hook lives at the app root (always mounted)
 * and reuses the existing `netcatty:open-ai-panel` global event to open the AI
 * side panel, which then drains the durable command queue and acknowledges it.
 */

import { useEffect } from 'react';

import { getNetcattyBridge } from '../../infrastructure/ai/aiChatStreamingSupport';

export function useMonitorRemotePanelOpener(): void {
  useEffect(() => {
    const bridge = getNetcattyBridge();
    if (!bridge?.monitorOnEnsureAiPanel) return;
    const off = bridge.monitorOnEnsureAiPanel(() => {
      window.dispatchEvent(new CustomEvent('netcatty:open-ai-panel'));
    });
    return () => off?.();
  }, []);
}
