/**
 * Semantic execution-mode router (2026-12-10 用户要求).
 *
 * 模式判定（监管 / 自主 / 协作）不再由字符串规则（长度、分句数、关键词）拍板，
 * 而是交给主代理大模型按**语义意图**判断。历史教训：纯规则会把
 * 「在吗？今天几号？天气如何」（12 字、3 个问号）误判成自主模式。
 *
 * 实现复用既有 headless 链路 {@link runSupervisorBrainViaSdkAgent}（编队提议同款），
 * 以 observer 权限、无终端作用域跑一个纯判断 turn，只让模型输出一个 JSON。
 * 任何失败（无主代理 / 桥不可用 / 超时 / 无法解析）都保守兜底到 `auto`，
 * 绝不把短句误判成自主 / 协作。
 */
import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import type { AIPermissionMode } from '../../infrastructure/ai/types';
import { runSupervisorBrainViaSdkAgent } from '../state/supervisorBrain';

export type SemanticMode = 'auto' | 'supervisor' | 'collab';

export interface SemanticModeDecision {
  mode: SemanticMode;
  /** 主代理给出的一句话理由（可能为空）。 */
  reason: string;
  /** `brain` = 主代理语义判断；`fallback` = 保守兜底（auto）。 */
  source: 'brain' | 'fallback';
}

/**
 * System contract：强调按语义意图判定，明确禁止按长度 / 标点 / 分句数判断。
 * 这段是纠偏的关键——旧规则正是因为"3 个问号 = 结构化"才误判。
 */
export const SEMANTIC_MODE_SYSTEM = [
  '你是执行模式路由器。你只根据任务的【语义意图】判断该用哪种执行模式。',
  '严禁按句子长短、字数、标点个数或分句数量来判断；一句里问了几个问题不代表任务复杂。',
  '严格输出一个 JSON 对象（不要代码块、不要任何额外文字）：',
  '{"mode":"auto|supervisor|collab","reason":"一句话中文理由"}',
  '判定标准（按语义，不按形式）：',
  '- auto（监管模式）：单轮即可回答或完成的简单问答、闲聊、查询、翻译、改写、单点小修改。即使一句话里连问几个独立小问题，也仍是 auto。',
  '- supervisor（自主模式）：需要多步骤、有前后依赖、要自主规划并持续推进较久的复杂任务，例如“先调研依赖，再重构，最后写迁移文档”。',
  '- collab（协作模式）：能明确拆成多个相互独立、可同时进行的子任务，例如“同时对三台服务器做巡检”“分别分析 A、B、C 并各出一份报告”。',
  '拿不准时一律选 auto。reason 用中文，不超过 60 字。',
].join('\n');

/** One headless mode-decision turn. */
export function buildSemanticModePrompt(task: string): string {
  return [
    `【用户任务】\n${(task ?? '').trim().slice(0, 6000)}`,
    '请只输出模式判定的 JSON。',
  ].join('\n\n');
}

const VALID_MODES: readonly SemanticMode[] = ['auto', 'supervisor', 'collab'];

function coerceMode(value: unknown): SemanticMode | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  // 容忍常见别名，但只映射到三种合法模式。
  if (/^(auto|simple|direct|监管|单轮|简单)$/.test(text)) return 'auto';
  if (/^(supervisor|autonomous|自主|监督)$/.test(text)) return 'supervisor';
  if (/^(collab|collaborative|parallel|协作|并行)$/.test(text)) return 'collab';
  return VALID_MODES.includes(text as SemanticMode) ? (text as SemanticMode) : null;
}

/**
 * Parse the host reply into a validated decision. Accepts fenced / embedded
 * JSON and a bare mode token; returns `null` when nothing valid survives.
 */
export function parseSemanticMode(raw: string): SemanticModeDecision | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const objectMatch = (fence ? fence[1] : text).match(/\{[\s\S]*\}/);
  let mode: SemanticMode | null = null;
  let reason = '';
  if (objectMatch) {
    try {
      const parsed = JSON.parse(objectMatch[0]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        mode = coerceMode((parsed as Record<string, unknown>).mode);
        const rawReason = (parsed as Record<string, unknown>).reason;
        if (typeof rawReason === 'string') reason = rawReason.trim().slice(0, 120);
      }
    } catch {
      /* fall through to bare-token parsing */
    }
  }
  if (!mode) mode = coerceMode(text);
  if (!mode) return null;
  return { mode, reason, source: 'brain' };
}

/** Conservative fallback: simple single-turn, never misroutes a short ask. */
export function fallbackModeDecision(): SemanticModeDecision {
  return { mode: 'auto', reason: '', source: 'fallback' };
}

export interface HostAgentForMode {
  agent: ExternalAgentConfig;
  modelId: string;
}

/** Resolve the configured lead/host agent (same one the squad proposal uses). */
export function resolveHostAgentForMode(params: {
  externalAgents: readonly ExternalAgentConfig[] | undefined;
  agentModelMap: Record<string, string> | undefined;
  hostAgentId: string | undefined;
}): HostAgentForMode | null {
  const host = (params.externalAgents ?? []).find((agent) =>
    agent.id === params.hostAgentId && agent.enabled !== false && agent.available !== false);
  if (!host) return null;
  return { agent: host, modelId: params.agentModelMap?.[host.id] || '' };
}

/**
 * 语义判定的候选主代理列表：配置的主持 agent 优先，其余已启用可用 agent 兜底。
 *
 * 2026-12-22 用户要求「根治主代理」：实测某些 host（如 codex app-server +
 * doubao/auto/medium）observer 下 headless turn 只吐 reasoning 或干脆空结果，
 * 单次调用会稳定兜底 auto。语义判断仍全部由主代理大模型完成（不退回规则），
 * 但换一个可用主代理重试就能拿到真实决策。
 */
export function resolveSemanticModeHosts(params: {
  externalAgents: readonly ExternalAgentConfig[] | undefined;
  agentModelMap: Record<string, string> | undefined;
  hostAgentId: string | undefined;
}): HostAgentForMode[] {
  const candidates = (params.externalAgents ?? []).filter((agent) =>
    agent.enabled !== false && agent.available !== false);
  const ordered = [...candidates].sort((a, b) => {
    const aHost = a.id === params.hostAgentId ? 0 : 1;
    const bHost = b.id === params.hostAgentId ? 0 : 1;
    return aHost - bHost;
  });
  const seen = new Set<string>();
  return ordered
    .filter((agent) => {
      if (seen.has(agent.id)) return false;
      seen.add(agent.id);
      return true;
    })
    .map((agent) => ({ agent, modelId: params.agentModelMap?.[agent.id] || '' }));
}

export interface RequestSemanticModeParams {
  task: string;
  /** 首选主代理（兼容旧调用方）。 */
  host: HostAgentForMode | null;
  /** 候选主代理列表（含 host）；逐个尝试直到拿到合法语义决策。 */
  hosts?: HostAgentForMode[];
  permissionMode?: AIPermissionMode;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * 纯判断 turn 的最大等待预算。此前 25s 超时 + 外部 CLI 冷启动开销 ≈ 30s，
 * 用户会感觉「点了发送但半分钟没反应」。超时立即兜底 auto 送出，不卡消息。
 */
export const SEMANTIC_MODE_TIMEOUT_MS = 8_000;

/**
 * Ask a main agent to decide the execution mode by semantics.
 * Never throws: on any failure returns the conservative `auto` fallback.
 *
 * 流式提前返回：一旦模型吐出的文本已能解析出合法模式 JSON，立刻中止剩余
 * headless turn 并返回决策，不必等 CLI 收尾/进程退出。语义判断仍由主代理完成。
 *
 * 候选兜底（2026-12-22 根治主代理）：某些主代理的 headless turn 在 observer 下
 * 只吐 reasoning 或返回空结果，单次调用必然兜底 auto。现在并行尝试所有候选，
 * 任一 agent 给出合法决策即中止其余 turn 并返回；全部失败才保守兜底 auto。
 * 并行而非串行：避免「逐台超时」把发送又拖回 30s。
 */
export async function requestSemanticMode(
  params: RequestSemanticModeParams,
): Promise<SemanticModeDecision> {
  const candidates = params.hosts?.length
    ? params.hosts
    : (params.host ? [params.host] : []);
  if (candidates.length === 0) return fallbackModeDecision();

  const raceController = new AbortController();
  const forwardOuterAbort = () => raceController.abort(params.signal?.reason);
  if (params.signal) {
    if (params.signal.aborted) raceController.abort(params.signal.reason);
    else params.signal.addEventListener('abort', forwardOuterAbort, { once: true });
  }

  try {
    return await new Promise<SemanticModeDecision>((resolve) => {
      let settled = false;
      const finish = (decision: SemanticModeDecision | null) => {
        if (settled) return;
        settled = true;
        raceController.abort(); // 取消其余候选 turn
        resolve(decision ?? fallbackModeDecision());
      };
      let remaining = candidates.length;
      for (const host of candidates) {
        void decideWithHost(host, {
          ...params,
          signal: raceController.signal,
        }).then((decision) => {
          if (decision) finish(decision);
          else if (--remaining === 0) finish(null);
        }).catch(() => {
          if (--remaining === 0) finish(null);
        });
      }
    });
  } finally {
    params.signal?.removeEventListener('abort', forwardOuterAbort);
  }
}

/** One classification attempt against a single main agent. */
async function decideWithHost(
  host: HostAgentForMode,
  params: RequestSemanticModeParams,
): Promise<SemanticModeDecision | null> {
  const controller = new AbortController();
  // text 与 reasoning 都参与解析：部分模型把最终 JSON 只写进 reasoning channel。
  const early = { decision: null as SemanticModeDecision | null, text: '', thinking: '' };
  const tryParse = (source: string) => {
    if (early.decision) return;
    const parsed = parseSemanticMode(source);
    if (parsed) {
      early.decision = parsed;
      controller.abort();
    }
  };
  const forwardAbort = () => controller.abort(params.signal?.reason);
  if (params.signal) {
    if (params.signal.aborted) controller.abort(params.signal.reason);
    else params.signal.addEventListener('abort', forwardAbort, { once: true });
  }
  try {
    const raw = await runSupervisorBrainViaSdkAgent(
      host.agent,
      host.modelId,
      SEMANTIC_MODE_SYSTEM,
      buildSemanticModePrompt(params.task),
      controller.signal,
      (delta) => { early.text += delta; tryParse(early.text); },
      // 纯判断 turn：只读权限 + 无终端作用域 + 无工具面。
      // 注入 Netcatty MCP 工具面会让 observer 下的模型尝试被拒工具并空转 ~21s。
      { permissionMode: params.permissionMode ?? 'observer' },
      {
        timeoutMs: params.timeoutMs ?? SEMANTIC_MODE_TIMEOUT_MS,
        noTools: true,
      },
      (delta) => { early.thinking += delta; tryParse(early.thinking); },
    );
    if (early.decision) return early.decision;
    return parseSemanticMode(raw)
      ?? parseSemanticMode(early.text)
      ?? parseSemanticMode(early.thinking);
  } catch {
    // 提前 abort / 超时 / 该 agent 空结果：拿走已解析出的决策，否则交给下一个候选。
    return early.decision
      ?? parseSemanticMode(early.text)
      ?? parseSemanticMode(early.thinking);
  } finally {
    params.signal?.removeEventListener('abort', forwardAbort);
  }
}
