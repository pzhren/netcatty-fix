/**
 * ProcessStepsGroup — 一轮执行过程的总折叠容器（2026-12-28 用户要求）。
 *
 * 把连续的工具调用 / 思考 / 短过渡说明收进一个总折叠按钮，默认只显示这一行
 * 「执行过程（使用 N 个工具）」，展开后直接看到内部全部明细。
 */

import { ChevronDown, ChevronRight, Layers } from 'lucide-react';
import React, { useState } from 'react';
import { useI18n } from '../../application/i18n/I18nProvider';

interface ProcessStepsGroupProps {
  toolCount: number;
  stepCount: number;
  children: React.ReactNode;
}

const ProcessStepsGroup: React.FC<ProcessStepsGroupProps> = ({ toolCount, stepCount, children }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <div
      className="min-w-0 rounded-lg border border-border/35 bg-muted/20 overflow-hidden"
      data-process-steps-group="true"
    >
      <button
        type="button"
        aria-expanded={open}
        data-process-steps-toggle="true"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground/80 hover:bg-muted/35 transition-colors select-none"
      >
        {open
          ? <ChevronDown size={13} className="shrink-0 text-muted-foreground/70" />
          : <ChevronRight size={13} className="shrink-0 text-muted-foreground/70" />}
        <Layers size={12} className="shrink-0 text-muted-foreground/65" />
        <span className="font-medium">
          {toolCount > 0
            ? t('ai.chat.processSteps', { n: String(toolCount) })
            : t('ai.chat.processStepsGeneric', { n: String(stepCount) })}
        </span>
      </button>
      {/* hidden 隐藏而不卸载：保留内部组件状态，展开时无需重建 */}
      <div hidden={!open} className="space-y-1.5 border-t border-border/25 px-3 py-2">
        {children}
      </div>
    </div>
  );
};

export default ProcessStepsGroup;
