import React, { useMemo, useState } from 'react';
import { Monitor, Moon, Palette, Sun } from 'lucide-react';

import { useI18n } from '../application/i18n/I18nProvider';
import { useHiddenUiThemes } from '../application/state/useHiddenUiThemes';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { DARK_UI_THEMES, LIGHT_UI_THEMES } from '../infrastructure/config/uiThemes';

export interface TopBarThemePickerProps {
  theme: 'dark' | 'light';
  themePreference: 'dark' | 'light' | 'system';
  onThemeChange: (theme: 'dark' | 'light' | 'system') => void;
  resolvedTheme: 'light' | 'dark';
  uiThemeId: string;
  onSelectUiTheme: (id: string) => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Standalone top-bar theme picker: light/dark/system quick toggle plus the
 * same UI theme color swatches as Settings → Appearance (hidden presets are
 * respected). The settings page remains the full-featured entry.
 */
export const TopBarThemePicker: React.FC<TopBarThemePickerProps> = ({
  theme,
  themePreference,
  onThemeChange,
  resolvedTheme,
  uiThemeId,
  onSelectUiTheme,
  className,
  style,
}) => {
  const { t } = useI18n();
  const { hiddenIds } = useHiddenUiThemes();
  const [isOpen, setIsOpen] = useState(false);

  const presets = useMemo(() => {
    const all = resolvedTheme === 'dark' ? DARK_UI_THEMES : LIGHT_UI_THEMES;
    return all.filter((preset) => !hiddenIds.includes(preset.id));
  }, [hiddenIds, resolvedTheme]);

  const modeOptions = [
    { value: 'light' as const, label: t('topTabs.controlPanel.theme.light') },
    { value: 'dark' as const, label: t('topTabs.controlPanel.theme.dark') },
    { value: 'system' as const, label: t('topTabs.controlPanel.theme.system') },
  ];
  const isDark = theme === 'dark';
  const getHslStyle = (hsl: string) => ({ backgroundColor: `hsl(${hsl})` });

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn('h-7 w-7 shrink-0 app-no-drag top-tab-utility-btn', className)}
              style={{
                ...style,
                color: style?.color ?? 'var(--top-tabs-muted, hsl(var(--muted-foreground)))',
              }}
              aria-label={t('topTabs.themePicker')}
              data-section="top-tabs-theme-picker"
            >
              <Palette size={16} className="ti-rose" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('topTabs.themePicker')}</TooltipContent>
      </Tooltip>

      <PopoverContent className="w-72 p-0 app-no-drag" align="end" sideOffset={6}>
        <div className="px-3 py-2 border-b border-border/60">
          <div className="text-sm font-medium">{t('topTabs.themePicker')}</div>
        </div>

        <div className="p-2 space-y-1">
          <div className="flex items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-muted/40">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              {themePreference === 'system'
                ? <Monitor size={14} className="shrink-0 text-muted-foreground" />
                : isDark
                  ? <Moon size={14} className="shrink-0 text-muted-foreground" />
                  : <Sun size={14} className="shrink-0 text-muted-foreground" />}
              <span className="truncate">{t('topTabs.controlPanel.theme')}</span>
            </div>
            <div className="flex shrink-0 items-center rounded-md bg-muted/50 p-0.5" role="group" aria-label={t('topTabs.controlPanel.theme')}>
              {modeOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={themePreference === option.value}
                  onClick={() => onThemeChange(option.value)}
                  className={cn(
                    'h-5 rounded px-1.5 text-[10px] font-medium transition-colors',
                    themePreference === option.value
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-border/60 pt-2 px-2 pb-1">
            <div className="text-xs font-medium text-muted-foreground mb-1.5">
              {resolvedTheme === 'dark'
                ? t('settings.appearance.themeColor.dark')
                : t('settings.appearance.themeColor.light')}
            </div>
            <div className="grid grid-cols-8 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
              {presets.map((preset) => {
                const isActive = preset.id === uiThemeId;
                return (
                  <Tooltip key={preset.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={preset.name}
                        aria-pressed={isActive}
                        onClick={() => onSelectUiTheme(preset.id)}
                        className={cn(
                          'h-5 w-5 rounded-full border transition-colors',
                          isActive
                            ? 'ring-2 ring-foreground border-transparent'
                            : 'border-black/10 dark:border-white/20 hover:ring-1 hover:ring-foreground/40',
                        )}
                        style={getHslStyle(preset.tokens.background)}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="text-xs">{preset.name}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default TopBarThemePicker;
