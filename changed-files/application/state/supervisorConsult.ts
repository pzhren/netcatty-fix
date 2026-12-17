/**
 * supervisorConsult — the lead agent's read-only quick-ask (咨询) channel.
 *
 * Contract (multi-agent framework v4 / user-confirmed increments):
 * 1. A consult NEVER creates tasks — answers inform planning only; any
 *    resulting work must go through the task-card flow (guards the forced
 *    acceptance gate from being bypassed).
 * 2. Consults never interrupt in-flight execution — they are independent
 *    headless turns against the consulted agent's CLI.
 * 3. Question and answer both land in the supervisor transcript as `consult`
 *    events so the user can read everything agents say to each other
 *    (folded card in the UI, full payload on expand).
 */

import type { ExternalAgentConfig } from '../../infrastructure/ai/types';
import type { SupervisorSdkTurnPermissions } from './supervisorBrain';
import { runSupervisorBrainViaSdkAgent } from './supervisorBrain';
import { CONSULT_SYSTEM_PROMPT, clampConsultText } from '../../infrastructure/ai/agentRolePrompts';
import { getSupervisorSessionSnapshot, supervisorActions } from './supervisorSessionStore';

export interface SupervisorConsultRequest {
  /** Which agent instance is being asked (ExternalAgentConfig.id). */
  targetAgentId: string;
  /** The model to drive on the target agent. */
  modelId: string;
  /** Machine-format question from the lead (no persona). */
  question: string;
  /** Consulted agent's config (pre-resolved + enabled). */
  agent: ExternalAgentConfig;
  /** Read-only tool permissions for the consulted agent. */
  permissions?: SupervisorSdkTurnPermissions;
  /** Wall-clock budget for the answer turn (default 180s). */
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface SupervisorConsultResult {
  ok: boolean;
  answer: string;
  error?: string;
}

/** Machine-format consult user prompt: goal snapshot + the question. */
export function buildConsultUserPrompt(input: {
  goal: string;
  question: string;
}): string {
  return [
    `【当前目标】\n${input.goal || '（未设定）'}`,
    `【咨询问题】\n${clampConsultText(input.question, 2000)}`,
    '请按系统提示的咨询契约回答（首行机器摘要 + 完整回答）。',
  ].join('\n\n');
}

/**
 * Fire one consult turn. Both the question and the answer are appended to the
 * supervisor transcript (kind: 'consult') regardless of success, so the
 * folded-card timeline always reflects what the agents asked each other.
 */
export async function runSupervisorConsult(
  request: SupervisorConsultRequest,
): Promise<SupervisorConsultResult> {
  const question = clampConsultText(request.question, 2000);
  if (!question || !request.agent || !request.modelId) {
    return { ok: false, answer: '', error: 'consult missing question/agent/model' };
  }
  const goal = clampConsultText(getSupervisorSessionSnapshot().goal || '', 400);
  await supervisorActions.note({
    text: question,
    actor: 'supervisor',
    kind: 'consult',
  }).catch(() => { /* transcript is best-effort */ });

  try {
    const raw = await runSupervisorBrainViaSdkAgent(
      request.agent,
      request.modelId,
      CONSULT_SYSTEM_PROMPT,
      buildConsultUserPrompt({ goal, question }),
      request.abortSignal,
      undefined,
      request.permissions,
      { timeoutMs: request.timeoutMs ?? 180_000 },
    );
    const answer = clampConsultText(raw, 6000);
    if (!answer) throw new Error('consult answer was empty');
    await supervisorActions.note({
      text: answer,
      actor: 'agent',
      kind: 'consult',
    }).catch(() => { /* best-effort */ });
    return { ok: true, answer };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await supervisorActions.note({
      text: `咨询失败：${error}`,
      actor: 'system',
      kind: 'note',
    }).catch(() => { /* best-effort */ });
    return { ok: false, answer: '', error };
  }
}
