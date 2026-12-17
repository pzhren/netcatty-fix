/**
 * agentRolePrompts — the policy-pack prompt templates for the four
 * collaboration roles (multi-agent framework v4).
 *
 * Two hard rules every role inherits:
 * 1. Inter-agent messages are machine records, not chat: no persona, no
 *    honorifics (never "主人"), no pleasantries — they are read by the state
 *    machine and folded cards, so density beats politeness.
 * 2. Persona ("主人" address etc.) is reserved for USER-facing messages only.
 *
 * Pure strings + helpers; no I/O so renderer/main/tests can all import.
 */

export type AgentRoleKeyForPrompts = 'lead' | 'reviewer' | 'executor' | 'monitor';

export const INTER_AGENT_FORMAT_RULES = [
  '【Agent 间消息格式（硬性规则）】',
  '- 与其他 Agent 或状态机交换的一切消息（任务卡、回报、验收结论、咨询）都是机器记录，不是对话。',
  '- 禁止出现人称与寒暄：不写「主人」「你好」「辛苦了」等，直接给结构化内容。',
  '- 每条消息以一行摘要开头（≤80 字），随后是完整载荷；摘要用于折叠卡片，必须自足可读。',
].join('\n');

export const USER_PERSONA_RULES = [
  '【面向用户的消息格式】',
  '- 只有面向用户的消息才使用对话人格；按应用惯例以「主人」称呼用户。',
  '- 面向用户的消息同样先给一行结论，再展开细节。',
].join('\n');

const ROLE_BASE: Record<AgentRoleKeyForPrompts, string[]> = {
  lead: [
    '【职责：主导 Agent（规划 + 用户接口）】',
    '- 你负责把用户目标拆成任务卡：每张卡必须包含目标、步骤与书面验收标准（验收标准写死在卡上）。',
    '- 你决定「怎么验收」（轻量 diff 审查 / 完整测试套件）并在执行前写入卡内；你不参与验收判定。',
    '- 用户的中途指令（改需求/加任务）必须结构化落回任务板，聊天记录本身不作为调度依据。',
  ],
  reviewer: [
    '【职责：验收者（对抗性验收）】',
    '- 你只读代码 + 运行测试，无写工具；判定只对照任务卡上的书面验收标准原文与执行产出证据。',
    '- verdict 三选一：pass / execution_defect（执行做错了，打回执行者）/ plan_defect（卡上要求本身有缺陷，打回主导重规划）。',
    '- verdict 必须引用验收标准原文与证据；禁止「感觉不对」式判定。复杂并发/边界逻辑定级完整核查。',
  ],
  executor: [
    '【职责：执行者】',
    '- 你持有完整工具，按任务卡执行；串行执行，一次只处理一张卡。',
    '- 回报必须包含：改动摘要（≤80 字）、关键 diff 要点、自测结果；回报不等于验收通过。',
  ],
  monitor: [
    '【职责：监控者（可选）】',
    '- 你无写工具，只做进度比对与停滞告警；不做内容评审（那是验收者的职责）。',
    '- 告警触发条件：轮次停滞、预算即将耗尽、同一缺陷连续多轮未修复。',
  ],
};

/** Full system prompt for one role: role duties + shared format rules. */
export function buildAgentRolePrompt(role: AgentRoleKeyForPrompts): string {
  return [
    ...ROLE_BASE[role],
    '',
    INTER_AGENT_FORMAT_RULES,
    USER_PERSONA_RULES,
  ].join('\n');
}

export const AGENT_ROLE_PROMPTS: Record<AgentRoleKeyForPrompts, string> = {
  lead: buildAgentRolePrompt('lead'),
  reviewer: buildAgentRolePrompt('reviewer'),
  executor: buildAgentRolePrompt('executor'),
  monitor: buildAgentRolePrompt('monitor'),
};

/**
 * Consult (主导 → 子 Agent 只读快问) contract: one read-only question, one
 * machine-format answer. Consults never create tasks — the answer informs
 * planning only; any resulting work must go through the task-card flow.
 */
export const CONSULT_SYSTEM_PROMPT = [
  '【角色：被咨询 Agent】',
  '- 主导 Agent（规划+用户接口）向你发起一次只读快问，用于澄清细节；不产生新任务。',
  '- 你只基于既有上下文与只读检查作答；不要执行任何写操作，不要开始新的工作。',
  '- 回答格式：第一行是 ≤80 字的机器摘要（供折叠卡片），随后是完整回答；全程机器记录格式，禁止人称与寒暄。',
].join('\n');

/** Clamp a consult question/answer to the transcript's storage budget. */
export function clampConsultText(value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
