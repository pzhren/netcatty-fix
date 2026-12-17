import React from 'react';
import { cn } from '../../lib/utils';
import {
  AGENT_ICON_VISUALS,
  resolveAgentIconKey,
  type AgentIconKey,
  type AgentIconSource,
} from '../../domain/agentIcon';

export type { AgentIconKey, AgentIconSource };

export const AgentIconBadge: React.FC<{
  agent: AgentIconSource | 'add-more';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'plain' | 'badge';
  /**
   * 去掉气泡底色与描边，只留图标本身（2026-12-08 用户要求：对话头像不要背景色）。
   * 其它地方（agent 选择器、编队、模型配置）仍用默认 badge。
   */
  transparent?: boolean;
  className?: string;
}> = ({ agent, size = 'md', variant = 'badge', transparent = false, className }) => {
  const iconKey = resolveAgentIconKey(agent);
  const visual = AGENT_ICON_VISUALS[iconKey];
  // 无底色时图标需要占满格子，否则 7x7 气泡里 3.5 的图标会显得过小。
  // sm 用 h-6 w-6（24px）以对齐对话里用户头像的 24px 圆形，避免一大一小。
  const transparentImageSize =
    size === 'xs'
      ? 'h-4 w-4'
      : size === 'sm'
        ? 'h-6 w-6'
        : size === 'lg'
          ? 'h-10 w-10'
          : 'h-8 w-8';
  const badgeSize =
    size === 'xs'
      ? 'h-4 w-4 rounded-sm'
      : size === 'sm'
        ? 'h-6 w-6 rounded-lg'
        : size === 'lg'
          ? 'h-10 w-10 rounded-xl'
          : 'h-8 w-8 rounded-lg';
  const imageSize =
    size === 'xs'
      ? 'h-3.5 w-3.5'
      : size === 'sm'
        ? 'h-3.5 w-3.5'
        : size === 'lg'
          ? 'h-5 w-5'
          : 'h-4 w-4';

  if (variant === 'plain') {
    return (
      <div
        aria-hidden="true"
        className={cn('shrink-0', imageSize, className)}
        style={{
          maskImage: `url(${visual.src})`,
          WebkitMaskImage: `url(${visual.src})`,
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'center',
          WebkitMaskPosition: 'center',
          backgroundColor: 'currentColor',
        }}
      />
    );
  }

  return (
    <div
      data-agent-badge=""
      data-agent-badge-transparent={transparent ? 'true' : undefined}
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden',
        transparent ? 'border-transparent bg-transparent' : 'border',
        badgeSize,
        !transparent && visual.badgeClassName,
        className,
      )}
    >
      <img
        src={visual.src}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn(
          transparent ? transparentImageSize : imageSize,
          // 去掉底色后深色 logo 在深色主题下会看不见，保留原有反色规则。
          visual.imageClassName,
        )}
      />
    </div>
  );
};

export default AgentIconBadge;

/**
 * Convenience wrapper: resolve the official brand icon straight from an agent
 * id (and optional display name) without materializing a full agent config.
 * `catty` maps to the builtin icon; anything else goes through the CLI
 * provider matchers (id like `discovered_codex` or name like "Codex CLI").
 */
export const AgentIdIconBadge: React.FC<{
  agentId: string;
  name?: string;
  icon?: string;
  command?: string;
  className?: string;
}> = ({ agentId, name, icon, command, className }) => {
  const source: AgentIconSource = {
    id: agentId,
    ...(name ? { name } : {}),
    ...(icon ? { icon } : {}),
    ...(command ? { command } : {}),
    type: agentId === 'catty' ? 'builtin' : 'external',
  };
  return <AgentIconBadge agent={source} size="xs" variant="plain" className={className} />;
};
