import { cjk } from '@streamdown/cjk';
import { createMathPlugin } from '@streamdown/math';
import 'katex/dist/katex.min.css';
import type { ComponentProps } from 'react';
import { memo, useEffect, useMemo, useState } from 'react';
import { Streamdown } from 'streamdown';

import { scheduleWhenAiComposerIdle } from '../ai/aiMarkdownWarmup';
import { handleMarkdownLinkClickCapture } from '../../application/ai/chatLinkRouting';
import { cn } from '../../lib/utils';
import { hasMarkdownCodeFence } from './hasMarkdownCodeFence';
import {
  getCachedStreamdownCodePlugin,
  warmAiCodeHighlighter,
} from './streamdownCodeWarmup';

const STREAMDOWN_CLASS = [
  'size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  '[&_code]:text-[12px] [&_code]:font-mono',
  '[&_p_code]:px-[0.4em] [&_p_code]:py-[0.15em] [&_p_code]:rounded [&_p_code]:bg-foreground/[0.06] [&_p_code]:text-[85%] [&_p_code]:whitespace-normal [&_p_code]:[overflow-wrap:anywhere]',
  '[&_p]:my-1.5',
  '[&_ul]:my-1.5 [&_ul]:pl-4 [&_ul]:list-disc',
  '[&_ol]:my-1.5 [&_ol]:pl-4 [&_ol]:list-decimal',
  '[&_li]:my-0.5',
  '[&_h1]:text-base [&_h1]:font-semibold [&_h1]:mt-4 [&_h1]:mb-2',
  '[&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1.5',
  '[&_h3]:text-sm [&_h3]:font-medium [&_h3]:mt-2 [&_h3]:mb-1',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-border/50 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
  '[&_a]:text-primary [&_a]:underline',
  '[&_hr]:border-border/30 [&_hr]:my-3',
  '[&_table]:text-[12px] [&_th]:px-2 [&_th]:py-1 [&_th]:border [&_th]:border-border/30 [&_th]:bg-muted/20 [&_td]:px-2 [&_td]:py-1 [&_td]:border [&_td]:border-border/30',
].join(' ');

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

// Singleton math plugin so Streamdown's useMemo caches keep a stable reference.
// singleDollarTextMath: agents write inline LaTeX as $...$ (e.g. $5N \times 4\text{ms}$),
// and default math plugin only enables $$...$$.
const MATH_PLUGIN = createMathPlugin({ singleDollarTextMath: true });

function MessageResponseView({ className, children, ...props }: MessageResponseProps) {
  const [codePlugin, setCodePlugin] = useState(getCachedStreamdownCodePlugin);
  const source = typeof children === 'string' ? children : '';
  const wantsCode = hasMarkdownCodeFence(source);

  useEffect(() => {
    if (!wantsCode || codePlugin) return undefined;
    let cancelled = false;
    const cancelIdle = scheduleWhenAiComposerIdle(() => {
      void warmAiCodeHighlighter().then((plugin) => {
        if (!cancelled) setCodePlugin(plugin);
      });
    });
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [codePlugin, wantsCode]);

  const plugins = useMemo(
    () => (codePlugin ? { cjk, code: codePlugin, math: MATH_PLUGIN } : { cjk, math: MATH_PLUGIN }),
    [codePlugin],
  );

  return (
    // Capture links in chat to open them in the workbench right sidebar.
    // display:contents avoids adding an extra layout box around Streamdown.
    <div onClickCapture={handleMarkdownLinkClickCapture} className="contents" data-markdown-link-router="true">
      <Streamdown
        className={cn(STREAMDOWN_CLASS, className)}
        plugins={plugins}
        linkSafety={{ enabled: false }}
        {...props}
      >
        {children}
      </Streamdown>
    </div>
  );
}

/** Streamdown + CJK + KaTeX math. Shiki loads later when a fence exists and the composer is idle. */
export const MessageResponse = memo(
  MessageResponseView,
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating,
);
MessageResponse.displayName = 'MessageResponse';
