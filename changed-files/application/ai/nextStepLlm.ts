import { generateText } from 'ai';
import { createModelFromConfig } from '../../infrastructure/ai/sdk/providers';
import { splitModelEffort } from '../../infrastructure/ai/agentEffortPrefs';
import type { ProviderConfig } from '../../infrastructure/ai/types';

export const NEXT_STEP_LLM_SYSTEM_PROMPT = [
  '你是终端 AI 编程助手的「下一步建议」生成器，任务是结合当前项目进度，总结用户接下来最该推进的 1~3 条指令。',
  '先读懂助手最新回复中的「当前项目进度、已完成与未完成的任务项、助手列出的下一步计划、待用户拍板的阻塞项」，再结合用户最近的需求生成建议。',
  '要求：',
  '1. 站在用户口吻写可以直接发送给助手的完整可执行指令（必须含动作和对象/任务编号，例如「继续写 Global RSI Scheduler 模型骨架（T1.6）」「补 T2.2~T2.6 场景生成器基线」）。',
  '2. 每条 6~30 个字，优先从未完成的核心任务与下一步计划里挑最关键的推进动作；不要把半句状语（如「先用纯 CPU 跑通结构」）单独当作建议。',
  '3. 严禁把已完成的结果汇报（如「下一步计划已执行完，校验全部通过」「检查全部通过」）或进度百分比复述当作下一步建议。',
  '4. 若存在明确「下一步」计划列表，建议应优先对应其中最具体、未被阻塞的前 2~3 项；等待用户决策的阻塞项可改写为明确的决策指令（如「拍板放开 one_instance_per_model 限制」）或不选。',
  '5. 只输出 JSON 字符串数组，不要 markdown 代码块，不要任何解释。',
].join('\n');

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.4);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n...[中间省略]...\n${text.slice(-tail)}`;
}

export function buildNextStepLlmPrompt(userText: string, replyText: string): string {
  const parts: string[] = [];
  if (userText.trim()) {
    parts.push(`【用户上一轮需求】\n${truncateMiddle(userText.trim(), 1500)}`);
  }
  parts.push(`【助手最新回复】\n${truncateMiddle(replyText.trim(), 6000)}`);
  parts.push('请输出 1~3 条用户下一步最可能发给助手的指令 JSON 数组：');
  return parts.join('\n\n');
}

function cleanInstruction(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw
    .trim()
    .replace(/^[\[\s]+/, '')
    .replace(/[\]\s]+$/g, '')
    .replace(/^\d+[.、)）]\s*/, '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^["'「『`]+|["'」』`,、]+$/g, '')
    .replace(/[。.;；\s]+$/g, '')
    .trim();
  if (text.length < 4 || text.length > 42) return null;
  // Reject status labels like "物理与任务目标：完全成功 ✅" or pure timestamps.
  if (/✅|✔️|🎉/.test(text)) return null;
  if (/^(状态|结果|进度|时间|耗时|总结|结论)\s*[:：]/.test(text)) return null;
  return text;
}

export function parseNextStepLlmResponse(raw: string, maxCount = 3): string[] {
  const stripped = raw.replace(/```(?:json)?/gi, '').trim();
  const candidates: unknown[] = [];

  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(stripped.slice(start, end + 1));
      if (Array.isArray(parsed)) candidates.push(...parsed);
    } catch {
      // Fall through to line-based fallback below.
    }
  }
  if (candidates.length === 0) {
    for (const line of stripped.split('\n')) {
      const trimmed = line.trim();
      // Skip broken JSON syntax fragments like '["xxx...",' or '{"text":'.
      if (trimmed && !/[{}[\]"]/.test(trimmed)) candidates.push(trimmed);
    }
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    const cleaned = cleanInstruction(item);
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
    if (out.length >= maxCount) break;
  }
  return out;
}

/**
 * Resolve ordered provider/model candidates for next-step generation.
 *
 * Priority:
 * 1. Catty's dedicated provider/model (agentProviderMap['catty'] +
 *    agentModelMap['catty'], with /effort suffix stripped) — usually a local
 *    pool router (e.g. Magpie) that understands group/... ids and responds fast.
 * 2. The panel's active provider + model (for Catty sessions this matches the
 *    active Catty selection; for external CLI sessions it is a backup).
 * 3. Any remaining configured provider that has a defaultModel.
 */
export function resolveNextStepCandidates(input: {
  providers: ProviderConfig[];
  agentProviderMap?: Record<string, string>;
  agentModelMap?: Record<string, string>;
  activeProvider?: ProviderConfig | null;
  activeModelId?: string;
  maxCandidates?: number;
}): Array<{ provider: ProviderConfig; modelId: string }> {
  const max = input.maxCandidates ?? 3;
  const out: Array<{ provider: ProviderConfig; modelId: string }> = [];
  const seen = new Set<string>();
  const push = (provider: ProviderConfig | undefined, rawModelId: string) => {
    if (!provider || out.length >= max) return;
    const modelId = splitModelEffort(rawModelId || '').modelId || (provider.defaultModel || '').trim();
    if (!modelId) return;
    const key = `${provider.id}|${modelId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ provider, modelId });
  };

  const cattyProviderId = input.agentProviderMap?.['catty'];
  const cattyProvider = cattyProviderId
    ? input.providers.find((p) => p.id === cattyProviderId)
    : undefined;
  push(cattyProvider, input.agentModelMap?.['catty'] || '');

  push(input.activeProvider ?? undefined, input.activeModelId || '');

  for (const p of input.providers) push(p, '');
  return out;
}

export async function requestNextStepSuggestions(input: {
  provider: ProviderConfig;
  modelId: string;
  userText: string;
  replyText: string;
  signal?: AbortSignal;
  /** Full provider list used to ensure main-process allowlist/keys are synced. */
  allProviders?: ProviderConfig[];
}): Promise<string[]> {
  // Ensure main-process fetch allowlist + API-key map know about this provider
  // even when no legacy sidebar has synced them yet (aiFetch otherwise rejects
  // with "URL host is not in the allowed list", status 0).
  const bridge = typeof window !== 'undefined'
    ? (window as unknown as { netcatty?: { aiSyncProviders?: (list: ProviderConfig[]) => Promise<unknown> } }).netcatty
    : undefined;
  if (bridge?.aiSyncProviders) {
    const list = input.allProviders?.length ? input.allProviders : [input.provider];
    try { await bridge.aiSyncProviders(list); } catch { /* best effort */ }
  }

  const model = createModelFromConfig(
    { ...input.provider, defaultModel: input.modelId },
    { chatSessionId: 'next-step-suggestions' },
  );
  const result = await generateText({
    model,
    system: NEXT_STEP_LLM_SYSTEM_PROMPT,
    prompt: buildNextStepLlmPrompt(input.userText, input.replyText),
    temperature: 0.3,
    // Give enough budget so reasoning models still leave tokens for the JSON array.
    maxOutputTokens: 1200,
    abortSignal: input.signal,
    timeout: 30_000,
  });
  return parseNextStepLlmResponse(result.text ?? '', 3);
}
