/**
 * supervisorBrain — the "thinking" half of the Supervisor Agent (think mode).
 *
 * It reuses the app's currently-selected AI Provider (the exact same model the
 * user chats with) to decide the next instruction each round: it reads the goal,
 * the running transcript and the last assistant reply, reasons about them, and
 * returns a short thought (shown in the transcript) plus the next instruction to
 * dispatch to the main conversation Agent. When it judges the goal achieved it
 * sets `done` and the runtime finishes the run.
 *
 * The brain is renderer-side on purpose: that is where the active provider config
 * and the Vercel AI SDK model factory (`createModelFromConfig`) already live, so
 * no extra credentials or main-process plumbing are needed.
 */

import { generateText, streamText } from 'ai';
import type { AIConfigValue } from '../../components/terminalLayer/TerminalLayerSupport';
import type {
  AIPermissionMode,
  AIToolIntegrationMode,
  ExternalAgentConfig,
  ProviderConfig,
} from '../../infrastructure/ai/types';
import { createModelFromConfig } from '../../infrastructure/ai/sdk/providers';
import { runSdkAgentTurn, type DefaultTargetSessionHint } from '../../infrastructure/ai/sdkAgentAdapter';
import type { AITerminalSessionInfo } from '../../domain/buildAITerminalSessionInfo';
import { getNetcattyBridge } from '../../infrastructure/ai/aiChatStreamingSupport';
import type {
  SupervisorBrainInput,
  SupervisorBrainResult,
  SupervisorBrainStep,
} from '../../infrastructure/ai/supervisorTypes';
import {
  clipBrainSummary,
  isSupervisorRoundVerdict,
  type SupervisorBrainDriver,
  type SupervisorBrainDriverContext,
  type SupervisorRoundVerdict,
} from '../../infrastructure/ai/supervisorBrainDriver';
import type { SupervisorAdviceTurnInput } from './supervisorAdvice';
import type { SupervisorBrainModelChoice } from './supervisorLayoutPrefs';

const SUPERVISOR_SYSTEM_PROMPT = [
  '你是一个严谨的「监管 Agent」，负责监督一个任务 Agent 完成任务，是用户与任务 Agent 之间的中间 Agent。',
  '你是监督者和分析者，不是任务清单复读机。你拥有与任务 Agent 相同的最高权限（auto 档）：',
  '给出判断之前，你可以也应该通过工具只读核查项目代码、运行配置与实验记录，',
  '也可以查询任务 Agent 所在的主机/会话环境（如 get_environment、终端/SFTP 只读操作），不要凭上下文推测事实。',
  '',
  '【每轮的职责（按顺序）】',
  '1. 分析上一轮执行情况：对照任务目标，评估任务 Agent 实际完成了什么、哪里失败或偏离、证据（退出码/文件/日志）是否可信；',
  '2. 对出现的问题给出分析与指导：指出原因、纠偏方向、需要避免的坑；',
  '3. 只在需要推进时，给出下一步的「增量指令」。',
  '',
  '【指令纪律（重要）】',
  '- 指令是增量的：只写「下一小步要做的新动作」或「对偏差的纠正」。上一轮已经明确且仍在生效的约定不要重抄，',
  '  用一句引用代替（如「沿用上一轮的冒烟流程与验收口径」）；除非发生偏差需要纠偏，否则不要重述整个任务计划。',
  '- instruction 控制在 300 字以内；超过说明你在复述计划而不是下达增量指令。',
  '- 上一轮任务 Agent 无回复/超时（轮次结果为 timeout）时：不要原样重发同一条指令。先分析可能原因',
  '  （任务耗时超过等待上限？长任务应当改用 terminal_start 异步启动 + terminal_poll 轮询，而不是同步等待），',
  '  然后派发一条「查询进度/收尾检查」类的短指令；只有确认上一轮根本没开始时才重新派发。',
  '- 上一轮已成功完成的部分，直接采信并继续，不要要求重做。',
  '',
  '【输出格式】',
  '只输出一个 JSON 对象，不要有任何额外文字或代码块标记：',
  '{"thought": "对上一轮执行情况的分析与本轮决策理由（中文，2-5 句）", "summary": "一句话概括本轮结论（中文，≤40 字，供折叠卡片展示）", "roundVerdict": "pass | plan_defect | execution_defect", "instruction": "下一步派发的增量指令（中文，简短、具体、可执行）", "done": false}',
  'roundVerdict 是对上一轮的验收裁定：执行方按指令正确完成→pass；执行方做错→execution_defect；',
  '是任务卡/计划本身写错（验收标准遗漏、约束冲突）→plan_defect。拿不准时默认 pass。',
  '当任务目标已经确认达成、或继续推进已无意义（如反复失败且无新信息）时，把 done 设为 true，instruction 留空字符串。',
].join('\n');

function resolveCattyTarget(aiConfig: AIConfigValue): { provider: ProviderConfig | undefined; modelId: string } {
  const trim = (value: string | undefined | null): string => (value ?? '').trim();
  const activeProvider = aiConfig.providers.find((p) => p.id === aiConfig.activeProviderId);
  const overrideId = aiConfig.agentProviderMap?.['catty'];
  const overrideProvider = overrideId
    ? aiConfig.providers.find((cfg) => cfg.id === overrideId)
    : undefined;
  const effectiveProvider = overrideProvider ?? activeProvider;
  const modelId = overrideProvider
    ? trim(aiConfig.agentModelMap?.['catty']) || trim(overrideProvider.defaultModel)
    : trim(effectiveProvider?.defaultModel) || trim(aiConfig.activeModelId);
  return { provider: effectiveProvider, modelId };
}

const TRANSCRIPT_INSTRUCTION_CLIP = 240;
const TRANSCRIPT_REPLY_CLIP = 600;
const LAST_REPLY_CLIP = 3000;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

const RESULT_LABEL: Record<string, string> = {
  complete: '已完成',
  timeout: '等待超时（任务 Agent 未在时限内回复）',
  failed: '失败',
  empty: '空回复',
  error: '错误',
};

function buildUserPrompt(input: SupervisorBrainInput): string {
  const lines: string[] = [];
  lines.push(`任务目标：${input.goal || '（未提供）'}`);
  lines.push(`当前轮次：第 ${input.round} 轮 / 上限 ${input.maxRounds} 轮`);
  if (input.initialPlan.trim()) {
    lines.push(`用户给出的初始计划/起点：\n${input.initialPlan.trim()}`);
  }
  // 研讨室产出的执行计划：作为总纲注入，但每轮只派发增量步骤。
  if (input.brief && input.brief.trim()) {
    lines.push(`已确认的执行计划（总纲；派发指令须服务于它，但每轮只下达增量步骤，不要全文重述）：\n${input.brief.trim()}`);
  }
  if (input.transcript.length > 0) {
    lines.push('已发生的对话（旧→新；指令与回复为摘要，最新一轮见下方完整回复）：');
    input.transcript.forEach((step: SupervisorBrainStep, index: number) => {
      const resultNote = step.result && step.result !== 'complete' && RESULT_LABEL[step.result]
        ? `（轮次结果：${RESULT_LABEL[step.result]}）`
        : '';
      lines.push(`  第 ${index + 1} 轮 · 监管指令摘要：${clip(step.instruction, TRANSCRIPT_INSTRUCTION_CLIP)}`);
      lines.push(`  第 ${index + 1} 轮 · 任务 Agent 回复摘要：${clip(step.reply, TRANSCRIPT_REPLY_CLIP) || '（无）'}${resultNote}`);
    });
  } else {
    lines.push('尚无历史对话（这是第一轮）。');
  }
  lines.push(
    input.lastReply
      ? `上一轮任务 Agent 的最新回复（完整）：\n${clip(input.lastReply, LAST_REPLY_CLIP)}`
      : '上一轮任务 Agent 暂无有效回复（可能等待超时或失败）。请按系统提示中的超时处理纪律分析原因，不要原样重发。',
  );
  lines.push('请基于以上信息：先分析上一轮执行情况，再给出下一步增量指令（或判定完成）的 JSON。');
  return lines.join('\n');
}

export function parseSupervisorBrainOutput(raw: string): SupervisorBrainResult {
  const text = raw.trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const json = JSON.parse(text.slice(start, end + 1)) as Partial<SupervisorBrainResult>;
      const instruction = typeof json.instruction === 'string' ? json.instruction.trim() : '';
      const thought = typeof json.thought === 'string' ? json.thought.trim() : '';
      const done = Boolean(json.done);
      const roundVerdict: SupervisorRoundVerdict | undefined = isSupervisorRoundVerdict(json.roundVerdict)
        ? json.roundVerdict
        : undefined;
      const summary = clipBrainSummary(json.summary);
      if (instruction || done) {
        return {
          thought: thought || (done ? '监管大脑判定任务已完成' : '（无显式分析）'),
          instruction: done ? '' : instruction,
          done,
          ...(roundVerdict ? { roundVerdict } : {}),
          ...(summary ? { summary } : {}),
        };
      }
    } catch {
      // fall through to fallback below
    }
  }
  // Model did not return structured JSON — treat the whole text as the instruction.
  return {
    thought: '（模型未返回结构化结果，已将其原文作为下一步指令）',
    instruction: text || '继续执行下一步',
    done: false,
  };
}

// Legacy name kept for in-repo callers; same function.
const parseBrainOutput = parseSupervisorBrainOutput;

/**
 * The default brain: the Catty model pool the user already chats with.
 * Behavior is byte-for-byte the legacy `runSupervisorBrain` path — the driver
 * wrapper exists so the runtime can later accept other brains (external CLI)
 * without changing its call sites.
 */
export function createCattyBrainDriver(
  aiConfig: AIConfigValue,
  modelOverride?: SupervisorBrainModelChoice | null,
): SupervisorBrainDriver {
  return {
    id: 'catty',
    async decide(
      input: SupervisorBrainInput,
      context?: SupervisorBrainDriverContext,
    ): Promise<SupervisorBrainResult> {
      return runSupervisorBrain(aiConfig, input, context?.abortSignal, modelOverride, context?.sdkRunner);
    },
  };
}

/**
 * Permissions for one supervisor headless SDK turn (brain decision + 研讨室
 * chat). By default the supervisor runs with the task Agent's tool scope and
 * the highest permission tier, so it acts as a true middle agent between the
 * user and the task Agent: it can read project code / experiment records and
 * interrogate the same hosts/sessions the task Agent works on.
 */
export interface SupervisorSdkTurnPermissions {
  /** Terminal sessions synced into the turn's Netcatty tool scope. */
  terminalSessions?: AITerminalSessionInfo[];
  /** The task Agent's session, surfaced as the default tool target. */
  defaultTargetSession?: DefaultTargetSessionHint;
  /** Defaults to 'auto' — the highest tier (Codex: danger-full-access + never-ask). */
  permissionMode?: AIPermissionMode;
  toolIntegrationMode?: AIToolIntegrationMode;
}

/** One supervisor "thinking" turn executed through an external CLI agent's
 * SDK backend (the same executable/login the task agent uses). Collects the
 * final text of a headless turn. The turn runs with the task Agent's tool
 * scope (see {@link SupervisorSdkTurnPermissions}) and the highest permission
 * tier by default, so Netcatty tools (get_environment, exec, SFTP, …) see the
 * sessions the task Agent works on instead of an empty scope. */
export interface SupervisorSdkTurnOptions {
  /**
   * Wall-clock budget for the whole turn. Default 120s — right for the
   * autonomous brain's JSON decision, far too short for a 研讨室 turn that
   * does real tool work (reading source, tailing logs), which then gets
   * silently truncated to whatever text was already streamed.
   */
  timeoutMs?: number;
  /**
   * Pure-classification turns (e.g. 语义模式路由) set this true: the turn must
   * emit a single JSON answer and must NOT be handed the Netcatty MCP tool
   * surface or its terminal-operations system context. Under observer mode a
   * tool-oriented prompt makes the model try denied tools, spin ~20s and often
   * end with no final text at all (「监管模型返回空结果」). See semanticModeRouter.
   */
  noTools?: boolean;
  /**
   * Encoded CLI session identity (`netcatty-sdk-session:…`) captured from a
   * previous turn — resume that CLI session instead of cold-starting a new
   * one, so prior tool results survive across discussion turns.
   */
  resumeIdentity?: string | null;
  /** Receives this turn's CLI session identity for later resume. */
  onSessionIdentity?: (identity: string) => void;
}

export async function runSupervisorBrainViaSdkAgent(
  agent: ExternalAgentConfig,
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  abortSignal?: AbortSignal,
  onDelta?: (delta: string) => void,
  permissions?: SupervisorSdkTurnPermissions,
  options?: SupervisorSdkTurnOptions,
  /** Reasoning/thinking stream — used by pure-classification callers whose
   *  model sometimes emits the final answer only as reasoning. */
  onThinkingDelta?: (delta: string) => void,
): Promise<string> {
  const bridge = getNetcattyBridge() as unknown as {
    aiSdkAgentStream?: (...args: unknown[]) => Promise<{ ok: boolean; error?: unknown }>;
    aiSdkAgentCleanup?: (chatSessionId: string) => Promise<unknown>;
    aiMcpUpdateSessions?: (sessions: unknown, chatSessionId: string) => Promise<unknown>;
  } | null;
  if (!bridge?.aiSdkAgentStream) {
    throw new Error('外部 Agent 桥不可用（bridge missing aiSdkAgentStream）');
  }
  const turnId = `supervisor-brain-${Date.now()}`;
  const chatSessionId = `${turnId}-${Math.random().toString(36).slice(2, 8)}`;
  // The SDK turn speaks "user message only": fold the system contract into the
  // front of the prompt.
  const prompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  let text = '';
  let failure: string | null = null;
  const controller = new AbortController();
  // Guard-rail: a thinking turn must never outlive the run-loop budget. The
  // budget is per-caller: brain decisions stay at 120s, 研讨室 turns get their
  // own (much larger) budget because they do real tool work.
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options?.timeoutMs ?? 120_000);
  if (abortSignal) {
    const forward = () => controller.abort(abortSignal.reason);
    if (abortSignal.aborted) controller.abort(abortSignal.reason);
    else abortSignal.addEventListener('abort', forward, { once: true });
  }
  try {
    // Sync the task Agent's session scope into this headless turn. Without it
    // every Netcatty tool answers "No hosts are available in the current scope".
    if (permissions?.terminalSessions?.length) {
      try {
        const syncResult = await bridge.aiMcpUpdateSessions?.(permissions.terminalSessions, chatSessionId);
        console.warn('[supervisor-scope] synced', permissions.terminalSessions.length, 'sessions into', chatSessionId, JSON.stringify(syncResult));
      } catch (syncErr) {
        console.warn('[supervisor-scope] sync failed', String(syncErr).slice(0, 120));
        // Best effort — tools fall back to an empty scope rather than failing the turn.
      }
    } else {
      console.warn('[supervisor-scope] NO sessions to sync — tools will see empty scope');
    }
    await runSdkAgentTurn(
      bridge as unknown as Record<string, (...args: unknown[]) => unknown>,
      turnId,
      chatSessionId,
      agent,
      prompt,
      {
        onTextDelta: (delta) => { text += delta; onDelta?.(delta); },
        onThinkingDelta: (delta) => { onThinkingDelta?.(delta); },
        onThinkingDone: () => {},
        onToolCall: () => {},
        onToolResult: () => {},
        onError: (message) => { failure = message; },
        onDone: () => {},
        // Capture the CLI session identity so the next discussion turn can
        // resume this session (prior tool results stay in the CLI context).
        onSessionId: (identity) => {
          if (identity) options?.onSessionIdentity?.(identity);
        },
      },
      controller.signal,
      undefined, // providerId — the agent backend authenticates itself
      modelId,
      options?.resumeIdentity || undefined, // existingSessionId — resume when the caller kept an identity
      undefined, // historyMessages
      undefined, // images
      permissions?.toolIntegrationMode,
      permissions?.defaultTargetSession,
      undefined, // userSkillsContext
      permissions?.permissionMode ?? 'auto',
      { noTools: options?.noTools === true },
    );
  } finally {
    clearTimeout(timeout);
    void bridge.aiSdkAgentCleanup?.(chatSessionId)?.catch?.(() => {});
  }
  if (failure) throw new Error(failure);
  let output = text.trim();
  // A budget timeout used to silently return the announcement-only prefix —
  // the exact "总是卡断" symptom. Make the truncation visible instead.
  if (timedOut && output) {
    output += '\n\n---\n（本轮达到时间上限被截断：Agent 可能仍在执行工具。点击「继续」让它接着做，或重新提问。）';
  }
  if (!output) {
    throw new Error(timedOut ? '研讨轮次超时：未返回任何内容' : '监管模型返回空结果');
  }
  return output;
}

/**
 * Resolve which provider + model the supervisor surfaces should call.
 * An explicit supervisor-model choice wins over the catty agent default; a
 * bare model-id override (shared model pool with the task agent) applies on
 * top of the app's current provider instead.
 */
function resolveBrainModel(
  aiConfig: AIConfigValue,
  modelOverride?: SupervisorBrainModelChoice | null,
): { provider: ProviderConfig | undefined; modelId: string } {
  const resolved = resolveCattyTarget(aiConfig);
  const overrideProvider = modelOverride?.providerId
    ? aiConfig.providers.find((cfg) => cfg.id === modelOverride.providerId)
    : undefined;
  const provider = overrideProvider ?? resolved.provider;
  const overrideModelId = modelOverride?.modelId?.trim() || '';
  const modelId = overrideModelId
    ? overrideModelId
    : overrideProvider
      ? (overrideProvider.defaultModel || '')
      : resolved.modelId;
  return { provider, modelId };
}

/** Run one supervisor "thinking" step against the app's active Provider. */
export async function runSupervisorBrain(
  aiConfig: AIConfigValue,
  input: SupervisorBrainInput,
  abortSignal?: AbortSignal,
  modelOverride?: SupervisorBrainModelChoice | null,
  sdkRunner?: (systemPrompt: string, userPrompt: string, abortSignal?: AbortSignal) => Promise<string>,
): Promise<SupervisorBrainResult> {
  const userPrompt = buildUserPrompt(input);
  // Route through the external CLI agent backend when the picked model comes
  // from that agent's model pool (shared pool with the task agent).
  if (modelOverride?.agentId && modelOverride.modelId && sdkRunner) {
    return parseBrainOutput(await sdkRunner(SUPERVISOR_SYSTEM_PROMPT, userPrompt, abortSignal));
  }
  const { provider, modelId } = resolveBrainModel(aiConfig, modelOverride);
  if (!provider || !modelId) {
    throw new Error('no active provider/model for supervisor brain');
  }
  const model = createModelFromConfig({ ...provider, defaultModel: modelId }, {
    chatSessionId: `supervisor-brain-${Date.now()}`,
  });
  const result = await generateText({
    model,
    system: SUPERVISOR_SYSTEM_PROMPT,
    prompt: userPrompt,
    temperature: 0.4,
    maxOutputTokens: 900,
    abortSignal,
    timeout: 120_000,
  });
  return parseBrainOutput(result.text);
}

/**
 * The external-CLI brain: one headless SDK turn against an external agent
 * (codex / claude / dsh / …) using the SAME snapshot-shaped prompt and JSON
 * decision contract as the Catty brain — only the backend differs. The CLI
 * session identity is captured so consecutive brain turns resume the same
 * CLI context (prior tool results survive), and it is intentionally NOT
 * reused across runs (per sdkSessionIdentity: threads cannot cross runtimes).
 *
 * The supervisor.* orchestration tool surface (plan/dispatch/verdict as real
 * tools) is a later increment; this driver decides from the snapshot alone,
 * which the state machine routes — the loop/budget stay in the state machine.
 */
export interface ExternalCliBrainDriverOptions {
  /** Wall-clock budget for one decision turn (default 120s). */
  timeoutMs?: number;
  /** Receives each turn's CLI session identity for resume. */
  onSessionIdentity?: (identity: string) => void;
}

export function createExternalCliBrainDriver(
  agent: ExternalAgentConfig,
  modelId: string,
  permissions?: SupervisorSdkTurnPermissions,
  options?: ExternalCliBrainDriverOptions,
): SupervisorBrainDriver {
  let resumeIdentity: string | null = null;
  return {
    id: `external-cli:${agent.id}`,
    async decide(
      input: SupervisorBrainInput,
      context?: SupervisorBrainDriverContext,
    ): Promise<SupervisorBrainResult> {
      const userPrompt = buildUserPrompt(input);
      const raw = await runSupervisorBrainViaSdkAgent(
        agent,
        modelId,
        SUPERVISOR_SYSTEM_PROMPT,
        userPrompt,
        context?.abortSignal,
        undefined,
        permissions,
        {
          timeoutMs: options?.timeoutMs,
          resumeIdentity,
          onSessionIdentity: (identity) => {
            resumeIdentity = identity;
            options?.onSessionIdentity?.(identity);
          },
        },
      );
      const result = parseBrainOutput(raw);
      // Decision contract: a non-JSON, verdict-less output from a CLI that
      // never even produced an instruction is treated as a contract failure
      // so the resilient wrapper can retry / degrade (see below).
      if (!result.roundVerdict && !result.done && !result.instruction) {
        throw new Error('external brain returned no usable decision');
      }
      return result;
    },
  };
}

/**
 * Degradation ladder wrapper: run the primary brain; on an infrastructure or
 * decision-contract failure retry once (fresh turn), then fall back to the
 * secondary driver (typically Catty) for this decision only — the run never
 * stops because a brain misbehaved. `onDegrade` lets the runtime surface a
 * transcript note about the downgrade.
 */
export function createResilientBrainDriver(
  primary: SupervisorBrainDriver,
  fallback: SupervisorBrainDriver,
  onDegrade?: (reason: string) => void,
): SupervisorBrainDriver {
  return {
    id: `resilient:${primary.id}->${fallback.id}`,
    async decide(input, context): Promise<SupervisorBrainResult> {
      let firstError: string | null = null;
      try {
        return await primary.decide(input, context);
      } catch (err) {
        firstError = err instanceof Error ? err.message : String(err);
      }
      try {
        return await primary.decide(input, context);
      } catch (err) {
        const secondError = err instanceof Error ? err.message : String(err);
        onDegrade?.(`监管大脑 ${primary.id} 连续两次决策失败（${firstError} / ${secondError}），本轮降级到 ${fallback.id}`);
        return fallback.decide(input, context);
      }
    },
  };
}

/** Flatten a discussion into the single-prompt shape CLI agent backends take. */
function flattenAdvicePrompt(input: SupervisorAdviceTurnInput): string {
  const turns = input.messages.map((message) => (
    `${message.role === 'user' ? '用户' : '监督 Agent（你）'}：${message.content}`
  ));
  return [...turns, '请以「监督 Agent · 研讨模式」的身份继续这段对话。'].join('\n\n');
}

/**
 * One "研讨室" turn: a plain streaming chat against the same model the
 * supervisor uses, but with the discussion persona instead of the JSON
 * decision contract. Deltas are forwarded so the side panel can paint tokens
 * as they arrive (the whole point is a conversation, not a batch job).
 */
export async function runSupervisorAdviceTurn(
  aiConfig: AIConfigValue,
  input: SupervisorAdviceTurnInput,
  modelOverride?: SupervisorBrainModelChoice | null,
  sdkRunner?: (
    systemPrompt: string,
    userPrompt: string,
    onDelta: (delta: string) => void,
    abortSignal?: AbortSignal,
    /**
     * The newest user message only. When the runner resumes a CLI session
     * that already holds the earlier discussion, it sends just this instead
     * of re-sending the whole flattened transcript.
     */
    latestUserText?: string,
  ) => Promise<string>,
): Promise<string> {
  if (modelOverride?.agentId && modelOverride.modelId && sdkRunner) {
    const latestUserText = [...input.messages]
      .reverse()
      .find((message) => message.role === 'user' && message.content.trim())
      ?.content;
    return sdkRunner(
      input.systemPrompt,
      flattenAdvicePrompt(input),
      (delta) => input.onDelta?.(delta),
      input.abortSignal,
      latestUserText,
    );
  }
  const { provider, modelId } = resolveBrainModel(aiConfig, modelOverride);
  if (!provider || !modelId) throw new Error('no active provider/model for supervisor advice');
  const model = createModelFromConfig({ ...provider, defaultModel: modelId }, {
    chatSessionId: `supervisor-advice-${Date.now()}`,
  });
  const result = streamText({
    model,
    system: input.systemPrompt,
    messages: input.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
    temperature: 0.65,
    maxOutputTokens: 3200,
    abortSignal: input.abortSignal,
    timeout: 180_000,
  });
  let text = '';
  for await (const delta of result.textStream) {
    text += delta;
    input.onDelta?.(delta);
  }
  const output = text.trim();
  if (!output) throw new Error('监管模型返回空结果');
  return output;
}
