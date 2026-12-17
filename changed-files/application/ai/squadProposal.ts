/**
 * Smart-mode squad proposal: the lead (host) agent recommends *which* enabled
 * agents execute and *how* (parallel / sequential). The renderer shows the
 * proposal in the pre-dispatch confirmation card; nothing runs before the user
 * confirms. A deterministic local proposal is always available as fallback
 * (no host configured, CLI error, timeout, unparsable reply).
 */
import type { AiAssistantMode } from '../state/supervisorLayoutPrefs';
import { classifyTaskMode } from './taskRouter';

export interface SquadProposalAgent {
  id: string;
  name: string;
}

export interface SquadProposal {
  /** Validated against the enabled-agent id list — never trusts raw model output. */
  executorAgentIds: string[];
  parallel: boolean;
  /** Short human-readable rationale (host reply or local heuristic). */
  reason: string;
  /** `host` = lead agent reply, `local` = deterministic fallback. */
  source: 'host' | 'local';
}

export const SQUAD_PROPOSAL_SYSTEM = [
  '你是智能模式的主导 Agent。在任务真正执行前，只给出编队建议，不要执行任务。',
  '严格输出一个 JSON 对象（不要代码块、不要额外文字）：',
  '{"executorAgentIds":["agentId", ...],"parallel":true,"reason":"一句话说明理由"}',
  'executorAgentIds 必须来自用户消息中的可用 Agent id 列表，去重，最多 8 个；可以只选其中一部分。',
  'parallel=true 表示子任务相互独立可同时执行；parallel=false 表示有先后顺序/依赖，需顺序执行。',
  'reason 用中文，不超过 80 字。',
].join('\n');

/** Prompt for one headless host turn (system contract is sent separately). */
export function buildSquadProposalPrompt(input: {
  task: string;
  agents: SquadProposalAgent[];
  mode: AiAssistantMode;
}): string {
  const lines = input.agents.map((agent) => `- ${agent.id}：${agent.name}`);
  return [
    `【用户任务】\n${(input.task || '').trim().slice(0, 6000)}`,
    `【路由建议模式】${input.mode}`,
    `【可用执行 Agent（只能用这里的 id）】\n${lines.join('\n') || '（无）'}`,
    '请按系统提示的 JSON 契约给出执行 Agent 与执行方式建议。',
  ].join('\n\n');
}

function parseParallel(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (!text) return undefined;
    if (/^(true|1|yes|parallel|并行|同时)$/.test(text)) return true;
    if (/^(false|0|no|sequential|serial|顺序|串行)$/.test(text)) return false;
  }
  return undefined;
}

function collectIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        return String(obj.id ?? obj.agentId ?? obj.agent ?? '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

/**
 * Parse a host reply into a validated proposal. Accepts fenced / embedded JSON
 * and a few common key aliases; falls back to `null` when no agent id survives
 * validation so callers can switch to the local proposal.
 */
export function parseSquadProposal(
  raw: string,
  allowedAgentIds: readonly string[],
): SquadProposal | null {
  const text = (raw ?? '').trim();
  if (!text || allowedAgentIds.length === 0) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const objectMatch = (fence ? fence[1] : text).match(/\{[\s\S]*\}/);
  let obj: Record<string, unknown> | null = null;
  if (objectMatch) {
    try {
      const parsed = JSON.parse(objectMatch[0]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      /* fall through to line parsing */
    }
  }
  let ids: string[] = [];
  let parallel: boolean | undefined;
  let reason = '';
  if (obj) {
    ids = collectIds(obj.executorAgentIds ?? obj.agents ?? obj.executors ?? obj.executorAgentId);
    parallel = parseParallel(obj.parallel);
    if (parallel === undefined) parallel = parseParallel(obj.executionMode ?? obj.mode);
    const rawReason = obj.reason ?? obj.why ?? obj.explanation;
    if (typeof rawReason === 'string') reason = rawReason.trim().slice(0, 200);
  }
  if (ids.length === 0) {
    // Last chance: an explicit "并行/顺序" line plus @agent-style ids.
    const idLine = text.match(/executorAgentIds\s*[:：]\s*([^\n]+)/i);
    if (idLine) ids = collectIds(idLine[1].split(/[,，、\s]+/));
    if (parallel === undefined) parallel = parseParallel(/并行/.test(text) ? '并行' : /顺序|串行/.test(text) ? '顺序' : '');
  }
  const allowed = new Set(allowedAgentIds);
  const unique = [...new Set(ids.map((id) => String(id).trim()).filter((id) => allowed.has(id)))].slice(0, 8);
  if (unique.length === 0) return null;
  return {
    executorAgentIds: unique,
    parallel: parallel !== false,
    reason: reason || '主导 Agent 根据任务依赖给出以上编队建议',
    source: 'host',
  };
}

/** Deterministic fallback: every enabled agent joins, parallelism from routing. */
export function localSquadProposal(
  task: string,
  agentIds: readonly string[],
  mode: AiAssistantMode,
): SquadProposal {
  // Sequential routing wins (explicit "先…再…" / pipeline wording); otherwise
  // the default squad works in parallel.
  const parallel = mode !== 'supervisor' && classifyTaskMode(task).mode !== 'supervisor';
  return {
    executorAgentIds: [...new Set(agentIds.map((id) => String(id).trim()).filter(Boolean))],
    parallel,
    reason: parallel
      ? '默认由全部已启用 Agent 组队并行执行；主导 Agent 可在执行时按子任务再分配'
      : '任务存在先后依赖，默认由全部已启用 Agent 顺序执行',
    source: 'local',
  };
}
