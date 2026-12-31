/**
 * Group intermediate execution steps (tool calls/results, thinking, short
 * transition phrases) into ONE collapsible "执行过程" block per contiguous run.
 *
 * Substantive assistant replies stay visible outside the group, as do user
 * messages and error cards (2026-12-28 user request).
 */

export interface ProcessBlockMessageLike {
  id: string;
  role: string;
  content?: string;
  thinking?: string;
  toolResults?: Array<{ toolCallId?: string }>;
  toolCalls?: Array<{ id?: string }>;
  errorInfo?: unknown;
  attachments?: unknown[];
  images?: unknown[];
}

export interface ProcessRenderBlock<T extends ProcessBlockMessageLike = ProcessBlockMessageLike> {
  kind: 'single' | 'process';
  messages: T[];
  /** Original indices in the input array (preserved so adjacency checks stay correct). */
  indices: number[];
  toolCount: number;
}

/** Maximum plain-text length an assistant message can have and still count as a transition phrase. */
const TRANSITION_TEXT_MAX_LENGTH = 50;

function isIntermediateMessage(m: ProcessBlockMessageLike, streamingActiveId?: string | null): boolean {
  if (m.role === 'tool') return true;
  if (m.role !== 'assistant') return false;
  if (streamingActiveId && m.id === streamingActiveId) return false;
  if (m.errorInfo) return false;
  if ((m.attachments?.length ?? 0) > 0 || (m.images?.length ?? 0) > 0) return false;
  const text = (m.content ?? '').trim();
  if (text.length > TRANSITION_TEXT_MAX_LENGTH || text.includes('\n')) return false;
  // thinking, tool calls, or a short transition line such as "我先查一下…"
  return Boolean(text || m.thinking || (m.toolCalls?.length ?? 0) > 0);
}

function collectToolCount(messages: ProcessBlockMessageLike[]): number {
  const ids = new Set<string>();
  let unnamed = 0;
  for (const m of messages) {
    for (const tr of m.toolResults ?? []) {
      if (tr.toolCallId) ids.add(tr.toolCallId);
      else unnamed += 1;
    }
    for (const tc of m.toolCalls ?? []) {
      if (tc.id) ids.add(tc.id);
      else unnamed += 1;
    }
  }
  // assistant.toolCalls 与后续 tool.toolResults 指向同一次调用，按 id 去重后不重复累加
  return ids.size || unnamed;
}

export function buildProcessRenderBlocks<
  T extends ProcessBlockMessageLike,
>(
  messages: readonly T[],
  streamingActiveId?: string | null,
): ProcessRenderBlock<T>[] {
  const raw: ProcessRenderBlock<T>[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (isIntermediateMessage(m, streamingActiveId)) {
      const prev = raw[raw.length - 1];
      if (prev && prev.kind === 'process') {
        prev.messages.push(m);
        prev.indices.push(i);
      } else {
        raw.push({ kind: 'process', messages: [m], indices: [i], toolCount: 0 });
      }
    } else {
      raw.push({ kind: 'single', messages: [m], indices: [i], toolCount: 0 });
    }
  }

  // A single message (one tool group or one thinking line) already renders as a
  // compact collapsed row — only wrap ≥2 consecutive intermediate items in a
  // master group so there is never a redundant nested toggle.
  return raw.map((block) => {
    if (block.kind !== 'process') return block;
    const toolCount = collectToolCount(block.messages);
    if (block.messages.length < 2) {
      return { ...block, kind: 'single' as const, toolCount };
    }
    return { ...block, toolCount };
  });
}
