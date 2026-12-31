/**
 * MentionHighlightOverlay — mirror layer behind a transparent textarea.
 *
 * The composer textarea renders its text as transparent (caret kept visible);
 * this layer paints the same text back, coloring resolved @agent keywords
 * (e.g. @codex / @claude / @DeepSeek) so they stand out from plain words.
 * Scroll is synced by the parent via the forwarded ref.
 */
import type * as React from 'react';
import { Fragment, forwardRef, useMemo } from 'react';
import {
  splitMentionSegments,
  type MentionAgentLike,
  type MentionHostLike,
  type MentionNoteLike,
  type MentionModelLike,
  type FileMentionLike,
} from '../../application/ai/taskRouter';

interface MentionHighlightOverlayProps {
  text: string;
  agents: MentionAgentLike[];
  fileMentions?: FileMentionLike[];
  /** @host / @note registries for whole-token background highlighting. */
  mentionHosts?: MentionHostLike[];
  mentionNotes?: MentionNoteLike[];
  mentionModels?: MentionModelLike[];
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Whole-token background highlight classes for each @mention kind.
 * Every token is rendered as one indivisible inline unit (rounded + background)
 * so it stands out from ordinary prose in both the composer and chat history.
 */
export const MENTION_KIND_CLASS: Record<'agent' | 'file' | 'host' | 'note' | 'model', string> = {
  agent: 'rounded bg-indigo-500/15 px-0.5 font-semibold text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-300',
  file: 'rounded bg-emerald-500/15 px-0.5 font-semibold text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-300',
  host: 'rounded bg-sky-500/15 px-0.5 font-semibold text-sky-600 dark:bg-sky-400/20 dark:text-sky-300',
  note: 'rounded bg-amber-500/15 px-0.5 font-semibold text-amber-600 dark:bg-amber-400/20 dark:text-amber-300',
  model: 'rounded bg-violet-500/15 px-0.5 font-semibold text-violet-600 dark:bg-violet-400/20 dark:text-violet-300',
};

/**
 * Composer mirror variant: MUST NOT change glyph advance width or horizontal
 * position. `px-0.5` + `-mx-0.5` gives the background 2px breathing room while
 * cancelling the layout shift; `font-semibold` is forbidden here because bold
 * glyphs are wider than the textarea's 400-weight text and drift the caret
 * (2026-12-23 user report: "鼠标指针和文本出现了重叠").
 */
export const MENTION_KIND_CLASS_MIRROR: Record<'agent' | 'file' | 'host' | 'note' | 'model', string> = {
  agent: 'rounded bg-indigo-500/20 px-0.5 -mx-0.5 text-indigo-600 dark:bg-indigo-400/25 dark:text-indigo-300',
  file: 'rounded bg-emerald-500/20 px-0.5 -mx-0.5 text-emerald-600 dark:bg-emerald-400/25 dark:text-emerald-300',
  host: 'rounded bg-sky-500/20 px-0.5 -mx-0.5 text-sky-600 dark:bg-sky-400/25 dark:text-sky-300',
  note: 'rounded bg-amber-500/20 px-0.5 -mx-0.5 text-amber-600 dark:bg-amber-400/25 dark:text-amber-300',
  model: 'rounded bg-violet-500/20 px-0.5 -mx-0.5 text-violet-600 dark:bg-violet-400/25 dark:text-violet-300',
};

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

/** Render plain text with every resolved @mention as a whole, background-colored unit. */
export const MentionSegments: React.FC<{
  text: string;
  agents?: MentionAgentLike[];
  fileMentions?: FileMentionLike[];
  mentionHosts?: MentionHostLike[];
  mentionNotes?: MentionNoteLike[];
}> = ({ text, agents = [], fileMentions = [], mentionHosts, mentionNotes }) => {
  const segments = useMemo(
    () => splitMentionSegments(text, agents, fileMentions, { hosts: mentionHosts, notes: mentionNotes }),
    [text, agents, fileMentions, mentionHosts, mentionNotes],
  );
  return <>{segments.map((segment, index) => segment.mention ? (
    <span
      key={index}
      data-mention-token={segment.text}
      data-mention-kind={segment.kind ?? 'agent'}
      className={MENTION_KIND_CLASS[segment.kind ?? 'agent']}
    >
      {segment.text}
    </span>
  ) : <Fragment key={index}>{segment.text}</Fragment>)}</>;
};

export const MentionHighlightOverlay = forwardRef<HTMLDivElement, MentionHighlightOverlayProps>(
  function MentionHighlightOverlay({ text, agents, fileMentions = [], mentionHosts, mentionNotes, mentionModels, className = '', style }, ref) {
    const segments = useMemo(
      () => splitMentionSegments(text, agents, fileMentions, { hosts: mentionHosts, notes: mentionNotes, models: mentionModels }),
      [text, agents, fileMentions, mentionHosts, mentionNotes, mentionModels],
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
            data-mention-kind={segment.kind ?? 'agent'}
            className={MENTION_KIND_CLASS_MIRROR[segment.kind ?? 'agent']}
          >
            {segment.text}
          </span>
        ) : <span key={index}>{segment.text}</span>)}
      </div>
    );
  },
);
