/**
 * ChatMessageList - Renders the list of chat messages
 *
 * Claude-Code-style: user messages in bordered bubbles (right-aligned),
 * assistant responses as plain text (left-aligned, no border/bg).
 * Per-message avatars: user emoji (click to pick) + agent badge on the left.
 * Thinking blocks are collapsible.
 */

import { AlertCircle, BookOpen, Check, Copy, FileText, GitBranch, MessageSquarePlus, Pencil, RotateCcw, SquareTerminal, X, ZoomIn, ZoomOut } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../application/i18n/I18nProvider';
import type { ChatMessage, ToolCall as AgentToolCall } from '../../infrastructure/ai/types';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '../ai-elements/conversation';
import { LazyMessageResponse } from '../ai-elements/LazyMessageResponse';
import LocalArtifactCards from './LocalArtifactCards';
import { Message, MessageContent } from '../ai-elements/messageShell';
import {
  AI_MARKDOWN_WARMUP_INITIAL_DELAY_MS,
  AI_MARKDOWN_WARMUP_RESUME_DELAY_MS,
  isAiComposerTyping,
  scheduleAiMarkdownWarmup,
} from './aiMarkdownWarmup';
import { ToolCall } from '../ai-elements/tool-call';
import ThinkingBlock from './ThinkingBlock';
import AgentActivityGroup from './AgentActivityGroup';
import ToolCallGroup from './ToolCallGroup';
import ProcessStepsGroup from './ProcessStepsGroup';
import { buildProcessRenderBlocks } from '../../domain/chatProcessBlocks';
import { CodexUserInputCard } from './CodexUserInputCard';
import { CodebuddyElicitationCard } from './CodebuddyElicitationCard';
import {
  VaultArtifactNavigationProvider,
  type VaultArtifactNavSection,
} from './toolArtifacts/VaultArtifactNavigationContext';
import { parseTerminalToolArtifact } from './toolArtifacts/terminalToolArtifact';
import { TerminalArtifactToolResult } from './toolArtifacts/TerminalArtifactToolResult';
import {
  inferArtifactToolNameFromCliArgs,
  normalizeArtifactToolName,
} from './toolArtifacts/toolArtifactNames';
import { parseVaultToolArtifact } from './toolArtifacts/vaultToolArtifact';
import { VaultArtifactToolResult } from './toolArtifacts/VaultArtifactToolResult';
import type { Host, Snippet, VaultNote } from '../../types';
import {
  onApprovalRequest,
  onApprovalCleared,
  replayPendingApprovals,
  resolveApproval,
  type ApprovalRequest,
} from '../../infrastructure/ai/shared/approvalGate';
import {
  onCodexAppServerInteraction,
  onCodexAppServerInteractionCleared,
  replayPendingCodexAppServerInteractions,
  respondCodexUserInput,
  type CodexAppServerInteraction,
} from '../../infrastructure/ai/shared/codexAppServerInteractions';
import {
  onCodebuddyElicitation,
  onCodebuddyElicitationCleared,
  replayPendingCodebuddyElicitations,
  respondCodebuddyElicitation,
  type CodebuddyElicitation,
  type CodebuddyElicitationAction,
} from '../../infrastructure/ai/shared/codebuddyElicitations';
import {
  buildGrantsFromApproval,
  resolveCapabilityId,
} from '../../infrastructure/ai/harness/permissionGrants';
import {
  compactionStatusText,
  resolveCompactionStatusText,
  type ActiveCompactionUi,
} from '../../application/state/useAgentCompactionUi';
import {
  getAIPanelDiagnosticHiddenParts,
  getAIPanelProfilerProps,
  isAIPanelDiagnosticPartHidden,
} from './aiPanelDiagnostics';
import {
  buildChatJumpEntries,
  chatMessageDomId,
  resolveTailCountForJumpTarget,
} from '../../domain/chatJumpNav';
import ChatJumpNav from './ChatJumpNav';
import { AssistantChatAvatar, UserChatAvatar } from './ChatAvatars';
import { MentionSegments } from './MentionHighlightOverlay';
import { splitWorkspaceContextText } from './workspaceFileUtils';
import type { FileMentionLike, MentionAgentLike } from '../../application/ai/taskRouter';
import type { AgentIconSource } from '../../domain/agentIcon';

const BUILTIN_ASSISTANT_ICON: AgentIconSource = { type: 'builtin', name: 'Catty Agent' };

interface ChatMessageListProps {
  messages: ChatMessage[];
  isStreaming?: boolean;
  /** Active chat session ID — used to filter standalone MCP approval blocks */
  activeSessionId?: string | null;
  activeCompaction?: ActiveCompactionUi | null;
  notes?: VaultNote[];
  hosts?: Host[];
  snippets?: Snippet[];
  /** Registries for inline whole-token @mention background highlighting. */
  mentionAgents?: MentionAgentLike[];
  mentionFiles?: FileMentionLike[];
  onOpenVaultNote?: (noteId: string) => void;
  onOpenVaultHost?: (hostId: string) => void;
  onOpenVaultSnippet?: (snippetId: string) => void;
  onOpenVaultSection?: (section: VaultArtifactNavSection) => void;
  /**
   * Show a "branch from this turn" action under every completed assistant turn.
   * The branch inherits the main chat memory up to that turn only, so later
   * turns of the main conversation never leak into it.
   */
  onBranchFromMessage?: (messageId: string) => void;
  /** Hover 「添加到对话」 — quote the whole message into the composer as a blockquote. */
  onQuoteMessage?: (text: string) => void;
  /** Hover 「编辑」 (user messages) — prefill the composer with the message text. */
  onEditMessage?: (text: string) => void;
  /**
   * Hover 「回退」 (user messages) — 删除这条消息及其之后的所有消息（含 AI 回复），
   * 把这条文字回填输入框，相当于「从这里重来」（2026-12-10 用户要求）。
   */
  onRewindMessage?: (messageId: string, text: string) => void;
  /** Icon source for assistant message avatars; defaults to the built-in Catty badge. */
  assistantAgent?: AgentIconSource;
}

interface VaultArtifactNavigationCallbackOptions {
  onOpenVaultNote?: (noteId: string) => void;
  onOpenVaultHost?: (hostId: string) => void;
  onOpenVaultSnippet?: (snippetId: string) => void;
  onOpenVaultSection?: (section: VaultArtifactNavSection) => void;
}

export function shouldProvideVaultArtifactNavigation({
  onOpenVaultNote,
  onOpenVaultHost,
  onOpenVaultSnippet,
  onOpenVaultSection,
}: VaultArtifactNavigationCallbackOptions): boolean {
  return Boolean(onOpenVaultNote || onOpenVaultHost || onOpenVaultSnippet || onOpenVaultSection);
}

export function shouldRenderAssistantAsPlainText(options: {
  hideMarkdown: boolean;
}): boolean {
  // Streaming stays on Streamdown with isAnimating so incomplete markdown
  // updates live. Only diagnostic hideMarkdown forces plain text.
  return options.hideMarkdown;
}

const ASSISTANT_PLAIN_TEXT_CLASS = 'whitespace-pre-wrap break-words text-[13px] leading-[1.45]';
/**
 * 2026-12-23：用户消息里的 @ 内容整体以背景色显示，和普通文本区分。
 * 只解析任务部分（📎 上下文块之前），避免内嵌文件正文里的 @ 被误高亮。
 */
const MentionUserMessage: React.FC<{
  text: string;
  agents: MentionAgentLike[];
  files: FileMentionLike[];
  hosts: Host[];
  notes: VaultNote[];
}> = ({ text, agents, files, hosts, notes }) => {
  const { task, context } = useMemo(() => splitWorkspaceContextText(text), [text]);
  const mentionHosts = useMemo(
    () => hosts.map((host) => ({ label: host.label, hostname: host.hostname })),
    [hosts],
  );
  const mentionNotes = useMemo(
    () => notes.map((note) => ({ title: note.title })),
    [notes],
  );
  return <>
    <MentionSegments
      text={task}
      agents={agents}
      fileMentions={files}
      mentionHosts={mentionHosts}
      mentionNotes={mentionNotes}
    />
    {context ? <span>{context}</span> : null}
  </>;
};


const MESSAGE_ACTION_BTN_CLASS =
  'inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent/15 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40';

/** Hover action row under a chat message — icon-only, tucked under the bubble edge.
 *  Assistant messages (2026-11-23): 「分支」 leads the row, 复制/添加到对话 icons follow. */
function MessageActionsRow(props: {
  message: ChatMessage;
  t: (key: string) => string;
  onQuoteMessage?: (text: string) => void;
  onEditMessage?: (text: string) => void;
  onRewindMessage?: (messageId: string, text: string) => void;
  branch?: {
    messageId: string;
    onBranchFromMessage: (messageId: string) => void;
    label: string;
    hint: string;
  } | null;
}) {
  const { message, t, onQuoteMessage, onEditMessage, onRewindMessage, branch } = props;
  const [copied, setCopied] = useState(false);
  const isUser = message.role === 'user';
  const text = message.content;
  if (!text.trim() && !branch) return null;

  const copyMessage = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      className={`flex items-center gap-1 py-0.5 opacity-80 transition-opacity hover:opacity-100 focus-within:opacity-100 ${isUser ? 'justify-end' : ''}`}
      data-chat-message-actions="true"
      data-chat-message-actions-role={message.role}
    >
      {isUser ? (
        <>
          {onRewindMessage && !!text.trim() && (
            <button
              type="button"
              onClick={() => onRewindMessage(message.id, text)}
              title={t('ai.chat.msgRewind')}
              aria-label={t('ai.chat.msgRewind')}
              className={MESSAGE_ACTION_BTN_CLASS}
              data-chat-message-rewind="true"
            >
              <RotateCcw size={12} />
            </button>
          )}
          {onEditMessage && (
            <button
              type="button"
              onClick={() => onEditMessage(text)}
              title={t('ai.chat.msgEdit')}
              aria-label={t('ai.chat.msgEdit')}
              className={MESSAGE_ACTION_BTN_CLASS}
              data-chat-message-edit="true"
            >
              <Pencil size={12} />
            </button>
          )}
        </>
      ) : (
        <>
          {branch && (
            <button
              type="button"
              onClick={() => branch.onBranchFromMessage(branch.messageId)}
              title={branch.hint}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground/38 transition-colors hover:bg-white/[0.05] hover:text-foreground/85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
              data-action="branch-from-turn"
            >
              <GitBranch size={11} />
              <span>{branch.label}</span>
            </button>
          )}
          {!!text.trim() && (
            <button
              type="button"
              onClick={copyMessage}
              title={copied ? t('ai.chat.msgCopied') : t('ai.chat.msgCopy')}
              aria-label={copied ? t('ai.chat.msgCopied') : t('ai.chat.msgCopy')}
              className={MESSAGE_ACTION_BTN_CLASS}
              data-chat-message-copy="true"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          )}
        </>
      )}
      {onQuoteMessage && !!text.trim() && (
        <button
          type="button"
          onClick={() => onQuoteMessage(text)}
          title={t('ai.chat.msgQuote')}
          aria-label={t('ai.chat.msgQuote')}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
          data-chat-message-quote="true"
        >
          {/* 实心双引号：lucide 的 Quote 是描边轮廓，在 12px 下几乎看不清。
              直接用 fill=currentColor 的 path，保证小尺寸下是「实心」而非线框。
              2026-12-28：加常驻文字标签——原来只有 hover 才显示的小图标，
              用户反馈「缺少添加到对话/引用功能」。 */}
          <svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M10.2 5H5.6C4.72 5 4 5.72 4 6.6v5.2c0 .88.72 1.6 1.6 1.6h2.62c-.1 1.9-1 3.2-2.96 3.94a.9.9 0 0 0-.5 1.2c.18.44.68.66 1.13.5C8.9 18.05 10.4 15.6 10.4 11.6V6.6A1.6 1.6 0 0 0 10.2 5Z" />
            <path d="M20.2 5h-4.6c-.88 0-1.6.72-1.6 1.6v5.2c0 .88.72 1.6 1.6 1.6h2.62c-.1 1.9-1 3.2-2.96 3.94a.9.9 0 0 0-.5 1.2c.18.44.68.66 1.13.5C18.9 18.05 20.4 15.6 20.4 11.6V6.6A1.6 1.6 0 0 0 20.2 5Z" />
          </svg>
          <span>{t('ai.chat.msgQuote')}</span>
        </button>
      )}
    </div>
  );
}

export interface CodexApprovalRenderEntry {
  approvalId: string;
  request: ApprovalRequest;
}

export function buildCodexApprovalRenderPlan(
  pendingApprovals: ReadonlyMap<string, ApprovalRequest>,
  renderedPendingToolCallIds: ReadonlySet<string>,
  activeSessionId?: string | null,
): {
  byItemId: Map<string, CodexApprovalRenderEntry[]>;
  standalone: CodexApprovalRenderEntry[];
} {
  const byItemId = new Map<string, CodexApprovalRenderEntry[]>();
  const standalone: CodexApprovalRenderEntry[] = [];
  for (const [approvalId, request] of pendingApprovals) {
    if (request.source !== 'codex-app-server') continue;
    if (activeSessionId && request.chatSessionId !== activeSessionId) continue;
    const entry = { approvalId, request };
    if (request.itemId && renderedPendingToolCallIds.has(request.itemId)) {
      const entries = byItemId.get(request.itemId) ?? [];
      entries.push(entry);
      byItemId.set(request.itemId, entries);
    } else {
      standalone.push(entry);
    }
  }
  return { byItemId, standalone };
}

const MESSAGE_RENDER_BATCH = 50;
const MESSAGE_RENDER_STEP = 50;

export function pruneResolvedApprovals(
  previous: ReadonlyMap<string, boolean>,
  messages: readonly ChatMessage[],
): Map<string, boolean> {
  const visibleToolCallIds = new Set<string>();
  for (const message of messages) {
    for (const toolCall of message.toolCalls ?? []) visibleToolCallIds.add(toolCall.id);
  }
  const next = new Map<string, boolean>();
  for (const [toolCallId, approved] of previous) {
    if (visibleToolCallIds.has(toolCallId)) next.set(toolCallId, approved);
  }
  return next;
}

const ChatMessageList: React.FC<ChatMessageListProps> = ({
  messages,
  isStreaming,
  activeSessionId,
  activeCompaction = null,
  notes = [],
  hosts = [],
  snippets = [],
  mentionAgents = [],
  mentionFiles = [],
  onOpenVaultNote,
  onOpenVaultHost,
  onOpenVaultSnippet,
  onOpenVaultSection,
  onBranchFromMessage,
  onQuoteMessage,
  onEditMessage,
  onRewindMessage,
  assistantAgent,
}) => {
  // Track pending approvals from the approval gate
  const [pendingApprovals, setPendingApprovals] = useState<Map<string, ApprovalRequest>>(new Map());
  // 2026-12-28：消息正文右键「添加到对话 / 引用」菜单。用户习惯右键而不是拖选
  // 或悬停找小图标。若右键时已有选区且落在该消息内，则优先提供「引用选中部分」。
  const [msgContextMenu, setMsgContextMenu] = useState<{
    x: number;
    y: number;
    fullText: string;
    selectedText: string | null;
  } | null>(null);
  useEffect(() => {
    if (!msgContextMenu) return;
    const close = () => setMsgContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [msgContextMenu]);
  const [resolvedApprovals, setResolvedApprovals] = useState<Map<string, boolean>>(new Map());
  const [pendingCodexInteractions, setPendingCodexInteractions] = useState<Map<string, CodexAppServerInteraction>>(new Map());
  const [pendingCodebuddyElicitations, setPendingCodebuddyElicitations] = useState<Map<string, CodebuddyElicitation>>(new Map());

  useEffect(() => {
    setResolvedApprovals((previous) => pruneResolvedApprovals(previous, messages));
  }, [activeSessionId, messages]);

  // Subscribe to approval gate events (SDK + MCP tool calls)
  useEffect(() => {
    const handler = (request: ApprovalRequest) => {
      setPendingApprovals(prev => new Map(prev).set(request.toolCallId, request));
    };
    const unsub = onApprovalRequest(handler);
    // Replay any approvals that fired while this component was unmounted
    replayPendingApprovals(handler);
    return unsub;
  }, []);

  // Subscribe to approval cleared/removed events (fired on session stop or timeout)
  useEffect(() => {
    return onApprovalCleared((clearedIds) => {
      setPendingApprovals(prev => {
        const m = new Map(prev);
        for (const id of clearedIds) m.delete(id);
        return m;
      });
    });
  }, []);

  useEffect(() => {
    const handler = (interaction: CodexAppServerInteraction) => {
      setPendingCodexInteractions((current) => new Map(current).set(interaction.interactionId, interaction));
    };
    const unsubscribe = onCodexAppServerInteraction(handler);
    replayPendingCodexAppServerInteractions(handler);
    return unsubscribe;
  }, []);

  useEffect(() => onCodexAppServerInteractionCleared((interactionIds) => {
    setPendingCodexInteractions((current) => {
      const next = new Map(current);
      for (const interactionId of interactionIds) next.delete(interactionId);
      return next;
    });
  }), []);

  useEffect(() => {
    const handler = (elicitation: CodebuddyElicitation) => {
      setPendingCodebuddyElicitations((current) =>
        new Map(current).set(elicitation.elicitationId, elicitation));
    };
    const unsubscribe = onCodebuddyElicitation(handler);
    replayPendingCodebuddyElicitations(handler);
    return unsubscribe;
  }, []);

  useEffect(() => onCodebuddyElicitationCleared((elicitationIds) => {
    setPendingCodebuddyElicitations((current) => {
      const next = new Map(current);
      for (const elicitationId of elicitationIds) next.delete(elicitationId);
      return next;
    });
  }), []);

  const handleApproveOnce = useCallback((toolCallId: string) => {
    const request = pendingApprovals.get(toolCallId);
    resolveApproval(toolCallId, request?.source === 'codex-app-server'
      ? { approved: true, scope: 'once' }
      : true);
    setPendingApprovals(prev => { const m = new Map(prev); m.delete(toolCallId); return m; });
    setResolvedApprovals(prev => new Map(prev).set(request?.itemId ?? toolCallId, true));
  }, [pendingApprovals]);

  const handleAlwaysAllow = useCallback((toolCallId: string, request: ApprovalRequest) => {
    if (request.source === 'codex-app-server') {
      resolveApproval(toolCallId, { approved: true, scope: 'session' });
      setPendingApprovals(prev => { const m = new Map(prev); m.delete(toolCallId); return m; });
      setResolvedApprovals(prev => new Map(prev).set(request.itemId ?? toolCallId, true));
      return;
    }
    const capabilityId = request.capabilityId ?? resolveCapabilityId(request.toolName);
    const persistGrants = buildGrantsFromApproval(capabilityId, request.args, request.chatSessionId);
    resolveApproval(toolCallId, { approved: true, persistGrants });
    setPendingApprovals(prev => { const m = new Map(prev); m.delete(toolCallId); return m; });
    setResolvedApprovals(prev => new Map(prev).set(toolCallId, true));
  }, []);

  const handleReject = useCallback((toolCallId: string) => {
    const request = pendingApprovals.get(toolCallId);
    resolveApproval(toolCallId, false);
    setPendingApprovals(prev => { const m = new Map(prev); m.delete(toolCallId); return m; });
    setResolvedApprovals(prev => new Map(prev).set(request?.itemId ?? toolCallId, false));
  }, [pendingApprovals]);

  const handleCodexUserInput = useCallback((
    interactionId: string,
    answers: Record<string, { answers: string[] }>,
  ) => {
    void respondCodexUserInput(interactionId, answers).catch((error) => {
      console.error('[Codex App Server] Failed to answer request_user_input:', error);
    });
  }, []);
  const handleCodebuddyElicitation = useCallback((
    elicitationId: string,
    action: CodebuddyElicitationAction,
    content?: Record<string, unknown>,
  ) => respondCodebuddyElicitation(elicitationId, action, content), []);
  const [preview, setPreview] = useState<{ src: string; name: string } | null>(null);
  const [zoom, setZoom] = useState(100);
  const [dragged, setDragged] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragPos = useRef({ x: 0, y: 0 });
  const dragStart = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const applyTransform = useCallback((z: number, x: number, y: number, animate: boolean) => {
    if (!imgRef.current) return;
    imgRef.current.style.transition = animate ? 'transform 0.25s ease' : 'none';
    imgRef.current.style.transform = `scale(${z / 100}) translate(${x / (z / 100)}px, ${y / (z / 100)}px)`;
  }, []);

  const zoomRef = useRef(100);
  const setZoomAndRef = useCallback((fn: (z: number) => number) => {
    setZoom(z => { const nz = fn(z); zoomRef.current = nz; return nz; });
  }, []);
  const zoomIn = useCallback(() => setZoomAndRef(z => { const nz = Math.min(z + 25, 200); applyTransform(nz, dragPos.current.x, dragPos.current.y, true); return nz; }), [applyTransform, setZoomAndRef]);
  const zoomOut = useCallback(() => setZoomAndRef(z => { const nz = Math.max(z - 25, 25); applyTransform(nz, dragPos.current.x, dragPos.current.y, true); return nz; }), [applyTransform, setZoomAndRef]);

  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -10 : 10;
    setZoomAndRef(z => {
      const nz = Math.max(25, Math.min(200, z + delta));
      applyTransform(nz, dragPos.current.x, dragPos.current.y, false);
      return nz;
    });
  }, [applyTransform, setZoomAndRef]);
  const openPreview = useCallback((src: string, name: string) => {
    setZoom(100); zoomRef.current = 100;
    setDragged(false);
    dragPos.current = { x: 0, y: 0 };
    setPreview({ src, name });
  }, []);

  const resetPreview = useCallback(() => {
    setZoom(100); zoomRef.current = 100;
    setDragged(false);
    dragPos.current = { x: 0, y: 0 };
    applyTransform(100, 0, 0, true);
  }, [applyTransform]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragStart.current = { startX: e.clientX, startY: e.clientY, origX: dragPos.current.x, origY: dragPos.current.y };
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragStart.current) return;
    if ((e.buttons & 1) === 0) { dragStart.current = null; return; }
    const x = dragStart.current.origX + (e.clientX - dragStart.current.startX);
    const y = dragStart.current.origY + (e.clientY - dragStart.current.startY);
    dragPos.current = { x, y };
    applyTransform(zoomRef.current, x, y, false);
  }, [applyTransform]);

  const endDrag = useCallback(() => {
    if (dragStart.current && (dragPos.current.x !== 0 || dragPos.current.y !== 0)) {
      setDragged(true);
    }
    dragStart.current = null;
  }, []);
  const { t } = useI18n();
  const hiddenParts = getAIPanelDiagnosticHiddenParts();
  const hideAttachments = isAIPanelDiagnosticPartHidden('attachments', hiddenParts);
  const hideMarkdown = isAIPanelDiagnosticPartHidden('markdown', hiddenParts);
  const hideToolCalls = isAIPanelDiagnosticPartHidden('toolcalls', hiddenParts);
  const [renderedTailCount, setRenderedTailCount] = useState(MESSAGE_RENDER_BATCH);
  const [activeJumpMessageId, setActiveJumpMessageId] = useState<string | null>(null);
  const [pendingJumpMessageId, setPendingJumpMessageId] = useState<string | null>(null);

  useEffect(() => {
    setRenderedTailCount(MESSAGE_RENDER_BATCH);
    setActiveJumpMessageId(null);
    setPendingJumpMessageId(null);
  }, [activeSessionId]);

  const hasAssistantMarkdown = useMemo(
    () => messages.some((message) => message.role === 'assistant' && Boolean(message.content)),
    [messages],
  );

  // Do not start Streamdown on expand. Import cannot be cancelled, and idle
  // right after open collides with the first few keystrokes. History stays
  // plaintext until send, composer blur, or a long unfocused delay.
  useEffect(() => {
    if (!hasAssistantMarkdown) return undefined;
    return scheduleAiMarkdownWarmup({
      isBusy: isAiComposerTyping,
      initialDelayMs: AI_MARKDOWN_WARMUP_INITIAL_DELAY_MS,
      resumeDelayMs: AI_MARKDOWN_WARMUP_RESUME_DELAY_MS,
    });
  }, [hasAssistantMarkdown]);

  const visibleMessages = useMemo(
    () => messages.filter((message) => message.role !== 'system'),
    [messages],
  );

  // While a jump target is active, re-resolve the tail against the current list
  // so streaming appends cannot slide the window past the selected message.
  const effectiveTailCount = activeJumpMessageId
    ? resolveTailCountForJumpTarget(visibleMessages, activeJumpMessageId, renderedTailCount)
    : renderedTailCount;

  const hiddenMessageCount = Math.max(0, visibleMessages.length - effectiveTailCount);
  const displayedMessages = hiddenMessageCount > 0
    ? visibleMessages.slice(-effectiveTailCount)
    : visibleMessages;

  const jumpEntries = useMemo(
    () => buildChatJumpEntries(visibleMessages, {
      emptyLabel: t('ai.chat.jumpUntitled'),
    }),
    [t, visibleMessages],
  );

  const handleJumpToMessage = useCallback((messageId: string) => {
    setActiveJumpMessageId(messageId);
    // Persist the expanded window so releasing the pin (or a spurious isAtBottom
    // flip) cannot unmount the jump target. Load-earlier progress is preserved
    // because we never reset renderedTailCount on pin release.
    setRenderedTailCount((count) =>
      resolveTailCountForJumpTarget(visibleMessages, messageId, count));
    setPendingJumpMessageId(messageId);
  }, [visibleMessages]);

  const handleReleaseJumpPin = useCallback(() => {
    setActiveJumpMessageId(null);
    setPendingJumpMessageId(null);
  }, []);

  useEffect(() => {
    if (!pendingJumpMessageId) return;
    const target = document.getElementById(chatMessageDomId(pendingJumpMessageId));
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setPendingJumpMessageId(null);
  }, [displayedMessages, pendingJumpMessageId]);

  const resolvedToolCallIds = new Set(
    displayedMessages
      .filter((m) => m.role === 'tool')
      .flatMap((m) => m.toolResults?.map((tr) => tr.toolCallId) ?? []),
  );
  const renderedPendingToolCallIds = new Set(
    displayedMessages
      .filter((message) => message.role === 'assistant')
      .flatMap((message) => (message.toolCalls ?? [])
        .filter((toolCall) => !resolvedToolCallIds.has(toolCall.id))
        .map((toolCall) => toolCall.id)),
  );
  const {
    byItemId: codexApprovalsByItemId,
    standalone: standaloneCodexApprovals,
  } = buildCodexApprovalRenderPlan(
    pendingApprovals,
    renderedPendingToolCallIds,
    activeSessionId,
  );

  // Build maps from toolCallId → toolName / toolArgs for display
  const toolCallNames = new Map<string, string>();
  const toolCallArgs = new Map<string, Record<string, unknown>>();
  for (const m of displayedMessages) {
    if (m.role === 'assistant' && m.toolCalls) {
      for (const tc of m.toolCalls) {
        toolCallNames.set(tc.id, tc.name);
        if (tc.arguments) toolCallArgs.set(tc.id, tc.arguments);
      }
    }
  }

  if (visibleMessages.length === 0 && !isStreaming) {
    return (
      <div className="flex-1 flex items-center justify-center px-6">
        <p className="text-[13px] text-muted-foreground/40 text-center">
          {t('ai.chat.emptyHint')}
        </p>
      </div>
    );
  }

  const lastAssistantMessage = displayedMessages.findLast(m => m.role === 'assistant');
  const showCompactionStatus = Boolean(
    activeCompaction
    && activeSessionId
    && activeCompaction.sessionId === activeSessionId,
  );

  const renderPendingToolCallCards = (
    toolCall: AgentToolCall,
    options: { historical: boolean; isToolRunning?: boolean },
  ): React.ReactElement[] => {
    const codexApprovals = codexApprovalsByItemId.get(toolCall.id) ?? [];
    if (codexApprovals.length > 0) {
      return codexApprovals.map(({ approvalId, request }) => (
        <div key={approvalId} className="px-2 py-1.5">
          <ToolCall
            name={toolCall.name}
            args={request.args}
            isInterrupted={false}
            approvalStatus="pending"
            approvalId={approvalId}
            onApproveOnce={() => handleApproveOnce(approvalId)}
            onAlwaysAllow={request.allowSession === false
              ? undefined
              : () => handleAlwaysAllow(approvalId, request)}
            alwaysAllowLabel={request.allowSession === false
              ? undefined
              : t('ai.codex.appServer.approval.allowSession')}
            onReject={() => handleReject(approvalId)}
          />
        </div>
      ));
    }

    const pendingRequest = pendingApprovals.get(toolCall.id);
    const isPending = Boolean(pendingRequest);
    const resolved = resolvedApprovals.get(toolCall.id);
    const approvalStatus = isPending
      ? "pending" as const
      : resolved === true
        ? "approved" as const
        : resolved === false
          ? "denied" as const
          : undefined;
    return [(
      <div key={toolCall.id} className="px-2 py-1.5">
        <ToolCall
          name={toolCall.name}
          args={toolCall.arguments}
          isInterrupted={options.historical ? !isPending : undefined}
          isLoading={options.historical ? undefined : Boolean(options.isToolRunning && !isPending)}
          approvalStatus={approvalStatus}
          approvalId={isPending ? toolCall.id : undefined}
          onApproveOnce={() => handleApproveOnce(toolCall.id)}
          onAlwaysAllow={() => handleAlwaysAllow(toolCall.id, pendingRequest ?? {
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            args: toolCall.arguments ?? {},
            chatSessionId: activeSessionId ?? undefined,
          })}
          onReject={() => handleReject(toolCall.id)}
        />
      </div>
    )];
  };

  const conversation = (
    <>
    <Conversation className="flex-1">
      <ConversationContent className="gap-1.5 px-4 py-2">
        {hiddenMessageCount > 0 && (
          <button
            type="button"
            onClick={() => setRenderedTailCount((count) =>
              Math.max(count, effectiveTailCount) + MESSAGE_RENDER_STEP)}
            className="w-full py-2 text-center text-[12px] text-muted-foreground/50 hover:text-muted-foreground transition-colors cursor-pointer"
          >
            {t('ai.chat.loadEarlierMessages').replace('{n}', String(hiddenMessageCount))}
          </button>
        )}
        {(() => {
          const renderSingleMessage = (message: ChatMessage, idx: number, opts?: { expandedToolDetails?: boolean }) => {
          if (message.role === 'tool') {
            // Group consecutive tool messages into a collapsible section
            // Skip if this is NOT the first in a consecutive run
            const prevIsTool = idx > 0 && displayedMessages[idx - 1].role === "tool";
            if (prevIsTool || hideToolCalls) return null;

            // Collect this run of consecutive tool messages
            let end = idx + 1;
            while (end < displayedMessages.length && displayedMessages[end].role === "tool") end++;
            const group = displayedMessages.slice(idx, end);
            const toolResults = group.flatMap((toolMsg) =>
              (toolMsg.toolResults ?? []).map((tr) => {
                const args = toolCallArgs.get(tr.toolCallId);
                const resultToolName = typeof tr.toolName === 'string' ? tr.toolName : undefined;
                const pairedToolName = toolCallNames.get(tr.toolCallId);
                const artifactToolName =
                  inferArtifactToolNameFromCliArgs(args)
                  ?? normalizeArtifactToolName(resultToolName)
                  ?? normalizeArtifactToolName(pairedToolName);
                return {
                  toolCallId: tr.toolCallId,
                  name: pairedToolName || resultToolName || tr.toolCallId,
                  artifactToolName,
                  args,
                  content: tr.content,
                  isError: tr.isError,
                };
              }),
            );
            const groupTotal = toolResults.length;

            // Expanded while the agent is still working (no assistant response follows)
            const hasAssistantAfter = end < displayedMessages.length
              && displayedMessages[end].role === "assistant";

            const renderToolResultItem = (item: typeof toolResults[number]) => {
              const artifactToolName = item.artifactToolName ?? item.name;
              const terminalArtifact = parseTerminalToolArtifact(artifactToolName, item.content);
              if (terminalArtifact) {
                return (
                  <TerminalArtifactToolResult
                    key={item.toolCallId}
                    artifact={terminalArtifact}
                    toolName={artifactToolName}
                    args={item.args}
                    result={item.content}
                    isError={item.isError}
                  />
                );
              }
              const artifact = parseVaultToolArtifact(artifactToolName, item.content);
              if (artifact) {
                return (
                  <VaultArtifactToolResult
                    key={item.toolCallId}
                    artifact={artifact}
                    toolName={artifactToolName}
                    args={item.args}
                    result={item.content}
                    isError={item.isError}
                  />
                );
              }
              return (
                <React.Profiler key={item.toolCallId} {...getAIPanelProfilerProps("AIChatPanel.ToolCall.Result")}>
                  <div>
                    <ToolCall
                      name={item.name}
                      args={item.args}
                      result={item.content}
                      isError={item.isError}
                    />
                  </div>
                </React.Profiler>
              );
            };

            // 2026-12-28 用户要求：agent 执行过程中的中间工具调用默认折叠，可展开看详情。
            // 原来 groupTotal === 1 直接平铺（Claude Code 一次一工具 → 整屏都是工具卡片），
            // 现统一收进 ToolCallGroup 且默认收起；审批确认卡走下方独立分支不受影响。
            void hasAssistantAfter;
            return (
              <ToolCallGroup
                key={`tool-group-${message.id}`}
                count={groupTotal}
                defaultExpanded={opts?.expandedToolDetails ?? false}
              >
                {toolResults.map(renderToolResultItem)}
              </ToolCallGroup>
            );
          }

          const isUser = message.role === 'user';
          const isLastAssistant = message === lastAssistantMessage;
          const isThisStreaming = isStreaming && isLastAssistant;
          // Turn boundary: the next non-tool message is a new user turn (or none).
          // The branch action only makes sense where a reply actually finished.
          let nextTurnIdx = idx + 1;
          while (nextTurnIdx < displayedMessages.length && displayedMessages[nextTurnIdx].role === 'tool') {
            nextTurnIdx += 1;
          }
          const isAssistantTurnEnd = !isUser
            && (nextTurnIdx >= displayedMessages.length || displayedMessages[nextTurnIdx].role === 'user');
          // Avatar grouping (2026-12-11): one agent reply turn spans several
          // consecutive assistant messages (thinking / tool calls / final text).
          // Show the badge only on the FIRST assistant message of each turn;
          // later messages get an invisible 24×24 spacer so columns stay aligned.
          let prevTurnIdx = idx - 1;
          while (prevTurnIdx >= 0 && displayedMessages[prevTurnIdx].role === 'tool') {
            prevTurnIdx -= 1;
          }
          const isFirstAssistantInTurn = !isUser
            && (prevTurnIdx < 0 || displayedMessages[prevTurnIdx].role === 'user');
          const showBranchAction = Boolean(
            onBranchFromMessage
            && isAssistantTurnEnd
            && !isThisStreaming
            && (message.content.trim().length > 0 || !!message.errorInfo),
          );

          return (
            <div
              key={message.id}
              id={chatMessageDomId(message.id)}
              className="flex w-full items-start gap-2"
              data-chat-avatar-row={message.role}
            >
              {!isUser && (isFirstAssistantInTurn
                ? <AssistantChatAvatar agent={assistantAgent ?? BUILTIN_ASSISTANT_ICON} />
                : <div className="h-6 w-6 shrink-0" aria-hidden="true" data-chat-avatar-spacer="true" />
              )}
              <Message
                className="min-w-0 flex-1"
                from={message.role}
                onContextMenu={(event) => {
                  if (!onQuoteMessage || !message.content.trim()) return;
                  event.preventDefault();
                  const menuX = Math.min(event.clientX, window.innerWidth - 210);
                  const menuY = Math.min(event.clientY, window.innerHeight - 140);
                  let selected: string | null = null;
                  const sel = window.getSelection();
                  if (sel && !sel.isCollapsed) {
                    const text = sel.toString().trim();
                    const anchor = sel.anchorNode;
                    const hostEl = event.currentTarget;
                    if (text && anchor && hostEl.contains(anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement)) {
                      selected = text;
                    }
                  }
                  setMsgContextMenu({ x: menuX, y: menuY, fullText: message.content, selectedText: selected });
                }}
              >
              <MessageContent from={message.role}>
                {/* Thinking block */}
                {!isUser && message.thinking && (
                  <ThinkingBlock
                    content={message.thinking}
                    isStreaming={!!isThisStreaming && !message.content}
                    durationMs={message.thinkingDurationMs}
                  />
                )}

                {!isUser && (message.agentActivities?.length || message.usage) && (
                  <AgentActivityGroup
                    activities={message.agentActivities}
                    usage={message.usage}
                    isStreaming={!!isThisStreaming}
                    t={t}
                  />
                )}

                {/* User attachments (images, files) — fallback to legacy `images` field */}
                {isUser && !hideAttachments && (message.attachments ?? message.images)?.length && (
                  <div className="flex gap-1.5 flex-wrap mb-1">
                    {(message.attachments ?? message.images)!.map((att, i) => (
                      att.terminalSelection ? (
                        <div
                          key={att.filename ? `${att.filename}-${i}` : `att-${message.id}-${i}`}
                          className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md bg-muted/20 border border-border/20 text-[11px] text-foreground/70"
                        >
                          <SquareTerminal size={12} className="text-muted-foreground/60 shrink-0" />
                          <span className="truncate max-w-[150px]">{att.filename || 'terminal selection'}</span>
                        </div>
                      ) : att.vaultNoteId ? (
                        <div
                          key={att.filename ? `${att.filename}-${i}` : `att-${message.id}-${i}`}
                          className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md bg-muted/20 border border-border/20 text-[11px] text-foreground/70"
                        >
                          <BookOpen size={12} className="text-muted-foreground/60 shrink-0" />
                          <span className="truncate max-w-[150px]">{att.vaultNoteTitle || att.filename || 'note'}</span>
                        </div>
                      ) : att.mediaType.startsWith('image/') ? (
                        <img
                          key={att.filename ? `${att.filename}-${i}` : `att-${message.id}-${i}`}
                          src={`data:${att.mediaType};base64,${att.base64Data}`}
                          alt={att.filename || 'image'}
                          className="max-h-[120px] max-w-[200px] rounded-md object-contain border border-border/20 cursor-pointer hover:opacity-80 transition-opacity"
                          onClick={() => openPreview(`data:${att.mediaType};base64,${att.base64Data}`, att.filename || 'image')}
                        />
                      ) : (
                        <div
                          key={att.filename ? `${att.filename}-${i}` : `att-${message.id}-${i}`}
                          className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md bg-muted/20 border border-border/20 text-[11px] text-foreground/70"
                        >
                          <FileText size={12} className="text-muted-foreground/60 shrink-0" />
                          <span className="truncate max-w-[120px]">{att.filename || 'file'}</span>
                        </div>
                      )
                    ))}
                  </div>
                )}

                {message.content && (
                  isUser
                    ? <div className={ASSISTANT_PLAIN_TEXT_CLASS} data-ai-chat-plain-body="user">
                        <MentionUserMessage
                          text={message.content}
                          agents={mentionAgents}
                          files={mentionFiles}
                          hosts={hosts}
                          notes={notes}
                        />
                      </div>
                    : shouldRenderAssistantAsPlainText({ hideMarkdown })
                      ? (
                          <div
                            className={ASSISTANT_PLAIN_TEXT_CLASS}
                            data-ai-content="plain"
                            data-ai-chat-plain-body="assistant"
                          >
                            {message.content}
                          </div>
                        )
                      : (
                          <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Markdown')}>
                            <div data-ai-content="markdown">
                              <LazyMessageResponse deferUntilWarm isAnimating={!!isThisStreaming}>
                                {message.content}
                              </LazyMessageResponse>
                            </div>
                          </React.Profiler>
                        )
                )}

                {!isUser && message.content && (
                  <LocalArtifactCards content={message.content} isStreaming={!!isThisStreaming} />
                )}

                {/* Pending tool calls from the *last* assistant message are rendered
                    after all tool-result messages (see below) for chronological order.
                    Unresolved tool calls from earlier or cancelled messages are shown
                    inline — as interrupted, or with approval controls if still pending. */}
{(() => {
                  if (hideToolCalls) return null;
                  if (message === lastAssistantMessage && message.executionStatus !== "cancelled") return null;
                  const unresolvedTcs = message.toolCalls?.filter((tc) => !resolvedToolCallIds.has(tc.id)) ?? [];
                  if (unresolvedTcs.length === 0) return null;
                  const approvalCardCount = unresolvedTcs.reduce(
                    (count, toolCall) => count + Math.max(1, codexApprovalsByItemId.get(toolCall.id)?.length ?? 0),
                    0,
                  );
                  return (
                    <ToolCallGroup count={approvalCardCount} defaultExpanded={opts?.expandedToolDetails ?? false}>
                      {unresolvedTcs.flatMap((toolCall) => renderPendingToolCallCards(toolCall, {
                        historical: true,
                      }))}
                    </ToolCallGroup>
                  );
                })()}

                {/* Status text with shimmer */}
                {message.statusText && (
                  <div className="py-1">
                    <span className="thinking-shimmer text-xs">
                      {resolveCompactionStatusText(message.statusText, t)}
                    </span>
                  </div>
                )}

                {/* Error info */}
                {message.errorInfo && (
                  <div className="flex items-start gap-2 px-3 py-2 rounded-md bg-destructive/10 border border-destructive/20 text-sm">
                    <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <p className="text-destructive font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                        {message.errorInfo.message}
                      </p>
                      {message.errorInfo.retryable && (
                        <p className="text-muted-foreground text-xs mt-1">{t('ai.chat.retryHint')}</p>
                      )}
                    </div>
                  </div>
                )}
                {/* Branch from this turn moved into MessageActionsRow (2026-11-23):
                    「分支」 + 复制/添加到对话 icons now share one hover row. */}
              </MessageContent>
              {/* Hover actions — icon-only, outside the bubble; for user messages
                  the row hugs the bubble's right edge (messageShell puts user
                  content at ml-auto, so this row aligns under the bubble).
                  Assistant turn ends also carry the 「分支」 action here. */}
              {!(isThisStreaming && !isUser) && (
                <MessageActionsRow
                  message={message}
                  t={t}
                  onQuoteMessage={onQuoteMessage}
                  onEditMessage={onEditMessage}
                  onRewindMessage={onRewindMessage}
                  branch={showBranchAction && onBranchFromMessage ? {
                    messageId: message.id,
                    onBranchFromMessage,
                    label: t('ai.chat.branch.fromMessage'),
                    hint: t('ai.chat.branch.fromMessageHint'),
                  } : null}
                />
              )}
            </Message>
              {isUser && <UserChatAvatar t={t} />}
            </div>
          );
          };
          // 2026-12-28：连续中间过程合并为一个总折叠组（默认收起），正文/错误/用户消息留在外部。
          const processBlocks = buildProcessRenderBlocks(
            displayedMessages,
            isStreaming ? lastAssistantMessage?.id : undefined,
          );
          return processBlocks.map((block) => {
            if (block.kind === 'single') {
              return renderSingleMessage(block.messages[0], block.indices[0]);
            }
            return (
              <ProcessStepsGroup
                key={`process-steps-${block.indices[0]}`}
                toolCount={block.toolCount}
                stepCount={block.messages.length}
              >
                {block.messages.map((m, k) => renderSingleMessage(m, block.indices[k], { expandedToolDetails: true }))}
              </ProcessStepsGroup>
            );
          });
        })()}

        {/* Pending tool calls from the last assistant message — rendered here
            (after all tool-result messages) so they appear at the bottom. */}
{(() => {
          if (hideToolCalls) return null;
          const pendingTcs = lastAssistantMessage?.toolCalls?.filter((tc) =>
            !resolvedToolCallIds.has(tc.id) && lastAssistantMessage.executionStatus !== "cancelled",
          ) ?? [];
          if (pendingTcs.length === 0) return null;
          const isActive = lastAssistantMessage.executionStatus !== "error";
          const isToolRunning = !!(isStreaming && lastAssistantMessage.executionStatus === "running");
          const approvalCardCount = pendingTcs.reduce(
            (count, toolCall) => count + Math.max(1, codexApprovalsByItemId.get(toolCall.id)?.length ?? 0),
            0,
          );
          return (
            <ToolCallGroup count={approvalCardCount} defaultExpanded={isActive}>
              {pendingTcs.flatMap((toolCall) => renderPendingToolCallCards(toolCall, {
                historical: false,
                isToolRunning,
              }))}
            </ToolCallGroup>
          );
        })()}

        {/* Standalone MCP/SDK approval requests (not tied to SDK tool calls) */}
        {!hideToolCalls && Array.from(pendingApprovals.entries())
          .filter(([id, req]) => {
            if (!id.startsWith('mcp_approval_')) return false;
            // External MCP approvals render in ExternalMcpApprovalsHost so they
            // remain visible even when the Catty AI panel is closed.
            if (req.chatSessionId === '__external_mcp__') return false;
            return !activeSessionId || req.chatSessionId === activeSessionId;
          })
          .map(([id, req]) => {
            return (
              <React.Profiler key={id} {...getAIPanelProfilerProps('AIChatPanel.ToolCall.Approval')}>
                <div>
                  <ToolCall
                    name={req.toolName}
                    args={req.args}
                    isLoading={false}
                    isInterrupted={false}
                    approvalStatus={'pending'}
                    approvalId={id}
                    onApproveOnce={() => handleApproveOnce(id)}
                    onAlwaysAllow={() => handleAlwaysAllow(id, req)}
                    onReject={() => handleReject(id)}
                  />
                </div>
              </React.Profiler>
            );
          })}

        {!hideToolCalls && standaloneCodexApprovals
          .map(({ approvalId, request }) => (
            <React.Profiler key={approvalId} {...getAIPanelProfilerProps('AIChatPanel.ToolCall.Approval')}>
              <div>
                <ToolCall
                  name={request.toolName}
                  args={request.args}
                  isLoading={false}
                  isInterrupted={false}
                  approvalStatus="pending"
                  approvalId={approvalId}
                  onApproveOnce={() => handleApproveOnce(approvalId)}
                  onAlwaysAllow={request.allowSession === false
                    ? undefined
                    : () => handleAlwaysAllow(approvalId, request)}
                  alwaysAllowLabel={request.allowSession === false
                    ? undefined
                    : t('ai.codex.appServer.approval.allowSession')}
                  onReject={() => handleReject(approvalId)}
                />
              </div>
            </React.Profiler>
          ))}

        {Array.from(pendingCodexInteractions.values())
          .filter((interaction): interaction is Extract<CodexAppServerInteraction, { kind: 'user-input' }> => interaction.kind === 'user-input')
          .filter((interaction) => !activeSessionId || interaction.chatSessionId === activeSessionId)
          .map((interaction) => (
            <CodexUserInputCard
              key={interaction.interactionId}
              interaction={interaction}
              onSubmit={(answers) => handleCodexUserInput(interaction.interactionId, answers)}
              onSkip={() => handleCodexUserInput(interaction.interactionId, {})}
            />
          ))}
        {(Array.from(pendingCodebuddyElicitations.values()) as CodebuddyElicitation[])
          .filter((elicitation) => !activeSessionId || elicitation.chatSessionId === activeSessionId)
          .map((elicitation) => (
            <CodebuddyElicitationCard
              key={`${elicitation.elicitationId}:${elicitation.requestInstanceId ?? 0}`}
              elicitation={elicitation}
              onRespond={(action, content) =>
                handleCodebuddyElicitation(elicitation.elicitationId, action, content)}
            />
          ))}
        {/* Transient compaction status — inline, no banner */}
        {showCompactionStatus && activeCompaction && (
          <div className="py-1">
            <span className="thinking-shimmer text-xs text-muted-foreground">
              {compactionStatusText(activeCompaction.trigger, t)}
            </span>
          </div>
        )}

        {/* Streaming indicator — only when no content and no thinking yet */}
        {isStreaming && !lastAssistantMessage?.content && !lastAssistantMessage?.thinking && (
          <div className="flex items-center gap-1 py-2">
            <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce [animation-delay:0ms]" />
            <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce [animation-delay:150ms]" />
            <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 animate-bounce [animation-delay:300ms]" />
          </div>
        )}
      </ConversationContent>
      <ChatJumpNav
        entries={jumpEntries}
        activeMessageId={activeJumpMessageId}
        isStreaming={!!isStreaming}
        onSelect={handleJumpToMessage}
        onReleasePin={handleReleaseJumpPin}
      />
      <ConversationScrollButton onClick={handleReleaseJumpPin} />
    </Conversation>

    {/* Image preview lightbox */}
    <Dialog open={!!preview} onOpenChange={(open) => { if (!open) setPreview(null); }}>
      <DialogContent
        hideCloseButton
        className="max-w-[min(90vw,800px)] max-h-[min(90vh,700px)] min-w-[280px] min-h-[200px] w-fit p-0 gap-0 focus:outline-none shadow-2xl"
      >
        {/* Title bar: filename | zoom controls | close — all in one flex row */}
        <div className="flex items-center h-10 px-3 border-b border-border/40 gap-2 shrink-0">
          <DialogTitle className="text-sm font-medium truncate flex-1">{preview?.name}</DialogTitle>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={resetPreview}
              disabled={zoom === 100 && !dragged}
              className="p-1 rounded hover:bg-muted disabled:opacity-30 transition-colors text-muted-foreground"
              aria-label={t('common.reset')}
            >
              <RotateCcw size={14} />
            </button>
            <div className="w-px h-3.5 bg-border/40 mx-0.5" />
            <button
              onClick={zoomOut}
              disabled={zoom <= 25}
              className="p-1 rounded hover:bg-muted disabled:opacity-30 transition-colors text-muted-foreground"
              aria-label={t('common.zoomOut')}
            >
              <ZoomOut size={14} />
            </button>
            <span className="text-xs text-muted-foreground tabular-nums w-9 text-center select-none">{zoom}%</span>
            <button
              onClick={zoomIn}
              disabled={zoom >= 200}
              className="p-1 rounded hover:bg-muted disabled:opacity-30 transition-colors text-muted-foreground"
              aria-label={t('common.zoomIn')}
            >
              <ZoomIn size={14} />
            </button>
          </div>
          <button
            onClick={() => setPreview(null)}
            className="p-1 rounded hover:bg-muted transition-colors text-muted-foreground shrink-0"
            aria-label={t('common.close')}
          >
            <X size={14} />
          </button>
        </div>
        {/* Image area with drag support */}
        {preview && (
          <div
            className="overflow-hidden flex items-center justify-center"
            style={{
              height: 'calc(min(90vh, 700px) - 40px)',
              cursor: 'grab',
              // Clamp aspect ratio: if image is extremely tall/wide, the container
              // constrains it; object-contain handles the rest.
              aspectRatio: 'auto',
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onWheel={onWheel}
            onLostPointerCapture={endDrag}
          >
            <img
              ref={imgRef}
              src={preview.src}
              alt={preview.name}
              draggable={false}
              className="select-none max-w-full max-h-full object-contain"
              style={{ transition: 'transform 0.25s ease' }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>

    {/* 消息右键菜单：添加到对话 / 引用 */}
    {msgContextMenu && typeof document !== 'undefined' && createPortal(
      <div
        className="fixed z-[1200] min-w-[180px] overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-xl"
        style={{ left: msgContextMenu.x, top: msgContextMenu.y }}
        data-chat-message-context-menu="true"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* 2026-12-28 用户指定：只保留一个「引用」入口，默认引用选中部分（无选中则引用整条）。 */}
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-primary/10 hover:text-primary"
          data-chat-context-quote="true"
          onClick={() => {
            const text = msgContextMenu.selectedText || msgContextMenu.fullText;
            setMsgContextMenu(null);
            window.getSelection()?.removeAllRanges();
            onQuoteMessage?.(text);
          }}
        >
          <MessageSquarePlus size={14} className="shrink-0 text-primary" />
          <span>{t('ai.chat.msgQuote')}</span>
        </button>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-muted"
          onClick={() => {
            const text = msgContextMenu.selectedText || msgContextMenu.fullText;
            setMsgContextMenu(null);
            void navigator.clipboard?.writeText(text);
          }}
        >
          <Copy size={14} className="shrink-0 text-muted-foreground" />
          <span>{t('ai.chat.msgCopy')}</span>
        </button>
      </div>,
      document.body,
    )}
    </>
  );

  if (shouldProvideVaultArtifactNavigation({
    onOpenVaultNote,
    onOpenVaultHost,
    onOpenVaultSnippet,
    onOpenVaultSection,
  })) {
    return (
      <VaultArtifactNavigationProvider
        notes={notes}
        hosts={hosts}
        snippets={snippets}
        onOpenVaultNote={onOpenVaultNote}
        onOpenVaultHost={onOpenVaultHost}
        onOpenVaultSnippet={onOpenVaultSnippet}
        onOpenVaultSection={onOpenVaultSection}
      >
        {conversation}
      </VaultArtifactNavigationProvider>
    );
  }

  return conversation;
};

function areMessagesEqual(prev: ChatMessageListProps, next: ChatMessageListProps): boolean {
  if (prev.isStreaming !== next.isStreaming) return false;
  if (prev.activeSessionId !== next.activeSessionId) return false;
  if (prev.notes !== next.notes) return false;
  if (prev.hosts !== next.hosts) return false;
  if (prev.snippets !== next.snippets) return false;
  if (prev.mentionAgents !== next.mentionAgents) return false;
  if (prev.mentionFiles !== next.mentionFiles) return false;
  if (prev.onOpenVaultNote !== next.onOpenVaultNote) return false;
  if (prev.onOpenVaultHost !== next.onOpenVaultHost) return false;
  if (prev.onOpenVaultSnippet !== next.onOpenVaultSnippet) return false;
  if (prev.onOpenVaultSection !== next.onOpenVaultSection) return false;
  if (prev.messages.length !== next.messages.length) return false;
  if (prev.messages === next.messages) return true;

  // Shallow-compare each message by reference
  for (let i = 0; i < prev.messages.length; i++) {
    if (prev.messages[i] !== next.messages[i]) {
      // For the last message during streaming, compare by content to avoid
      // re-renders when only the array reference changed but content is the same
      const p = prev.messages[i];
      const n = next.messages[i];
      if (
        p.id !== n.id ||
        p.content !== n.content ||
        p.thinking !== n.thinking ||
        p.role !== n.role ||
        p.statusText !== n.statusText ||
        p.executionStatus !== n.executionStatus ||
        p.errorInfo !== n.errorInfo ||
        p.toolCalls !== n.toolCalls ||
        p.toolResults !== n.toolResults ||
        p.agentActivities !== n.agentActivities ||
        p.usage !== n.usage
      ) {
        return false;
      }
    }
  }

  return true;
}

export default React.memo(ChatMessageList, areMessagesEqual);
