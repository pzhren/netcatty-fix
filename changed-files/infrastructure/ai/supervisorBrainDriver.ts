/**
 * supervisorBrainDriver — pluggable "brain" abstraction for the Supervisor.
 *
 * P1 of the multi-agent plan: the decision-making half of the Supervisor is
 * extracted behind a driver interface so the pipeline can later swap in an
 * external CLI brain (P2) without touching the state machine or the runtime
 * loop. The default driver (Catty) keeps the exact behavior of
 * `runSupervisorBrain` — same prompt, same parsing, same fallbacks.
 *
 * This module also defines the round-verdict contract shared by every driver:
 * `pass` / `plan_defect` / `execution_defect`. The state machine routes the
 * two defect verdicts back to different owners (lead re-plans, executor
 * redoes); drivers produce the classification, the machine owns routing.
 */

import type {
  SupervisorBrainInput,
  SupervisorBrainResult,
} from './supervisorTypes';

/** Round-verdict contract. Absent verdicts are inferred by the runtime. */
export type SupervisorRoundVerdict = 'pass' | 'plan_defect' | 'execution_defect';

export const SUPERVISOR_ROUND_VERDICTS: readonly SupervisorRoundVerdict[] =
  Object.freeze(['pass', 'plan_defect', 'execution_defect']);

export const ROUND_VERDICT_LABELS: Record<SupervisorRoundVerdict, string> = {
  pass: '验收通过',
  plan_defect: '计划缺陷 · 打回主导重规划',
  execution_defect: '执行缺陷 · 打回执行者重做',
};

export function isSupervisorRoundVerdict(value: unknown): value is SupervisorRoundVerdict {
  return typeof value === 'string'
    && (SUPERVISOR_ROUND_VERDICTS as readonly string[]).includes(value);
}

/** Validate an untrusted verdict; anything else falls back to `fallback`. */
export function normalizeRoundVerdict(
  value: unknown,
  fallback: SupervisorRoundVerdict = 'pass',
): SupervisorRoundVerdict {
  return isSupervisorRoundVerdict(value) ? value : fallback;
}

/** Execution-context handed to a driver for one decision turn. */
export interface SupervisorBrainDriverContext {
  abortSignal?: AbortSignal;
  /**
   * External CLI runner supplied by the caller (aiMonitorCoordinatorRuntime).
   * Drivers that need a CLI backend use it; Catty ignores it when the picked
   * model comes from the provider pool.
   */
  sdkRunner?: (
    systemPrompt: string,
    userPrompt: string,
    abortSignal?: AbortSignal,
  ) => Promise<string>;
}

/**
 * One supervisor brain. `decide` reads the same snapshot-shaped input for
 * every driver so brains are interchangeable; it must never throw for model
 * output issues (drivers degrade internally), only for infrastructure errors.
 */
export interface SupervisorBrainDriver {
  readonly id: string;
  decide(
    input: SupervisorBrainInput,
    context?: SupervisorBrainDriverContext,
  ): Promise<SupervisorBrainResult>;
}

/** Clip a driver-supplied summary for the folded transcript card. */
export function clipBrainSummary(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Infer a round verdict from the transport-level result when a driver (or a
 * legacy list-mode round) produced none. Deterministic, no LLM involved:
 * completed rounds pass; everything else bounces back to the executor.
 */
export function inferRoundVerdict(
  result: string | null | undefined,
): SupervisorRoundVerdict {
  return result === 'complete' || result === 'pass' ? 'pass' : 'execution_defect';
}
