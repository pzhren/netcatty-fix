import React from 'react';

/**
 * AI Workbench mascot: a friendly robot.
 *
 * Replaces the gradient "dashboard badge" everywhere the workbench used to be
 * branded by a made-up glyph — the rail header, the root tab strip and the
 * welcome heading. A robot reads as "AI assistant" instantly and, unlike a
 * gradient badge, it belongs to the same line-icon family as the other root
 * tabs (FolderLock / Activity / Folder).
 *
 * Two tones are baked into one component:
 *   tone="color"  – colored face + cyan antenna + amber cheeks (matches the
 *                   `.ti-*` semantics used by the other root-tab icons)
 *   tone="muted"  – every part resolves to `currentColor`, so the caller's
 *                   text color drives it (tab inactive state, monochrome mode)
 * `currentColor` for the outline means both tones inherit hover/active colors
 * without extra props.
 */
export type WorkbenchRobotTone = 'color' | 'muted';

export const WorkbenchRobotIcon: React.FC<{
  size?: number;
  tone?: WorkbenchRobotTone;
  className?: string;
  title?: string;
}> = ({ size = 18, tone = 'color', className, title }) => {
  const color = tone === 'color';
  const face = color ? '#A5B4FC' : 'currentColor';
  const faceOpacity = color ? 0.55 : 0.16;
  const antenna = color ? '#22B8CF' : 'currentColor';
  const cheek = color ? '#F59E0B' : 'currentColor';
  const cheekOpacity = color ? 0.9 : 0.35;
  const eye = color ? '#312E81' : 'currentColor';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={title || 'AI Workbench'}
      data-ai-workbench-brand-icon="true"
      data-ai-workbench-robot={tone}
      style={{ display: 'block', flexShrink: 0 }}
    >
      {/* Antenna: stem + bulb */}
      <path
        d="M12 3.6V6.1"
        stroke={antenna}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="12" cy="2.7" r="1.25" fill={antenna} />

      {/* Head shell */}
      <rect
        x="3.6"
        y="6.1"
        width="16.8"
        height="14.3"
        rx="4.1"
        fill={face}
        fillOpacity={faceOpacity}
        stroke="currentColor"
        strokeWidth="1.6"
      />

      {/* Eyes */}
      <circle cx="8.9" cy="11.9" r="1.45" fill={eye} />
      <circle cx="15.1" cy="11.9" r="1.45" fill={eye} />

      {/* Smile */}
      <path
        d="M9.4 15.35C10.15 16.35 11 16.85 12 16.85C13 16.85 13.85 16.35 14.6 15.35"
        stroke={eye}
        strokeWidth="1.5"
        strokeLinecap="round"
      />

      {/* Ear pods */}
      <rect x="2.05" y="10.4" width="1.7" height="4.2" rx="0.85" fill="currentColor" />
      <rect x="20.25" y="10.4" width="1.7" height="4.2" rx="0.85" fill="currentColor" />

      {/* Cheek blush */}
      <ellipse cx="6.85" cy="14.75" rx="1.05" ry="0.72" fill={cheek} fillOpacity={cheekOpacity} />
      <ellipse cx="17.15" cy="14.75" rx="1.05" ry="0.72" fill={cheek} fillOpacity={cheekOpacity} />
    </svg>
  );
};

export default WorkbenchRobotIcon;
