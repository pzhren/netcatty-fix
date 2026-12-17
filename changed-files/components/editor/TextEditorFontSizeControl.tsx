/**
 * Font-size control for the built-in text editor toolbar.
 *
 * A single compact trigger (icon + current px) opens a popover with a 10–24px
 * slider and a reset action. The value is shared across all editor tabs via
 * `lib/textEditorFontSize.ts`, so this component is purely a view + input.
 */
import React from 'react';
import { Type } from 'lucide-react';

import { useI18n } from '../../application/i18n/I18nProvider';
import {
  DEFAULT_TEXT_EDITOR_FONT_SIZE,
  TEXT_EDITOR_FONT_SIZE_RANGE,
} from '../../lib/textEditorFontSize';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';

export interface TextEditorFontSizeControlProps {
  fontSize: number;
  onFontSizeChange: (size: number) => void;
}

export const TextEditorFontSizeControl: React.FC<TextEditorFontSizeControlProps> = ({
  fontSize,
  onFontSizeChange,
}) => {
  const { t } = useI18n();
  const label = t('sftp.editor.fontSize');

  return (
    <Popover>
      <TooltipProvider delayDuration={500} skipDelayDuration={100} disableHoverableContent>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-9 gap-0.5 px-1 text-[11px] tabular-nums"
                aria-label={label}
                data-section="text-editor-font-size"
                data-text-editor-font-size={fontSize}
              >
                <Type size={13} className="shrink-0" />
                <span data-text-editor-font-size-value>{fontSize}</span>
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <PopoverContent
        data-section="text-editor-font-size-popover"
        className="w-56 p-3"
        align="end"
        sideOffset={6}
      >
        <div className="flex items-center justify-between gap-2 text-xs font-medium">
          <span>{label}</span>
          <span className="tabular-nums text-muted-foreground" data-text-editor-font-size-px>
            {fontSize} px
          </span>
        </div>
        <input
          type="range"
          min={TEXT_EDITOR_FONT_SIZE_RANGE.min}
          max={TEXT_EDITOR_FONT_SIZE_RANGE.max}
          step={1}
          value={fontSize}
          onChange={(event) => onFontSizeChange(Number(event.target.value))}
          className="mt-3 w-full accent-primary"
          aria-label={label}
          data-text-editor-font-size-slider
        />
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{TEXT_EDITOR_FONT_SIZE_RANGE.min} px</span>
          <span>{TEXT_EDITOR_FONT_SIZE_RANGE.max} px</span>
        </div>
        <button
          type="button"
          className="mt-2 text-xs text-primary hover:underline disabled:cursor-default disabled:opacity-50 disabled:no-underline"
          disabled={fontSize === DEFAULT_TEXT_EDITOR_FONT_SIZE}
          onClick={() => onFontSizeChange(DEFAULT_TEXT_EDITOR_FONT_SIZE)}
          data-text-editor-font-size-reset
        >
          {t('sftp.editor.resetFontSize')}
        </button>
      </PopoverContent>
    </Popover>
  );
};

TextEditorFontSizeControl.displayName = 'TextEditorFontSizeControl';
