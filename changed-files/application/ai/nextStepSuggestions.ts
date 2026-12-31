/**
 * Build 3 short, clickable "next step" instructions after an assistant reply
 * (2026-12-28 user request: pill buttons above the composer, click to paste
 * into the input box without auto-sending).
 *
 * Pure local heuristics — NO extra LLM round-trip (keeps zero latency / zero
 * token cost, and never stalls on slow headless turns).
 */

const MAX_SUGGESTION_LEN = 30;
const MIN_SUGGESTION_LEN = 4;

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '\n') // drop fenced code blocks
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .trim();
}

function cleanCandidate(raw: string): string | null {
  let text = raw
    .replace(/^[\s>*\-•·]+/, '')
    .replace(/^(?:\d+)[.、)）:：]\s*/, '')
    .trim();
  // Strip stacked lead-ins repeatedly, e.g. "下一步你可以：" → strip 下一步 → strip 你可以 → ''.
  const leadRe = /^(?:下一步|接下来|后续(?:步骤)?|建议|你可以|也可以|可以|不妨)\s*[:：，,]?\s*/;
  for (let i = 0; i < 4; i++) {
    const next = text.replace(leadRe, '');
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[。.;；:：，,\s]+$/g, '').trim();
  if (!text) return null;
  if (/^[?？]/.test(text) || text.includes('?') || text.includes('？')) return null;
  if (text.length > MAX_SUGGESTION_LEN) {
    // Split by comma/semicolon and pick an ACTION clause — never a completion
    // report clause ("…都已落盘") and never a bare trailing adverbial fragment
    // ("先用纯 CPU 跑通结构" loses the subject of the main task).
    const isReportClause = (c: string) => /(?:已(?:经)?(?:完整)?(?:完成|落盘|执行完|跑完|通过)|全部通过|均已通过|还等.*拍板)/.test(c);
    const rawClauses = text.split(/[，,；;]/).map((c) => c.trim()).filter(Boolean);
    const firstClause = rawClauses[0] ?? text;
    // If the opening main clause carries the real task but is too long, try
    // dropping parenthetical notes; if still too long, reject rather than
    // emitting a subject-less fragment from later clauses.
    const mainUnwrapped = firstClause.replace(/[（(][^（）()]*[）)]/g, '').replace(/\s+/g, ' ').trim();
    if (firstClause.length > MAX_SUGGESTION_LEN && !isReportClause(firstClause)) {
      if (mainUnwrapped.length >= MIN_SUGGESTION_LEN && mainUnwrapped.length <= MAX_SUGGESTION_LEN) {
        text = mainUnwrapped;
      } else {
        return null;
      }
    } else {
      const clauses = rawClauses
        .map((c) => c.replace(/^(?:现在可以|可以随时|如果主人.*现在|可以|请先|请)\s*/, '').trim())
        .filter((c) => c.length >= MIN_SUGGESTION_LEN && c.length <= MAX_SUGGESTION_LEN && !isReportClause(c));
      const verbRe = /(?:渲染|运行|执行|推进|启动|验证|修改|检查|整理|打包|装机|排查|测试|生成|修复|录制|导入|对比)/;
      const actionClauses = clauses.filter((c) => verbRe.test(c));
      const chosen = actionClauses[0] ?? clauses[0];
      if (!chosen) return null;
      text = chosen;
    }
  }
  if (text.length < MIN_SUGGESTION_LEN) return null;
  // Reject pure headings, result/status tags ("任务目标：完全成功 ✅") and timestamps.
  if (/^(?:总结|说明|原因|分析|结果|概述|背景|结论)$/.test(text)) return null;
  if (/✅|✔️|🎉|✓/.test(text)) return null;
  if (/^(?:跑完)?时间\s*[:：]|^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  // Reject completion reports that merely mention "下一步计划已执行完".
  if (/(?:计划已执行完|已全部完成|校验全部通过|全部执行完毕)/.test(text)) return null;
  if (/[:：](?:\s*完全)?(?:成功|失败|通过|完成|达标)$/.test(text)) return null;
  return text;
}

function extractExplicitSuggestions(replyText: string): string[] {
  const stripped = stripMarkdown(replyText);
  const lines = stripped.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];

  // First pass: sentences explicitly stating a next step. Do NOT match bare
  // "下一步" inside "下一步计划已执行完" (that is a progress report).
  const explicitLead = /(?:下一步\s*[:：]|下一步(?:建议|你可以|可以|优先|应该)|接下来\s*[:：]|接下来(?:建议|你可以|可以|优先|应该)|建议你|建议优先|你可以|也可以|不妨|后续可以)/;
  for (const line of lines) {
    if (!explicitLead.test(line)) continue;
    for (const part of line.split(/[。;；]/)) {
      if (!explicitLead.test(part)) continue;
      const candidate = cleanCandidate(part);
      if (candidate && !out.includes(candidate)) out.push(candidate);
      if (out.length >= 3) return out;
    }
  }

  // Second pass: numbered/bulleted items ONLY inside a dedicated "下一步" section
  // (previously any bullet anywhere in a reply mentioning 下一步 got picked up,
  // causing summary items like "物理与任务目标：完全成功 ✅" to show as actions).
  if (out.length < 3) {
    let inSection = false;
    for (const line of lines) {
      if (/^#{1,4}\s*/.test(line) && inSection && !/(?:下一步|后续步骤|接下来)/.test(line)) {
        inSection = false;
        continue;
      }
      if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:下一步(?:建议|你可以|可以)?|后续步骤|建议后续)(?:\*\*)?\s*[:：]\s*$/.test(line) || /^(?:#{1,4}\s*)?(?:\*\*)?(?:下一步|后续步骤)(?:\*\*)?\s*$/.test(line)) {
        inSection = true;
        continue;
      }
      if (!inSection) continue;
      if (!/^(?:\d+[.、)]|[-*•])\s*/.test(line)) continue;
      const candidate = cleanCandidate(line);
      if (candidate && !out.includes(candidate)) out.push(candidate);
      if (out.length >= 3) return out;
    }
  }

  return out;
}

function contextualFallbacks(replyText: string, userText: string): string[] {
  const text = `${replyText}\n${userText}`;
  const pool: string[] = [];

  if (/(装机|打包|部署|发布|稳定版|安装包)/.test(text)) {
    pool.push('把这次改动装机并验证效果');
  }
  if (/(报错|错误|异常|失败|bug|crash|error)/i.test(text)) {
    pool.push('继续排查还有没有类似的问题');
  }
  if (/(测试|验证|单测|端到端|回归)/.test(text)) {
    pool.push('把真机测试也完整跑一遍');
  }
  if (/(改动|修复|实现|修改|优化|重构|代码|组件|功能)/.test(text)) {
    pool.push('把这次改动整理成一份更新说明');
  }
  if (/(性能|慢|卡顿|延迟|内存|占用)/.test(text)) {
    pool.push('实测一下优化前后的性能对比');
  }
  if (/(文档|说明|README|readme)/.test(text)) {
    pool.push('把相关文档同步更新一下');
  }
  if (/(界面|样式|UI|按钮|布局|颜色)/.test(text)) {
    pool.push('截图看看调整后的界面效果');
  }

  // Universal fallbacks to guarantee 3 options.
  pool.push(
    '检查一下这次改动还有没有遗漏的边界情况',
    '继续推进下一步并验证结果',
    '把刚才的方案再细化成具体执行步骤',
  );

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of pool) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= 3) break;
  }
  return result;
}

export function buildNextStepSuggestions(input: {
  replyText: string;
  userText?: string;
  maxCount?: number;
}): string[] {
  const maxCount = input.maxCount ?? 3;
  if (!input.replyText || input.replyText.trim().length < 8) return [];

  const explicit = extractExplicitSuggestions(input.replyText);
  if (explicit.length >= maxCount) return explicit.slice(0, maxCount);

  const out = [...explicit];
  for (const item of contextualFallbacks(input.replyText, input.userText ?? '')) {
    const dup = out.some((s) => s.toLowerCase() === item.toLowerCase() || s.includes(item) || item.includes(s));
    if (!dup) out.push(item);
    if (out.length >= maxCount) break;
  }
  return out.slice(0, maxCount);
}
