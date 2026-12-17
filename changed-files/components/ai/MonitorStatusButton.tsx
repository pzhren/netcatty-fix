/**
 * MonitorStatusButton — AI panel header entry for the phone monitoring
 * feature: shows the LAN dashboard URL + token, and toggles the service.
 * Config lives in the main process (monitor-config.json) via IPC.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import QRCode from 'qrcode';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { getNetcattyBridge } from '../../infrastructure/ai/aiChatStreamingSupport';

type Translate = (key: string) => string;

interface MonitorStatus {
  enabled: boolean;
  port: number;
  token: string;
  urls: string[];
  snapshotAt: number | null;
}

interface MonitorStatusButtonProps {
  t: Translate;
  sending?: boolean;
}

export function MonitorStatusButton({ t, sending }: MonitorStatusButtonProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MonitorStatus | null>(null);
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const bridge = getNetcattyBridge();
    if (!bridge?.monitorGetStatus) return;
    try {
      const next = await bridge.monitorGetStatus();
      setStatus(next);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    // Render the QR code for the primary URL each time the popover opens.
    const url = status?.urls?.[0];
    if (!url) { setQrDataUrl(null); return; }
    QRCode.toDataURL(url, { margin: 1, width: 148 })
      .then((dataUrl) => setQrDataUrl(dataUrl))
      .catch(() => setQrDataUrl(null));
  }, [open, refresh, status]);

  const handleToggleEnabled = useCallback(async (checked: boolean) => {
    const bridge = getNetcattyBridge();
    if (!bridge?.monitorSetConfig) return;
    try {
      const next = await bridge.monitorSetConfig({ enabled: checked });
      setStatus(next);
    } catch {
      /* keep previous state */
    }
  }, []);

  const handleCopyUrl = useCallback(() => {
    const url = status?.urls?.[0];
    if (!url) return;
    void navigator.clipboard?.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  }, [status]);

  const bridgeAvailable = typeof window !== 'undefined' && !!getNetcattyBridge()?.monitorGetStatus;
  const firstUrl = status?.urls?.[0] ?? '';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground"
              disabled={sending}
              onClick={() => setOpen((v) => !v)}
            >
              <MonitorSmartphone size={12} />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('ai.monitor.button')}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80 space-y-3 text-xs">
        {!bridgeAvailable ? (
          <div className="text-muted-foreground">{t('ai.monitor.notAvailable')}</div>
        ) : !status ? (
          <div className="text-muted-foreground">{t('ai.monitor.loading')}</div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span className="font-medium">{t('ai.monitor.title')}</span>
              <Switch checked={status.enabled} onCheckedChange={handleToggleEnabled} />
            </div>
            <div>
              <Label className="text-muted-foreground">{t('ai.monitor.url')}</Label>
              <div className="mt-1 flex items-center gap-1">
                <code className="min-w-0 flex-1 truncate rounded bg-muted/50 px-2 py-1 text-[11px]" title={firstUrl}>
                  {firstUrl || t('ai.monitor.noAddress')}
                </code>
                <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={handleCopyUrl}>
                  <span className="text-[10px]">{copied ? '✓' : t('ai.monitor.copyShort')}</span>
                </Button>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">{t('ai.monitor.urlHint')}</p>
            </div>
            {firstUrl && (
              <div className="flex items-start gap-2">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={t('ai.monitor.qr')}
                    className="h-[124px] w-[124px] shrink-0 rounded border bg-white p-1"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="font-medium">{t('ai.monitor.qr')}</div>
                  <p className="text-[10px] leading-relaxed text-muted-foreground whitespace-pre-line">{t('ai.monitor.tutorial')}</p>
                </div>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground">{t('ai.monitor.panelHint')}</p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export default MonitorStatusButton;
