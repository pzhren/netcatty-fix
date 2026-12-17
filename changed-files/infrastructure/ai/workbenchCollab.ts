/**
 * workbenchCollab — 轻量「协作模式」：执行 → 审查 → 迭代（chat 内联）。
 *
 * Contract (user-confirmed design, 2026-12-05):
 * 1. Executor = the currently selected (external CLI) agent; the task is run
 *    headlessly via the same SDK bridge the 研讨室 uses (runSupervisorBrainViaSdkAgent).
 * 2. A reviewer agent is picked by strategy: 'effect' (best historical pass
 *    rate, fallback random) / 'random' / 'manual'. Reviewer must differ from
 *    the executor.
 * 3. Review returns a machine verdict (pass | execution_defect) + feedback;
 *    a defect bounces the draft back to the executor for a revision round
 *    until pass or maxRounds (1..3).
 * 4. All storage is localStorage-scoped; the loop itself is framework-free
 *    and unit-testable via an injected runner.
 */

export type CollabStrategy = 'effect' | 'random' | 'manual';

export interface CollabConfig {
  enabled: boolean;
  strategy: CollabStrategy;
  manualReviewerAgentId: string;
  maxRounds: 1 | 2 | 3;
}

export interface CollabAgentStat {
  pass: number;
  defect: number;
  roundsSum: number;
}

export type CollabStats = Record<string, CollabAgentStat>;

export const COLLAB_CONFIG_KEY = 'netcatty.aiWorkbench.collabConfigV1';
export const COLLAB_STATS_KEY = 'netcatty.aiWorkbench.collabStatsV1';

export const DEFAULT_COLLAB_CONFIG: CollabConfig = {
  enabled: false,
  strategy: 'effect',
  manualReviewerAgentId: '',
  maxRounds: 2,
};

const STORAGE = typeof localStorage !== 'undefined' ? localStorage : null;

export function readCollabConfig(): CollabConfig {
  if (!STORAGE) return { ...DEFAULT_COLLAB_CONFIG };
  try {
    const raw = STORAGE.getItem(COLLAB_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_COLLAB_CONFIG };
    const parsed = JSON.parse(raw) as Partial<CollabConfig>;
    const strategy: CollabStrategy =
      parsed.strategy === 'random' || parsed.strategy === 'manual' ? parsed.strategy : 'effect';
    const maxRounds: 1 | 2 | 3 =
      parsed.maxRounds === 1 || parsed.maxRounds === 3 ? parsed.maxRounds : 2;
    return {
      enabled: parsed.enabled === true,
      strategy,
      manualReviewerAgentId: typeof parsed.manualReviewerAgentId === 'string' ? parsed.manualReviewerAgentId : '',
      maxRounds,
    };
  } catch {
    return { ...DEFAULT_COLLAB_CONFIG };
  }
}

export function writeCollabConfig(config: CollabConfig): void {
  if (!STORAGE) return;
  try {
    STORAGE.setItem(COLLAB_CONFIG_KEY, JSON.stringify(config));
  } catch {
    /* quota/privacy mode — config stays in-memory */
  }
}

export function readCollabStats(): CollabStats {
  if (!STORAGE) return {};
  try {
    const raw = STORAGE.getItem(COLLAB_STATS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as CollabStats;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function recordReviewRound(stats: CollabStats, reviewerAgentId: string, passed: boolean, rounds: number): CollabStats {
  const prev = stats[reviewerAgentId] || { pass: 0, defect: 0, roundsSum: 0 };
  const next: CollabStats = {
    ...stats,
    [reviewerAgentId]: {
      pass: prev.pass + (passed ? 1 : 0),
      defect: prev.defect + (passed ? 0 : 1),
      roundsSum: prev.roundsSum + Math.max(1, rounds),
    },
  };
  if (STORAGE) {
    try {
      STORAGE.setItem(COLLAB_STATS_KEY, JSON.stringify(next));
    } catch {
      /* best-effort */
    }
  }
  return next;
}

/** Pass rate comparator: higher pass rate first; tie → fewer average rounds. */
function reviewerScore(stat: CollabAgentStat | undefined): { rate: number; avgRounds: number } {
  if (!stat) return { rate: 0.5, avgRounds: Number.POSITIVE_INFINITY };
  const total = stat.pass + stat.defect;
  if (total === 0) return { rate: 0.5, avgRounds: Number.POSITIVE_INFINITY };
  return { rate: stat.pass / total, avgRounds: stat.roundsSum / total };
}

export interface CollabCandidateAgent {
  id: string;
  enabled: boolean;
}

/** Pick the reviewer per strategy; never returns the executor. Null = no candidate. */
export function pickReviewerAgentId(
  executorAgentId: string,
  candidates: CollabCandidateAgent[],
  config: Pick<CollabConfig, 'strategy' | 'manualReviewerAgentId'>,
  stats: CollabStats,
): string | null {
  const pool = candidates.filter((a) => a.enabled && a.id && a.id !== executorAgentId);
  if (pool.length === 0) return null;
  if (config.strategy === 'manual') {
    const manual = pool.find((a) => a.id === config.manualReviewerAgentId);
    return manual ? manual.id : null;
  }
  if (config.strategy === 'effect') {
    const scored = pool
      .map((a) => ({ id: a.id, ...reviewerScore(stats[a.id]) }))
      .sort((x, y) => (y.rate - x.rate) || (x.avgRounds - y.avgRounds));
    // No history at all → random among equals to avoid always picking the first.
    if (scored.every((s) => s.avgRounds === Number.POSITIVE_INFINITY)) {
      return pool[Math.floor(Math.random() * pool.length)].id;
    }
    return scored[0].id;
  }
  return pool[Math.floor(Math.random() * pool.length)].id;
}

export type CollabVerdict = 'pass' | 'execution_defect';

export interface ReviewParseResult {
  verdict: CollabVerdict;
  feedback: string;
  parsed: boolean;
}

const PASS_MARKERS = [
  /"verdict"\s*:\s*"pass"/i,
  /\bverdict\s*[:：]\s*pass\b/i,
  /审查通过/,
  /【通过】/,
  /\bPASS\b/,
];
const DEFECT_MARKERS = [
  /"verdict"\s*:\s*"execution_defect"/i,
  /\bverdict\s*[:：]\s*execution_defect\b/i,
  /审查不通过/,
  /未通过/,
  /需要修改/,
  /【不通过】/,
  /【需要修改】/,
  /\bexecution_defect\b/i,
  /\bFAIL\b/,
];

/** Parse the reviewer reply for a machine verdict; unparsed defaults to pass. */
export function parseReviewVerdict(reviewText: string): ReviewParseResult {
  const text = (reviewText || '').slice(0, 8000);
  const defect = DEFECT_MARKERS.some((re) => re.test(text));
  const pass = PASS_MARKERS.some((re) => re.test(text));
  if (defect && !pass) {
    return { verdict: 'execution_defect', feedback: text, parsed: true };
  }
  if (defect && pass) {
    // Ambiguous — explicit marker ordering: prefer the machine-format tag if present.
    const machineDefect = /"verdict"\s*:\s*"execution_defect"|verdict\s*[:：]\s*execution_defect/i.test(text);
    const machinePass = /"verdict"\s*:\s*"pass"|verdict\s*[:：]\s*pass/i.test(text);
    if (machineDefect && !machinePass) {
      return { verdict: 'execution_defect', feedback: text, parsed: true };
    }
    return { verdict: 'pass', feedback: text, parsed: false };
  }
  if (pass) return { verdict: 'pass', feedback: text, parsed: true };
  return { verdict: 'pass', feedback: text, parsed: false };
}

// ---- Prompts -------------------------------------------------------------

export const COLLAB_EXECUTOR_SYSTEM_PROMPT = [
  '你是任务执行 Agent。请直接完成用户给出的任务，并输出完整的执行结果。',
  '可以使用你可用的工具完成实际工作。输出面向最终用户：结构清晰、可直接使用。',
].join('\n');

export const COLLAB_REVIEWER_SYSTEM_PROMPT = [
  '你是审查 Agent（quality reviewer）。你会收到一个任务和另一个 Agent 的执行稿。',
  '请从正确性、完整性、可执行性三方面审查执行稿是否真正完成了任务。',
  '严格按以下格式输出：',
  '第一行（机器结论，必须二选一）：',
  'verdict: pass',
  'verdict: execution_defect',
  '之后给出审查意见：通过时简述理由；不通过时列出具体问题清单（每条一行，可直接作为修改指令）。',
  '注意：只有执行稿存在会导致任务失败或结果错误的实际缺陷时才判 execution_defect；风格偏好不算缺陷。',
].join('\n');

export function buildReviewUserPrompt(input: { task: string; draft: string; round: number }): string {
  return [
    `【任务】\n${clamp(input.task, 6000)}`,
    `【执行稿 · 第 ${input.round} 轮】\n${clamp(input.draft, 8000)}`,
    '请按系统提示的审查契约输出机器结论与意见。',
  ].join('\n\n');
}

export function buildRevisionUserPrompt(input: {
  task: string;
  draft: string;
  feedback: string;
  round: number;
}): string {
  return [
    `【任务】\n${clamp(input.task, 6000)}`,
    `【你上一轮的执行稿（第 ${input.round - 1} 轮）】\n${clamp(input.draft, 8000)}`,
    `【审查 Agent 的修改意见】\n${clamp(input.feedback, 4000)}`,
    '请针对审查意见逐条修订，输出修订后的完整执行稿（不要只输出 diff，除非任务本身要求 diff）。',
  ].join('\n\n');
}

function clamp(text: string, max: number): string {
  const t = (text || '').trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

// ---- Loop ----------------------------------------------------------------

export interface CollabRunnerDeps {
  /** One headless agent turn: returns the final text of the turn. */
  runTurn: (agentId: string, systemPrompt: string, userPrompt: string, onDelta?: (delta: string) => void) => Promise<string>;
}

export interface CollabRoundRecord {
  round: number;
  executorText: string;
  reviewerAgentId: string;
  reviewText: string;
  verdict: CollabVerdict;
  parsed: boolean;
}

export interface CollabLoopResult {
  rounds: CollabRoundRecord[];
  finalText: string;
  passed: boolean;
  aborted?: boolean;
}

/** Progress snapshot for UI streaming. */
export interface CollabProgress {
  round: number;
  phase: 'execute' | 'review';
  preview: string;
}

export async function runCollabLoop(input: {
  task: string;
  executorAgentId: string;
  reviewerAgentId: string;
  maxRounds: number;
  deps: CollabRunnerDeps;
  onProgress?: (progress: CollabProgress) => void;
  signal?: { aborted: boolean };
}): Promise<CollabLoopResult> {
  const { task, executorAgentId, reviewerAgentId, maxRounds, deps, onProgress, signal } = input;
  const rounds: CollabRoundRecord[] = [];
  let draft = '';
  let passed = false;
  for (let round = 1; round <= maxRounds; round += 1) {
    if (signal?.aborted) return { rounds, finalText: draft, passed: false, aborted: true };
    const execPrompt = round === 1
      ? task
      : buildRevisionUserPrompt({ task, draft, feedback: rounds[rounds.length - 1].reviewText, round });
    onProgress?.({ round, phase: 'execute', preview: '' });
    const executorText = await deps.runTurn(
      executorAgentId,
      COLLAB_EXECUTOR_SYSTEM_PROMPT,
      execPrompt,
      (delta) => onProgress?.({ round, phase: 'execute', preview: delta.slice(-400) }),
    );
    if (signal?.aborted) return { rounds, finalText: executorText || draft, passed: false, aborted: true };
    draft = executorText || draft;
    onProgress?.({ round, phase: 'review', preview: '' });
    const reviewText = await deps.runTurn(
      reviewerAgentId,
      COLLAB_REVIEWER_SYSTEM_PROMPT,
      buildReviewUserPrompt({ task, draft, round }),
      (delta) => onProgress?.({ round, phase: 'review', preview: delta.slice(-400) }),
    );
    if (signal?.aborted) return { rounds, finalText: draft, passed: false, aborted: true };
    const parsedReview = parseReviewVerdict(reviewText);
    rounds.push({
      round,
      executorText,
      reviewerAgentId,
      reviewText,
      verdict: parsedReview.verdict,
      parsed: parsedReview.parsed,
    });
    if (parsedReview.verdict === 'pass') {
      passed = true;
      break;
    }
  }
  return { rounds, finalText: draft, passed };
}
