import type { AiAssistantMode } from '../state/supervisorLayoutPrefs';

/**
 * Smart-mode task router — pure heuristics, no LLM roundtrip.
 *
 * 「🧠 智能模式」lets the platform pick the execution mode for a task:
 * - 监管模式 (`auto`): simple, single-shot asks.
 * - 自主模式 (`supervisor`): long tasks with sequential dependencies.
 * - 协作模式 (`collab`): tasks that decompose into parallel sub-tasks.
 *
 * The router only decides `auto` / `supervisor` / `collab`. Since 2026-12-09 a
 * single-task route (`auto` / `supervisor`) runs directly — no exec-plan confirm
 * card. The card only appears when the route needs a squad allocation (`collab`)
 * or when the user manually picked 自主 / 协作 mode.
 */

export interface SmartModeProposal {
  mode: AiAssistantMode;
  /** i18n key of the human-readable reason shown in the confirm card. */
  reasonKey: 'smartReason.simple' | 'smartReason.sequential' | 'smartReason.parallel';
}

const PARALLEL_PATTERNS = [
  /同时/,
  /并行/,
  /分别(?:对|给|向|让|用)/,
  /一起(?:执行|跑|做|处理|测试)/,
  /多(?:个)?(?:任务|机|台|节点|agent|Agent).{0,6}(?:同时|一起|并行)/,
  /\bparallel\b/i,
  /\bconcurrent(?:ly)?\b/i,
];

const SEQUENTIAL_PATTERNS = [
  /然后/,
  /接着/,
  /之后再/,
  /最后(?:再|再让|执行|验证)/,
  /依次/,
  /先.{1,24}(?:再|然后|之后)/,
  /第[一二三四五1-9]步/,
  /流水线|管线|流程/,
  /\bthen\b/i,
  /\bstep\s*\d/i,
  /部署.{0,16}(?:之后|后)/,
  /编译.{0,16}(?:之后|后).{0,16}(?:运行|执行|测试)/,
];

/**
 * Multi-clause / long text leans sequential even without explicit markers.
 *
 * 注意（2026-12-10 修复）：不能只看分句数。中文按标点切句时，一句日常闲聊
 * 也会切出 3+ 段，例如「在吗？今天几号？天气如何」＝3 段、仅 12 字，却被
 * 误判为「结构化长任务」路由到自主模式。因此要求真正的信息量：分句够多
 * **且** 总字数够长或平均分句够长，短寒暄/短问句一律不判自主。
 */
function looksLongAndStructured(text: string): boolean {
  if (text.length > 160) return true;
  const clauses = text
    .split(/[。；;！？!?，,\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (clauses.length < 3) return false;
  const charCount = text.replace(/\s+/g, '').length;
  const averageClauseLength = charCount / clauses.length;
  return text.length >= 40 || averageClauseLength >= 12;
}

export function classifyTaskMode(text: string): SmartModeProposal {
  const value = (text ?? '').trim();
  if (!value) return { mode: 'auto', reasonKey: 'smartReason.simple' };
  if (PARALLEL_PATTERNS.some((pattern) => pattern.test(value))) {
    return { mode: 'collab', reasonKey: 'smartReason.parallel' };
  }
  if (SEQUENTIAL_PATTERNS.some((pattern) => pattern.test(value)) || looksLongAndStructured(value)) {
    return { mode: 'supervisor', reasonKey: 'smartReason.sequential' };
  }
  return { mode: 'auto', reasonKey: 'smartReason.simple' };
}

/* ------------------------------------------------------------------ *
 * Multi-phase pipeline (2026-12-06 user request): 智能模式可把一个复杂
 * 任务拆成「先自主、后协作」等阶段计划，每种阶段用对应模式执行。
 * v1 规则启发式：按时序连词切分段落，含并行意图的段落归协作，
 * 其余顺序段落归自主；无时序/并行时退化为单阶段（现有行为）。
 * ------------------------------------------------------------------ */

export type SmartPhaseMode = 'auto' | 'supervisor' | 'collab';

export interface SmartPhase {
  mode: SmartPhaseMode;
  /** Sub-task description for this phase (trimmed slice of the original text). */
  goal: string;
}

const SEQUENTIAL_SPLIT_RE = /(?=然后|接着|之后再|最后再?|之后，|然后，|然后：)/;

function clip(text: string, max = 120): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

export function planTaskPhases(text: string): SmartPhase[] {
  const value = (text ?? '').trim();
  if (!value) return [{ mode: 'auto', goal: '' }];
  const hasParallel = PARALLEL_PATTERNS.some((pattern) => pattern.test(value));

  // Split on sequential connectors (keep the connector in the segment).
  const parts = value
    .split(SEQUENTIAL_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length >= 2 && hasParallel) {
    // 时序 + 并行：先自主跑顺序段，最后含并行意图的段落交给协作。
    let collabFrom = parts.findIndex((part) => PARALLEL_PATTERNS.some((p) => p.test(part)));
    if (collabFrom === 0) return [{ mode: 'collab', goal: clip(value) }];
    if (collabFrom < 0) collabFrom = parts.length - 1;
    const phases: SmartPhase[] = [];
    const supervisorGoal = parts.slice(0, collabFrom).join(' ');
    if (supervisorGoal.trim()) phases.push({ mode: 'supervisor', goal: clip(supervisorGoal) });
    phases.push({ mode: 'collab', goal: clip(parts.slice(collabFrom).join(' ')) });
    return phases;
  }

  if (hasParallel) return [{ mode: 'collab', goal: clip(value) }];
  if (SEQUENTIAL_PATTERNS.some((pattern) => pattern.test(value)) || looksLongAndStructured(value)) {
    return [{ mode: 'supervisor', goal: clip(value) }];
  }
  return [{ mode: 'auto', goal: clip(value) }];
}

/* ------------------------------------------------------------------ *
 * Agent mention (2026-12-06 user request): 智能模式下允许用户在任务
 * 文本里直接 @某个 Agent（@codex / @claude / @DeepSeek 等核心短名，
 * 大小写不敏感），指定由该 Agent 执行任务；@标记本身从任务文本中剥除。
 * 短名显示 + 输入框彩色高亮见 getAgentMentionLabel /
 * splitAgentMentionSegments（2026-12-06 用户要求：不要 discovered_ 前缀
 * 与 CLI/Code/Harness 等修饰词）。
 * ------------------------------------------------------------------ */

export interface AgentMentionMatch {
  agentId: string;
  /** Task text with the @mention token removed. */
  cleanedText: string;
}

export interface MentionAgentLike {
  id: string;
  name: string;
}

export interface MentionTextSegment {
  text: string;
  /** True for a resolved @agent / @file / @host / @note token (render in a distinct color). */
  mention: boolean;
  /** Which kind of mention this is — used to color each mention kind differently. */
  kind?: 'agent' | 'file' | 'host' | 'note' | 'model';
}

/** Minimal shapes for @host / @note mention highlighting. */
export interface MentionHostLike {
  label: string;
  hostname?: string;
}

export interface MentionNoteLike {
  title: string;
}

/** Minimal shape for a favorited @model mention. */
export interface MentionModelLike {
  token: string;
}

const MENTION_TOKEN_RE = /(^|[^\w])@([^\s@，。；！？!?.,]+)/g;

/**
 * Short, word-free display token for an agent mention (user 2026-12-06):
 * "@codex" / "@claude" / "@DeepSeek" — never "@discovered_codex",
 * "Codex CLI", "Claude Code", "DeepSeek Harness".
 * Only the core agent keyword is kept; decorative words are dropped.
 */
export function getAgentMentionLabel(agent: MentionAgentLike): string {
  const id = (agent?.id ?? '').toLowerCase();
  const name = (agent?.name ?? '').trim();
  if (id === 'catty') return 'Catty';
  if (/codex/i.test(id) || /codex/i.test(name)) return 'codex';
  if (/claude/i.test(id) || /claude/i.test(name)) return 'claude';
  if (/deepseek/i.test(id) || /deepseek/i.test(name)) return 'DeepSeek';
  // Generic agents (Kimi / Qwen / Grok / ...): first word of the display name,
  // stripping parenthetical suffixes like "（内置）" and "CLI"/"Code"/"Harness".
  const first = name.split(/[\s（(]/).filter(Boolean)[0];
  if (first) return first;
  return (agent?.id ?? '').replace(/^(discovered|external|agent)[_-]/i, '') || 'agent';
}

/**
 * Resolve a typed token to an agent id. Short labels take priority, then full
 * ids, then the legacy id/name heuristics (kept for "@discovered_codex" and
 * "@Claude" typed by hand). Case-insensitive.
 */
export function resolveAgentMentionToken(
  token: string,
  agents: MentionAgentLike[],
): string | null {
  const value = (token ?? '').trim().toLowerCase();
  if (!value || !agents?.length) return null;
  const byLabel = agents.find((a) => getAgentMentionLabel(a).toLowerCase() === value);
  if (byLabel) return byLabel.id;
  const byId = agents.find((a) => (a.id ?? '').toLowerCase() === value);
  if (byId) return byId.id;
  const byName = agents.find((a) => {
    const name = (a.name ?? '').trim().toLowerCase();
    if (!name) return false;
    return name === value
      || name.startsWith(`${value} `)
      || name.split(/\s+/)[0] === value
      || (value.length >= 4 && name.replace(/\s+/g, '') === value);
  });
  if (byName) return byName.id;
  const discovered = agents.find((a) => (a.id ?? '').toLowerCase() === `discovered_${value}`);
  return discovered ? discovered.id : null;
}

export interface MentionTokenAtCaret {
  /** Index of the leading `@`. */
  start: number;
  /** Index just after the last token character (trailing space included). */
  end: number;
  token: string;
  agentId: string;
}

/**
 * Find a *resolved* @agent token adjacent to the caret so Backspace/Delete can
 * remove it atomically (2026-12-08 user request: "@DeepSeek" must go away in
 * one keystroke, never letter-by-letter). The trailing space inserted by
 * `insertMention` is part of the token for deletion purposes.
 */
export function findAgentMentionTokenAtCaret(
  text: string,
  agents: MentionAgentLike[],
  caret: number,
): MentionTokenAtCaret | null {
  const value = text ?? '';
  if (!value || !agents?.length) return null;
  for (const match of value.matchAll(MENTION_TOKEN_RE)) {
    const token = match[2] ?? '';
    if (!token) continue;
    const agentId = resolveAgentMentionToken(token, agents);
    if (!agentId) continue;
    const start = (match.index ?? 0) + (match[1] ?? '').length;
    let end = start + 1 + token.length;
    if (value[end] === ' ') end += 1; // space appended when picked from the menu
    if (caret > start && caret <= end) return { start, end, token, agentId };
  }
  return null;
}

/** Split text into plain / resolved-mention segments for colored rendering. */
export function splitAgentMentionSegments(
  text: string,
  agents: MentionAgentLike[],
): MentionTextSegment[] {
  const value = text ?? '';
  if (!value || !agents?.length) return [{ text: value, mention: false }];
  const segments: MentionTextSegment[] = [];
  let cursor = 0;
  for (const match of value.matchAll(MENTION_TOKEN_RE)) {
    const token = match[2] ?? '';
    const start = (match.index ?? 0) + (match[1] ?? '').length;
    if (!resolveAgentMentionToken(token, agents)) continue;
    if (start > cursor) segments.push({ text: value.slice(cursor, start), mention: false });
    segments.push({ text: `@${token}`, mention: true });
    cursor = start + 1 + token.length;
  }
  if (cursor < value.length) segments.push({ text: value.slice(cursor), mention: false });
  return segments.length ? segments : [{ text: value, mention: false }];
}

export interface NormalizedAgentMentionText {
  text: string;
  caret: number;
}

/**
 * Rewrite *completed* legacy @mentions to their short labels in place.
 *
 * The short-label UI only produces "@codex", but drafts typed before it
 * shipped (or pasted from an older message) can still contain
 * "@discovered_codex" / "@Codex CLI" — the user asked to never see those
 * extra words. Only a token followed by whitespace or end-of-text is
 * considered complete, so a partially typed "@discovered_" is left alone.
 * The caret is shifted by the same delta so typing stays uninterrupted.
 */
export function normalizeAgentMentionText(
  text: string,
  agents: MentionAgentLike[],
  caret: number = (text ?? '').length,
): NormalizedAgentMentionText {
  const value = text ?? '';
  if (!value || !agents?.length) return { text: value, caret };
  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  for (const match of value.matchAll(MENTION_TOKEN_RE)) {
    const token = match[2] ?? '';
    if (!token) continue;
    const agentId = resolveAgentMentionToken(token, agents);
    if (!agentId) continue;
    const agent = agents.find((candidate) => candidate.id === agentId);
    if (!agent) continue;
    const label = getAgentMentionLabel(agent);
    if (label === token) continue;
    const start = (match.index ?? 0) + (match[1] ?? '').length;
    const end = start + 1 + token.length;
    const following = value[end];
    if (following && !/\s/.test(following)) continue; // token still being typed
    edits.push({ start, end, replacement: `@${label}` });
  }
  if (!edits.length) return { text: value, caret };
  // Apply right-to-left so earlier offsets stay valid.
  let next = value;
  let nextCaret = caret;
  for (let i = edits.length - 1; i >= 0; i--) {
    const { start, end, replacement } = edits[i];
    next = `${next.slice(0, start)}${replacement}${next.slice(end)}`;
    const delta = replacement.length - (end - start);
    if (end <= nextCaret) nextCaret += delta;
    else if (start < nextCaret) nextCaret = start + replacement.length;
  }
  return { text: next, caret: Math.max(0, Math.min(nextCaret, next.length)) };
}

export function parseAgentMention(
  text: string,
  agents: Array<{ id: string; name: string }>,
): AgentMentionMatch | null {
  const value = (text ?? '').trim();
  if (!value || !agents || agents.length === 0) return null;
  for (const match of value.matchAll(MENTION_TOKEN_RE)) {
    const token = (match[2] ?? '').toLowerCase();
    if (!token) continue;
    const agentId = resolveAgentMentionToken(token, agents);
    if (!agentId) continue;
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const cleaned = `${value.slice(0, start)} ${value.slice(end)}`.replace(/\s{2,}/g, ' ').trim();
    // Prefer the earliest mention.
    return { agentId, cleanedText: cleaned || value };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * File mention (2026-12-09 user request): the @ menu also lists files
 * in the working folder. Picking one inserts "@<basename> " inline in
 * the composer (colored differently from agents), and submit resolves
 * those tokens back to workspace-relative context paths.
 *
 * File tokens are matched by literal substring against a registry of
 * files picked in this session — NOT by the agent regex — so filenames
 * containing dots (report.pptx) or spaces work unchanged.
 * ------------------------------------------------------------------ */

export interface FileMentionLike {
  /** Short label shown after @ (basename, e.g. " MBA-具身智能.pptx"). */
  token: string;
  /** Full path used to derive the workspace-relative context path. */
  path: string;
}

export interface FileMentionTokenAtCaret {
  start: number;
  end: number;
  token: string;
  path: string;
}

// Also allow a preceding word char so adjacent @token@token (no space) both resolve.
const MENTION_BOUNDARY_BEFORE = /[\s@\u3000-\u303f\uff00-\uffef\u4e00-\u9fff\w.-]/;
const MENTION_BOUNDARY_AFTER = /[\s@，。；！？!?.,]/;

/**
 * Boundary rules for @model tokens. Chinese is written without spaces, so
 * "@GPT帮我检查" and "交给@DeepSeek" must both resolve — the token is split out
 * of the text. ASCII word chars never touch the token on either side, so an
 * email address is not mistaken for a mention.
 *
 * Highlighting and the supervisor's stage splitter MUST agree on these; a token
 * that is highlighted but not split (or the reverse) is a silent wrong run.
 */
export const MODEL_MENTION_BOUNDARY_BEFORE = /[\s@\u3000-\u303f\uff00-\uffef\u4e00-\u9fff，。；！？!?.,、]/;
/**
 * CJK-aware trailing boundary, shared by @model and @file tokens. Chinese is
 * written without spaces ("@build_ppt_v2.py帮我看看"), so a Chinese character
 * right after a token must still leave it a single highlightable / atomically
 * deletable unit. Host / note titles keep the stricter boundary to avoid
 * matching a short title as a prefix of a longer Chinese phrase.
 */
export const TOKEN_MENTION_BOUNDARY_AFTER = /[\s\u3000-\u303f\uff00-\uffef\u4e00-\u9fff，。；！？!?.,、]/;

interface MentionSpan {
  start: number;
  end: number;
  kind: 'agent' | 'file' | 'host' | 'note' | 'model';
}

function findFileMentionSpans(text: string, files: FileMentionLike[]): Array<MentionSpan & { file: FileMentionLike }> {
  const value = text ?? '';
  const spans: Array<MentionSpan & { file: FileMentionLike }> = [];
  for (const file of files ?? []) {
    const token = file?.token ?? '';
    if (!token) continue;
    const needle = `@${token}`;
    let from = 0;
    let idx: number;
    while ((idx = value.indexOf(needle, from)) !== -1) {
      const before = idx > 0 ? value[idx - 1] : '';
      const after = value[idx + needle.length] ?? '';
      const okBefore = !before || MENTION_BOUNDARY_BEFORE.test(before);
      const okAfter = !after || TOKEN_MENTION_BOUNDARY_AFTER.test(after);
      if (okBefore && okAfter) {
        spans.push({ start: idx, end: idx + needle.length, kind: 'file', file });
      }
      from = idx + needle.length;
    }
  }
  return spans;
}

/** Resolve a single token to a known file mention (case-insensitive). */
export function resolveFileMentionToken(token: string, files: FileMentionLike[]): FileMentionLike | null {
  const value = (token ?? '').trim().toLowerCase();
  if (!value) return null;
  return (files ?? []).find((file) => (file?.token ?? '').toLowerCase() === value) ?? null;
}

/**
 * Split text into plain / agent / file segments for colored rendering.
 * Agent spans come from the existing regex; file spans are literal matches
 * against the picked-file registry. Longer spans win overlaps so a file
 * named "codex.pptx" is not half-highlighted as the @codex agent.
 */
export function splitMentionSegments(
  text: string,
  agents: MentionAgentLike[],
  files: FileMentionLike[],
  extras?: { hosts?: MentionHostLike[]; notes?: MentionNoteLike[]; models?: MentionModelLike[] },
): MentionTextSegment[] {
  const value = text ?? '';
  const spans: MentionSpan[] = [];
  if (agents?.length) {
    for (const match of value.matchAll(MENTION_TOKEN_RE)) {
      const token = match[2] ?? '';
      if (!token || !resolveAgentMentionToken(token, agents)) continue;
      const start = (match.index ?? 0) + (match[1] ?? '').length;
      spans.push({ start, end: start + 1 + token.length, kind: 'agent' });
    }
  }
  for (const span of findFileMentionSpans(value, files ?? [])) spans.push(span);
  // @host / @note tokens are also highlighted as a single unit with a background
  // color (2026-12-23 user request: all @ content must be visually distinct).
  // Longer tokens win overlaps so e.g. a note titled like a host is not split.
  const extraTokens: Array<{ token: string; kind: 'host' | 'note' | 'model' }> = [];
  for (const host of extras?.hosts ?? []) {
    const label = (host?.label ?? host?.hostname ?? '').trim();
    if (label) extraTokens.push({ token: label, kind: 'host' });
  }
  for (const note of extras?.notes ?? []) {
    const title = (note?.title ?? '').trim();
    if (title) extraTokens.push({ token: title, kind: 'note' });
  }
  for (const model of extras?.models ?? []) {
    const token = (model?.token ?? '').trim();
    if (token) extraTokens.push({ token, kind: 'model' });
  }
  for (const extra of extraTokens) {
    const needle = `@${extra.token}`;
    // @model uses its own boundaries (shared with the supervisor stage
    // splitter) so "@GPT帮我检查" is highlighted exactly when it is split.
    const boundaryBefore = extra.kind === 'model' ? MODEL_MENTION_BOUNDARY_BEFORE : MENTION_BOUNDARY_BEFORE;
    const boundaryAfter = extra.kind === 'model'
      ? TOKEN_MENTION_BOUNDARY_AFTER
      : MENTION_BOUNDARY_AFTER;
    let from = 0;
    let idx: number;
    while ((idx = value.indexOf(needle, from)) !== -1) {
      const before = idx > 0 ? value[idx - 1] : '';
      const after = value[idx + needle.length] ?? '';
      const okBefore = !before || boundaryBefore.test(before);
      const okAfter = !after || boundaryAfter.test(after);
      if (okBefore && okAfter) {
        spans.push({ start: idx, end: idx + needle.length, kind: extra.kind });
      }
      from = idx + needle.length;
    }
  }
  if (!spans.length) return [{ text: value, mention: false }];

  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const accepted: MentionSpan[] = [];
  for (const span of spans) {
    if (accepted.some((prev) => span.start < prev.end && prev.start < span.end)) continue;
    accepted.push(span);
  }
  accepted.sort((a, b) => a.start - b.start);

  const segments: MentionTextSegment[] = [];
  let cursor = 0;
  for (const span of accepted) {
    if (span.start > cursor) segments.push({ text: value.slice(cursor, span.start), mention: false });
    segments.push({ text: value.slice(span.start, span.end), mention: true, kind: span.kind });
    cursor = span.end;
  }
  if (cursor < value.length) segments.push({ text: value.slice(cursor), mention: false });
  return segments.length ? segments : [{ text: value, mention: false }];
}

/**
 * Move the caret across a whole @mention token with Left/Right arrow keys.
 *
 * 2026-12-23 user request: "@的短语应该作为整体出现，左右键移动直接移动到
 * @主体前后，而不是中间文本". Returns the new caret position when the arrow
 * would enter a resolved mention token, otherwise `null` (let the browser move
 * one character normally). Adjacent tokens without a separating space are
 * handled as separate whole units.
 */
export function moveCaretAcrossMention(params: {
  text: string;
  caret: number;
  direction: 'left' | 'right';
  agents: MentionAgentLike[];
  files: FileMentionLike[];
  extras?: { hosts?: MentionHostLike[]; notes?: MentionNoteLike[]; models?: MentionModelLike[] };
}): number | null {
  const { text, caret, direction, agents, files, extras } = params;
  const segments = splitMentionSegments(text, agents, files, extras);
  let offset = 0;
  const spans: Array<{ start: number; end: number }> = [];
  for (const segment of segments) {
    if (segment.mention) spans.push({ start: offset, end: offset + segment.text.length });
    offset += segment.text.length;
  }
  for (const span of spans) {
    if (direction === 'left' && caret > span.start && caret <= span.end + (text[span.end] === ' ' ? 1 : 0)) {
      return span.start;
    }
    if (direction === 'right' && caret >= span.start - (text[span.start - 1] === ' ' ? 1 : 0) && caret < span.end) {
      return span.end;
    }
  }
  return null;
}

/** Find a *resolved* @file token adjacent to the caret for atomic deletion. */
export function findFileMentionTokenAtCaret(
  text: string,
  files: FileMentionLike[],
  caret: number,
): FileMentionTokenAtCaret | null {
  const value = text ?? '';
  for (const span of findFileMentionSpans(value, files ?? [])) {
    const endWithSpace = value[span.end] === ' ' ? span.end + 1 : span.end;
    if (caret > span.start && caret <= endWithSpace) {
      return { start: span.start, end: endWithSpace, token: span.file.token, path: span.file.path };
    }
  }
  return null;
}

/**
 * Find the *resolved* @file token that encloses `caret`, including the trailing
 * space that follows a picked token.
 *
 * 2026-12-23 (user request: show @mentions inline in the message text instead of
 * a separate chip): the textarea keeps the token as ordinary text, so a
 * Backspace right after a token must delete the WHOLE token, not just the
 * trailing space. The previous file-only cursor helper required the caret to be
 * strictly after the token start (caret > start), so placing the caret between
 * the token and its space (common when re-editing, or after IME composition)
 * silently fell through to a character-wise delete — the token stayed and only
 * the space disappeared.
 */
export function findFileMentionTokenAtCaretInclusive(
  text: string,
  files: FileMentionLike[],
  caret: number,
): FileMentionTokenAtCaret | null {
  const value = text ?? '';
  if (!value || !files?.length) return null;
  for (const span of findFileMentionSpans(value, files)) {
    const endWithSpace = value[span.end] === ' ' ? span.end + 1 : span.end;
    if (caret >= span.start && caret <= endWithSpace) {
      return { start: span.start, end: endWithSpace, token: span.file.token, path: span.file.path };
    }
  }
  return null;
}

/** Workspace paths referenced by @file tokens currently present in the text. */
export function resolveFileMentionPaths(text: string, files: FileMentionLike[]): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  // Order by position in the text, not by registry order, so the context list
  // mirrors the order the user referenced files in their task.
  const spans = findFileMentionSpans(text ?? '', files ?? []).sort((a, b) => a.start - b.start);
  for (const span of spans) {
    if (!seen.has(span.file.path)) { seen.add(span.file.path); paths.push(span.file.path); }
  }
  return paths;
}

export interface MentionSpanAtCaret {
  /** Index of the leading `@`. */
  start: number;
  /** Index just after the last token character (trailing space included). */
  end: number;
  /** Index just after the last token character (trailing space NOT included). */
  tokenEnd: number;
  token: string;
  kind: 'agent' | 'file' | 'host' | 'note' | 'model';
}

/**
 * Find ANY resolved @mention adjacent to the caret for atomic deletion
 * (2026-12-24 user request: "@的内容应该作为整体方便删除和修改").
 *
 * `splitMentionSegments` is the single source of truth — it is the same
 * function that paints the colored highlight, so a token is deletable as one
 * unit exactly when the user sees it as one colored block. Works for
 * agent / file / host / note / model, unlike the earlier agent-only / file-only
 * helpers. `inclusive` decides whether a caret strictly inside the token also
 * selects it (used for selection-replacement / double-click).
 */
export function findMentionAtCaret(params: {
  text: string;
  caret: number;
  agents: MentionAgentLike[];
  files: FileMentionLike[];
  extras?: { hosts?: MentionHostLike[]; notes?: MentionNoteLike[]; models?: MentionModelLike[] };
  /** Backspace/Delete only triggers when the caret sits at a boundary. */
  inclusive?: boolean;
}): MentionSpanAtCaret | null {
  const { text, caret, agents, files, extras, inclusive = false } = params;
  const value = text ?? '';
  if (!value) return null;
  const segments = splitMentionSegments(value, agents, files, extras);
  let offset = 0;
  for (const segment of segments) {
    const start = offset;
    const tokenEnd = offset + segment.text.length;
    const end = value[tokenEnd] === ' ' ? tokenEnd + 1 : tokenEnd;
    offset = tokenEnd;
    if (!segment.mention) continue;
    // Caret after the token (or after its trailing space) → deleting backwards
    // should eat the whole block. Caret at/before the token start → deleting
    // forwards should eat the whole block.
    const atEnd = caret === tokenEnd || caret === end;
    const atStart = caret === start;
    const inside = caret > start && caret < tokenEnd;
    if (atEnd || atStart || (inclusive && inside)) {
      return {
        start,
        end,
        tokenEnd,
        token: segment.text,
        kind: segment.kind ?? 'agent',
      };
    }
  }
  return null;
}

/**
 * Find the whole @mention token under a double-click position so editing
 * selects the entire block rather than a single word inside it.
 */
export function findMentionAtOffset(params: {
  text: string;
  offset: number;
  agents: MentionAgentLike[];
  files: FileMentionLike[];
  extras?: { hosts?: MentionHostLike[]; notes?: MentionNoteLike[]; models?: MentionModelLike[] };
}): MentionSpanAtCaret | null {
  return findMentionAtCaret({ ...params, caret: params.offset, inclusive: true });
}
