/**
 * Terminal toolbar split-pane button.
 *
 * A visible, one-click entry for splitting the current terminal pane
 * horizontally (top / bottom) or vertically (left / right). The handlers are
 * the same per-session callbacks already used by the terminal right-click
 * menu and the global hotkeys, so this is purely a discoverability
 * affordance — no new split logic is introduced here.
 */
import React, { useState } from 'react';
import { SplitSquareHorizontal, SplitSquareVertical } from 'lucide-react';

import { useI18n } from '../../application/i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';

export interface TerminalSplitButtonProps {
  onSplitHorizontal?: () => void;
  onSplitVertical?: () => void;
}

const menuItemClass =
  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs text-popover-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground';

export const TerminalSplitButton: React.FC<TerminalSplitButtonProps> = ({
  onSplitHorizontal,
  onSplitVertical,
}) => {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);

  if (!onSplitHorizontal && !onSplitVertical) return null;

  const label = t('terminal.toolbar.splitPane');

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <TooltipProvider delayDuration={500} skipDelayDuration={100} disableHoverableContent>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="secondary"
                size="icon"
                className={cn(
                  'h-6 w-6 p-0 shadow-none border-none bg-transparent hover:bg-transparent',
                  'text-[color:var(--terminal-toolbar-fg)]',
                )}
                aria-label={label}
                data-section="terminal-split-button"
              >
                <SplitSquareHorizontal size={12} className="ti-cyan" />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <PopoverContent
        data-section="terminal-split-menu"
        className="w-44 p-1"
        align="end"
        sideOffset={6}
      >
        {onSplitHorizontal && (
          <PopoverClose asChild>
            <button
              type="button"
              className={menuItemClass}
              data-split-direction="horizontal"
              onClick={onSplitHorizontal}
            >
              <SplitSquareVertical size={14} className="shrink-0" />
              <span className="flex-1 text-left truncate">{t('terminal.menu.splitHorizontal')}</span>
            </button>
          </PopoverClose>
        )}
        {onSplitVertical && (
          <PopoverClose asChild>
            <button
              type="button"
              className={menuItemClass}
              data-split-direction="vertical"
              onClick={onSplitVertical}
            >
              <SplitSquareHorizontal size={14} className="shrink-0 ti-cyan" />
              <span className="flex-1 text-left truncate">{t('terminal.menu.splitVertical')}</span>
            </button>
          </PopoverClose>
        )}
      </PopoverContent>
    </Popover>
  );
};
