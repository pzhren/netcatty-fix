/**
 * hostCollab — 🤝 协作模式（主持人制多 Agent 协作）引擎。
 *
 * Contract (user-confirmed design, 2026-12-05):
 * 1. 并列第三 Assistant 模式（与直接对话/自主模式并列），主持 Agent 平等参与：
 *    只在流程中承担拆解/分派/整合/反馈角色。
 * 2. Flow: 主持拆解(plan) → 并行/顺序分派执行(execute) → 主持检查(review，
 *    不合格发反馈迭代) → 主持整合(integrate)。
 * 3. All turns are headless external-CLI agent turns via the injected runner
 *    (same bridge as the 研讨室); the loop is framework-free and unit-testable.
 * 4. Config/stats live in localStorage; every event is machine-parseable so the
 *    console can render an equal-agent board.
 */

export interface HostCollabConfig {
  hostAgentId: string;
  /** Multiset of executor instance ids — the same id may repeat so multiple
   * identical CLI agent instances can run different subtasks in parallel. */
  executorAgentIds: string[];
  maxRounds: 1 | 2 | 3;
  parallel: boolean;
  /** Optional model override for the host agent's own turns (plan/review/
   * integrate). Executors always run their CLI default model. */
  hostModelId?: string;
  /** 🪄 Auto squad: the host picks the executor agent (type + count) for each
   * subtask itself from the enabled-agent pool, instead of the user-picked
   * multiset being round-robin distributed. */
  autoSquad?: boolean;
  /** Per-executor model override (agentId → model id); absent/'' = CLI default. */
  executorModels?: Record<string, string>;
}

export const HOST_COLLAB_CONFIG_KEY = '{{SECRET_wg9uw0qj}}';

/** Broadcast after every config write so all mounted summaries refresh. */
export const HOST_COLLAB_CONFIG_CHANGED_EVENT = 'netcatty:host-collab-config-changed';

export const MAX_EXECUTOR_INSTANCES = 4;

export const DEFAULT_HOST_COLLAB_CONFIG: HostCollabConfig = {
  hostAgentId: '',
  executorAgentIds: [],
  maxRounds: 2,
  parallel: true,
};

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readHostCollabConfig(): HostCollabConfig {
  const STORAGE = storage();
  if (!STORAGE) return { ...DEFAULT_HOST_COLLAB_CONFIG };
  try {
    const raw = STORAGE.getItem(HOST_COLLAB_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_HOST_COLLAB_CONFIG };
    const parsed = JSON.parse(raw) as Partial<HostCollabConfig>;
    const maxRounds: 1 | 2 | 3 =
      parsed.maxRounds === 1 || parsed.maxRounds === 3 ? parsed.maxRounds : 2;
    return {
      hostAgentId: typeof parsed.hostAgentId === 'string' ? parsed.hostAgentId : '',
      executorAgentIds: Array.isArray(parsed.executorAgentIds)
        ? parsed.executorAgentIds
            .filter((id): id is string => typeof id === 'string' && !!id)
            // Dedupe: repeated ids would make the summary chip count diverge
            // from the unique checkbox list in the squad popover.
            .filter((id, index, all) => all.indexOf(id) === index)
            .slice(0, 16)
        : [],
      maxRounds,
      parallel: parsed.parallel !== false,
      hostModelId: typeof parsed.hostModelId === 'string' && parsed.hostModelId ? parsed.hostModelId : undefined,
      autoSquad: parsed.autoSquad === true,
      executorModels: parsed.executorModels && typeof parsed.executorModels === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.executorModels as Record<string, unknown>)
              .filter(([id, model]) => typeof id === 'string' && !!id && typeof model === 'string' && !!model.trim())
              .map(([id, model]) => [id, String(model)] as [string, string]),
          )
        : undefined,
    };
  } catch {
    return { ...DEFAULT_HOST_COLLAB_CONFIG };
  }
}

export function writeHostCollabConfig(config: HostCollabConfig): void {
  const STORAGE = storage();
  if (!STORAGE) return;
  try {
    STORAGE.setItem(HOST_COLLAB_CONFIG_KEY, JSON.stringify(config));
  } catch {
    /* quota/privacy mode — config stays in-memory */
  }
  // Every writer (welcome squad popover, collab console, model overrides)
  // goes through here; notify same-window listeners (localStorage 'storage'
  // events only fire in OTHER windows).
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(HOST_COLLAB_CONFIG_CHANGED_EVENT));
    }
  } catch {
    /* non-DOM environment (unit tests) — ignore */
  }
}

// ---- Plan / verdict parsing ----------------------------------------------

export interface PlanItem {
  index: number;
  title: string;
  brief: string;
  /** 🪄 Auto squad: executor agent id the host picked for this subtask. */
  agentId?: string;
}

/** Parse the host's plan reply. Accepts a JSON array; falls back to numbered lines. */
export function parsePlanReply(text: string, maxItems = 8): PlanItem[] {
  const trimmed = (text || '').trim().slice(0, 12000);
  const items: PlanItem[] = [];
  // 1) Try JSON array first (plain or fenced).
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : trimmed;
  const jsonMatch = candidate.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]) as unknown;
      if (Array.isArray(arr)) {
        arr.forEach((entry, i) => {
          if (i >= maxItems) return;
          if (typeof entry === 'string') {
            if (entry.trim()) items.push({ index: i, title: entry.trim().slice(0, 120), brief: '' });
          } else if (entry && typeof entry === 'object') {
            const obj = entry as Record<string, unknown>;
            const title = typeof obj.title === 'string' ? obj.title : typeof obj.task === 'string' ? obj.task : '';
            const brief = typeof obj.brief === 'string' ? obj.brief : typeof obj.detail === 'string' ? obj.detail : '';
            const agentId = typeof obj.agentId === 'string' && obj.agentId.trim()
              ? obj.agentId.trim().slice(0, 80)
              : typeof obj.agent === 'string' && obj.agent.trim() ? obj.agent.trim().slice(0, 80) : '';
            if (title.trim()) items.push({ index: i, title: title.trim().slice(0, 120), brief: brief.trim().slice(0, 600), ...(agentId ? { agentId } : {}) });
          }
        });
      }
    } catch {
      /* fall through to line parsing */
    }
  }
  if (items.length > 0) return items;
  // 2) Fallback: numbered lines "1. xxx" / "① xxx".
  for (const line of trimmed.split('\n')) {
    if (items.length >= maxItems) break;
    const m = line.match(/^\s*(?:\d+[.、)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*(.+)$/);
    if (m && m[1].trim()) {
      items.push({ index: items.length, title: m[1].trim().slice(0, 120), brief: '' });
    }
  }
  return items;
}

export type ItemVerdict = 'pass' | 'revise';

export interface ItemVerdictResult {
  index: number;
  verdict: ItemVerdict;
  feedback: string;
}

/** Parse the host's per-item review reply: JSON array or "N: pass/revise" lines. */
export function parseHostVerdicts(text: string, itemCount: number): ItemVerdictResult[] {
  const trimmed = (text || '').trim().slice(0, 12000);
  const out = new Map<number, ItemVerdictResult>();
  const push = (index: number, verdict: ItemVerdict, feedback: string) => {
    if (index >= 0 && index < itemCount && !out.has(index)) {
      out.set(index, { index, verdict, feedback: feedback.trim().slice(0, 1500) });
    }
  };
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : trimmed;
  const jsonMatch = candidate.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]) as unknown;
      if (Array.isArray(arr)) {
        arr.forEach((entry) => {
          if (!entry || typeof entry !== 'object') return;
          const obj = entry as Record<string, unknown>;
          const rawIndex = typeof obj.index === 'number' ? obj.index : Number.parseInt(String(obj.index ?? ''), 10);
          if (!Number.isFinite(rawIndex)) return;
          const rawVerdict = String(obj.verdict ?? obj.status ?? '').toLowerCase();
          const verdict: ItemVerdict = /pass|通过|ok|accept/.test(rawVerdict) && !/revise|defect|修改|重做|fail/.test(rawVerdict)
            ? 'pass'
            : 'revise';
          const feedback = typeof obj.feedback === 'string' ? obj.feedback : typeof obj.comment === 'string' ? obj.comment : '';
          push(rawIndex, verdict, feedback);
        });
      }
    } catch {
      /* fall through */
    }
  }
  if (out.size === 0) {
    // Fallback: "1: revise feedback..." or "第2项：需要修改…"
    for (const line of trimmed.split('\n')) {
      const m = line.match(/^\s*(?:第?\s*(\d+)\s*[项个条:：.、)）]|item\s*(\d+)\s*[:：])/i);
      if (!m) continue;
      const index = Number.parseInt(m[1] || m[2], 10) - 1;
      const isPass = /pass|通过|ok/i.test(line) && !/不通过|未通过|需要修改|revise|defect|fail/i.test(line);
      push(index, isPass ? 'pass' : 'revise', line.trim());
    }
  }
  // Unreviewed items default to pass (host saw them and did not object).
  for (let i = 0; i < itemCount; i += 1) {
    if (!out.has(i)) push(i, 'pass', '');
  }
  return [...out.values()].sort((a, b) => a.index - b.index);
}

// ---- Prompts ---------------------------------------------------------------

export const HOST_COLLAB_HOST_SYSTEM = [
  '你是协作团队的主持 Agent（host）。你的职责：把复杂任务拆解为可并行执行的子任务、检查各执行 Agent 的产出、给出修改反馈、最后整合所有产出。',
  '第一阶段（拆解）：你会收到用户的总任务。请把它拆成 2–8 个相对独立、可并行执行的子任务。',
  '严格按以下 JSON 数组格式输出（不要输出其他内容）：',
  '[{"index":0,"title":"子任务标题","brief":"执行要求与验收标准（具体、可执行）"}, …]',
].join('\n');

export const HOST_COLLAB_HOST_SYSTEM_AUTO = [
  '你是协作团队的主持 Agent（host）。你的职责：把复杂任务拆解为可并行执行的子任务、自主挑选每个子任务的执行 Agent、检查各执行 Agent 的产出、给出修改反馈、最后整合所有产出。',
  '第一阶段（拆解 + 编队）：你会收到用户的总任务和可用执行 Agent 列表（含 agentId 与简介）。',
  '请把任务拆成 2–8 个相对独立、可并行执行的子任务，并为每个子任务从列表中挑选最合适的执行 Agent：',
  '- agentId 必须取自列表，不要编造；可以让同一个 Agent 承担多项子任务（相当于多个实例并行）。',
  '- 也可以只使用列表中的一部分 Agent——按子任务性质匹配最合适的能力，执行 Agent 数量与种类由你决定。',
  '严格按以下 JSON 数组格式输出（不要输出其他内容）：',
  '[{"index":0,"title":"子任务标题","brief":"执行要求与验收标准","agentId":"列表中的agentId"}, …]',
].join('\n');

export const HOST_COLLAB_EXECUTOR_SYSTEM = [
  '你是任务执行 Agent。请完成分配给你的子任务，并输出完整、可直接使用的执行结果。',
  '可以使用你可用的工具完成实际工作。只做分配给你的子任务，不要越界处理其他部分。',
].join('\n');

export const HOST_COLLAB_REVIEW_SYSTEM = [
  '你是协作团队的主持 Agent，现在处于检查阶段。你会看到总任务、各子任务分配与各执行 Agent 的产出。',
  '请逐项检查：产出是否完成了子任务要求、是否与其他部分冲突（术语/编号/口径）、质量是否可用。',
  '严格按以下 JSON 数组格式输出（不要输出其他内容；每个子任务一项）：',
  '[{"index":0,"verdict":"pass","feedback":""},{"index":1,"verdict":"revise","feedback":"具体修改意见，可直接作为重做指令"}, …]',
  '注意：只有存在会导致最终整合失败的实际缺陷时才判 revise；风格偏好不算缺陷。',
].join('\n');

export const HOST_COLLAB_INTEGRATE_SYSTEM = [
  '你是协作团队的主持 Agent，现在处于最终整合阶段。你会看到总任务、子任务拆分与各执行 Agent 通过检查的最终产出。',
  '请把所有产出整合为一份连贯、可直接交付给用户的最终成果：统一术语与格式，消除各部分之间的重复或冲突，',
  '并在开头简述整体结构。不要遗漏任何部分的关键内容。',
].join('\n');

export function buildPlanUserPrompt(task: string, executors?: Array<{ id: string; name: string }>): string {
  if (executors && executors.length > 0) {
    const lines = executors.map((e) => `- agentId: ${e.id}  名称: ${e.name}`);
    return `【用户总任务】\n${clamp(task, 8000)}\n\n【可用执行 Agent 列表】\n${lines.join('\n')}\n\n请按系统提示的 JSON 契约输出子任务拆解，并为每项指定 agentId。`;
  }
  return `【用户总任务】\n${clamp(task, 8000)}\n\n请按系统提示的 JSON 契约输出子任务拆解。`;
}

export function buildExecutorUserPrompt(input: { task: string; title: string; brief: string; index: number; total: number }): string {
  return [
    `【总任务背景】\n${clamp(input.task, 5000)}`,
    `【你的子任务（第 ${input.index + 1}/${input.total} 项）】\n${input.title}`,
    input.brief ? `【执行要求】\n${input.brief}` : '',
    '请完成该子任务并输出完整结果。',
  ].filter(Boolean).join('\n\n');
}

export function buildReviewUserPrompt(input: { task: string; items: Array<{ index: number; title: string; brief: string; result: string }> }): string {
  const blocks = input.items.map((item) => (
    `【子任务 ${item.index}】${item.title}\n要求：${clamp(item.brief || '（无补充要求）', 800)}\n产出：\n${clamp(item.result, 8000)}`
  ));
  return [
    `【总任务】\n${clamp(input.task, 5000)}`,
    ...blocks,
    '请按系统提示的 JSON 契约逐项输出检查结论。',
  ].join('\n\n');
}

export function buildIntegrateUserPrompt(input: { task: string; items: Array<{ index: number; title: string; brief: string; result: string }> }): string {
  const blocks = input.items.map((item) => (
    `【子任务 ${item.index}】${item.title}\n${clamp(item.brief || '', 600)}\n最终产出：\n${clamp(item.result, 10000)}`
  ));
  return [
    `【总任务】\n${clamp(input.task, 5000)}`,
    `【子任务拆分与各执行 Agent 的最终产出（共 ${input.items.length} 项，均已通过检查）】`,
    ...blocks,
    '请按系统提示整合为一份连贯的最终成果，直接输出整合结果本身。',
  ].join('\n\n');
}

export function buildRevisionUserPrompt(input: { task: string; title: string; brief: string; previous: string; feedback: string; round: number }): string {
  return [
    `【总任务背景】\n${clamp(input.task, 4000)}`,
    `【你的子任务】${input.title}`,
    input.brief ? `【执行要求】\n${clamp(input.brief, 1200)}` : '',
    `【你上一轮的产出（第 ${input.round - 1} 轮）】\n${clamp(input.previous, 8000)}`,
    `【主持 Agent 的修改意见（第 ${input.round} 轮需修正）】\n${clamp(input.feedback, 3000)}`,
    '请针对修改意见逐条修订，输出修订后的完整产出（不要只输出 diff）。',
  ].filter(Boolean).join('\n\n');
}

function clamp(text: string, max: number): string {
  const t = (text || '').trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

// ---- Loop ------------------------------------------------------------------

export type ItemStatus = 'pending' | 'executing' | 'reviewing' | 'revising' | 'passed' | 'failed';

export interface BoardItem {
  index: number;
  title: string;
  brief: string;
  assigneeAgentId: string;
  /** 1-based instance number when the same agent id runs several subtasks. */
  assigneeInstance: number;
  status: ItemStatus;
  round: number;
  result: string;
  feedback: string;
  error?: string;
}

export interface HostCollabProgress {
  phase: 'plan' | 'execute' | 'review' | 'integrate' | 'done';
  round: number;
  planPreview: string;
  items: BoardItem[];
  integratePreview: string;
  error?: string;
}

export interface HostCollabRunnerDeps {
  runTurn: (agentId: string, systemPrompt: string, userPrompt: string, onDelta?: (delta: string) => void) => Promise<string>;
}

export interface HostCollabResult {
  items: BoardItem[];
  finalText: string;
  roundsUsed: number;
  aborted?: boolean;
  error?: string;
}

/** Round-robin assignee distribution; keeps every executor busy and equal.
 * `executorAgentIds` is a multiset: a repeated id means multiple instances of
 * the same agent, each running its own CLI process in parallel. */
export function distributeAssignees(itemCount: number, executorAgentIds: string[]): string[] {
  const pool = executorAgentIds.filter((id) => !!id);
  if (pool.length === 0) return new Array(itemCount).fill('');
  return Array.from({ length: itemCount }, (_, i) => pool[i % pool.length]);
}

/** 1-based instance number of `agentId` at position `position` within the
 * executor multiset — used to label duplicate instances (Codex #1 / #2 …). */
export function executorInstanceNumber(executorAgentIds: string[], agentId: string, position: number): number {
  let seen = 0;
  for (let i = 0; i <= position && i < executorAgentIds.length; i += 1) {
    if (executorAgentIds[i] === agentId) seen += 1;
  }
  return seen;
}

/** Occurrence count of an agent id in the executor multiset. */
export function countExecutorInstances(executorAgentIds: string[], agentId: string): number {
  return executorAgentIds.filter((id) => id === agentId).length;
}

/** 🪄 Auto squad: per-item executor assignment from the host's plan. Items with
 * a valid `agentId` use it; the rest fall back to round-robin over the pool. */
export function autoSquadAssignees(plan: PlanItem[], pool: string[]): string[] {
  if (pool.length === 0) return plan.map(() => '');
  return plan.map((item, i) => {
    const picked = (item.agentId || '').trim();
    return picked && pool.includes(picked) ? picked : pool[i % pool.length];
  });
}

/** Instance number (1-based) of the assignee at position `i` when the host
 * assigns agents itself: the n-th occurrence of that agent id among items. */
export function autoSquadInstanceNumber(assignees: string[], position: number): number {
  const agentId = assignees[position];
  if (!agentId) return 0;
  return assignees.slice(0, position + 1).filter((id) => id === agentId).length;
}

export async function runHostCollab(input: {
  task: string;
  hostAgentId: string;
  executorAgentIds: string[];
  maxRounds: number;
  parallel: boolean;
  /** 🪄 Auto squad — host picks executors per subtask (see HostCollabConfig). */
  autoSquad?: boolean;
  /** Executor display names for the auto-squad plan prompt (id → name). */
  executorNames?: Record<string, string>;
  deps: HostCollabRunnerDeps;
  onProgress?: (progress: HostCollabProgress) => void;
  signal?: { aborted: boolean };
}): Promise<HostCollabResult> {
  const { task, hostAgentId, executorAgentIds, maxRounds, parallel, autoSquad, executorNames, deps, onProgress, signal } = input;
  const emit = (partial: Partial<HostCollabProgress>) => {
    onProgress?.({
      phase: 'plan', round: 1, planPreview: '', items: [], integratePreview: '', ...partial,
    });
  };
  const abortedNow = (items: BoardItem[], roundsUsed: number): HostCollabResult => ({
    items, finalText: '', roundsUsed, aborted: true,
  });

  // Phase 1 — host decomposition (+ auto squad if enabled).
  emit({ phase: 'plan', planPreview: '' });
  const pool = executorAgentIds.filter((id) => !!id);
  const planSystem = autoSquad ? HOST_COLLAB_HOST_SYSTEM_AUTO : HOST_COLLAB_HOST_SYSTEM;
  const planPrompt = autoSquad
    ? buildPlanUserPrompt(task, pool.map((id) => ({ id, name: executorNames?.[id] || id })))
    : buildPlanUserPrompt(task);
  let planText = '';
  try {
    planText = await deps.runTurn(hostAgentId, planSystem, planPrompt, (delta) => {
      emit({ phase: 'plan', planPreview: delta.slice(-400) });
    });
  } catch (err) {
    return { items: [], finalText: '', roundsUsed: 0, error: err instanceof Error ? err.message : String(err) };
  }
  if (signal?.aborted) return abortedNow([], 0);
  const plan = parsePlanReply(planText);
  if (plan.length === 0) {
    return { items: [], finalText: '', roundsUsed: 0, error: 'host returned no parsable plan' };
  }
  const assignees = autoSquad ? autoSquadAssignees(plan, pool) : distributeAssignees(plan.length, executorAgentIds);
  let items: BoardItem[] = plan.map((p, i) => ({
    index: p.index,
    title: p.title,
    brief: p.brief,
    assigneeAgentId: assignees[i] || '',
    assigneeInstance: assignees[i]
      ? (autoSquad ? autoSquadInstanceNumber(assignees, i) : executorInstanceNumber(pool, assignees[i], i % pool.length))
      : 0,
    status: 'pending',
    round: 0,
    result: '',
    feedback: '',
  }));
  const emitItems = (partial: Partial<HostCollabProgress> = {}) => emit({ phase: 'execute', items: items.map((it) => ({ ...it })), ...partial });

  // Phase 2+3 — execute / review / iterate.
  let roundsUsed = 0;
  for (let round = 1; round <= maxRounds; round += 1) {
    if (signal?.aborted) return abortedNow(items, roundsUsed);
    roundsUsed = round;
    const active = items.filter((it) => it.status === 'pending' || it.status === 'revising');
    emitItems({ phase: 'execute', round });
    const runOne = async (item: BoardItem) => {
      item.status = item.round === 0 ? 'executing' : 'revising';
      item.round = round;
      emitItems();
      const prompt = item.round === 1
        ? buildExecutorUserPrompt({ task, title: item.title, brief: item.brief, index: item.index, total: items.length })
        : buildRevisionUserPrompt({ task, title: item.title, brief: item.brief, previous: item.result, feedback: item.feedback, round });
      try {
        item.result = await deps.runTurn(
          item.assigneeAgentId,
          HOST_COLLAB_EXECUTOR_SYSTEM,
          prompt,
          (delta) => { item.result = delta.slice(-4000); emitItems(); },
        );
        item.status = 'reviewing';
        emitItems({ phase: 'review' });
      } catch (err) {
        item.error = err instanceof Error ? err.message : String(err);
        item.status = 'failed';
        emitItems();
      }
    };
    if (parallel) {
      await Promise.all(active.map(runOne));
    } else {
      for (const item of active) await runOne(item);
    }
    if (signal?.aborted) return abortedNow(items, roundsUsed);

    // Host review of this round's outputs.
    emitItems({ phase: 'review', round });
    let reviewText = '';
    try {
      reviewText = await deps.runTurn(
        hostAgentId,
        HOST_COLLAB_REVIEW_SYSTEM,
        buildReviewUserPrompt({
          task,
          items: items.map((it) => ({ index: it.index, title: it.title, brief: it.brief, result: it.result })),
        }),
        (delta) => { emitItems({ phase: 'review', planPreview: delta.slice(-400) }); },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      items.forEach((it) => { if (it.status !== 'failed') { it.status = 'passed'; } });
      emitItems({ phase: 'integrate', error: message });
      break;
    }
    if (signal?.aborted) return abortedNow(items, roundsUsed);
    const verdicts = parseHostVerdicts(reviewText, items.length);
    let hasRevise = false;
    for (const v of verdicts) {
      const item = items[v.index];
      if (!item || item.status === 'failed') continue;
      if (v.verdict === 'revise' && round < maxRounds) {
        item.status = 'revising';
        item.feedback = v.feedback;
        hasRevise = true;
      } else if (v.verdict === 'revise') {
        item.status = 'failed';
        item.feedback = v.feedback;
      } else {
        item.status = 'passed';
        item.feedback = '';
      }
    }
    emitItems({ phase: round < maxRounds && hasRevise ? 'execute' : 'review', round });
    if (!hasRevise || round >= maxRounds) break;
  }

  // Phase 4 — host integration.
  emit({ phase: 'integrate', items: items.map((it) => ({ ...it })), integratePreview: '', round: roundsUsed });
  const integratable = items.filter((it) => it.status === 'passed' && it.result);
  let finalText = '';
  if (integratable.length > 0) {
    try {
      finalText = await deps.runTurn(
        hostAgentId,
        HOST_COLLAB_INTEGRATE_SYSTEM,
        buildIntegrateUserPrompt({
          task,
          items: integratable.map((it) => ({ index: it.index, title: it.title, brief: it.brief, result: it.result })),
        }),
        (delta) => { emit({ phase: 'integrate', items: items.map((it) => ({ ...it })), integratePreview: delta.slice(-600), round: roundsUsed }); },
      );
    } catch (err) {
      finalText = '';
      emit({ phase: 'integrate', items: items.map((it) => ({ ...it })), error: err instanceof Error ? err.message : String(err), round: roundsUsed });
    }
  }
  if (signal?.aborted) return abortedNow(items, roundsUsed);
  emit({ phase: 'done', items: items.map((it) => ({ ...it })), integratePreview: finalText, round: roundsUsed });
  return { items, finalText, roundsUsed };
}
