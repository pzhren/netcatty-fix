/**
 * MentionHighlightOverlay — mirror layer behind a transparent textarea.
 *
 * The composer textarea renders its text as transparent (caret kept visible);
 * this layer paints the same text back, coloring resolved @agent keywords
 * (e.g. @codex / @claude / @DeepSeek) so they stand out from plain words.
 * Scroll is synced by the parent via the forwarded ref.
 */
import type * as React from 'react';
import { forwardRef, useMemo } from 'react';
import {
  splitMentionSegments,
  type MentionAgentLike,
  type FileMentionLike,
} from '../../application/ai/taskRouter';

interface MentionHighlightOverlayProps {
  text: string;
  agents: MentionAgentLike[];
  fileMentions?: FileMentionLike[];
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Shared typographic metrics for the composer textarea and its mirror layer.
 *
 * The textarea paints transparent text over this mirror, so both boxes must
 * agree on font, size, line-height, padding and letter-spacing down to the
 * pixel — otherwise the highlighted tokens drift away from the caret and look
 * like overlapping text (2026-12-09 user report: "鼠标的位置与文字发生了重叠").
 * A native <textarea> defaults to `padding: 2px` and `line-height: normal`,
 * which never matches a plain div, so both sides pin these values explicitly.
 */
export const MENTION_COMPOSER_METRICS: React.CSSProperties = {
  fontFamily: 'inherit',
  fontSize: '0.875rem',
  lineHeight: '1.25rem',
  letterSpacing: 'normal',
  padding: '0px',
  margin: '0px',
  border: '0px',
  tabSize: 4,
};

export const MentionHighlightOverlay = forwardRef<HTMLDivElement, MentionHighlightOverlayProps>(
  function MentionHighlightOverlay({ text, agents, fileMentions = [], className = '', style }, ref) {
    const segments = useMemo(
      () => splitMentionSegments(text, agents, fileMentions),
      [text, agents, fileMentions],
    );
    return (
      <div
        ref={ref}
        aria-hidden="true"
        data-mention-highlight-overlay="true"
        style={{ ...MENTION_COMPOSER_METRICS, ...style }}
        className={`pointer-events-none absolute inset-0 z-10 overflow-hidden whitespace-pre-wrap break-words text-foreground ${className}`}
      >
        {segments.map((segment, index) => segment.mention ? (
          <span
            key={index}
            data-mention-token={segment.text}
            data-mention-kind={segment.kind === 'file' ? 'file' : 'agent'}
            className={segment.kind === 'file'
              ? 'rounded bg-emerald-500/15 px-0.5 font-semibold text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-300'
              : 'rounded bg-indigo-500/15 px-0.5 font-semibold text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-300'}
          >
            {segment.text}
          </span>
        ) : <span key={index}>{segment.text}</span>)}
      </div>
    );
  },
);
