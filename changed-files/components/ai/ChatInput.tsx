/**
 * ChatInput - Zed-style bottom input area for the AI chat panel
 *
 * Thin wrapper around the AI Elements prompt-input components.
 * Bordered textarea with monospace placeholder, expand toggle,
 * and a bottom toolbar with muted controls + subtle send button.
 */

import { ArrowUp, AtSign, BookOpen, Check, ChevronDown, ChevronRight, Cpu, Eye, FileText, ImageIcon, Loader2, MessageSquare, Package, Plus, ShieldCheck, SquareTerminal, X, Zap } from 'lucide-react';
import {
  resolveModelSelectionWithThinking,
  resolveThinkingSelection,
  type ComposerModelPrefs,
} from '../../infrastructure/ai/composerPicker';
import {
  cattyReasoningLevelsForSelection,
  resolveVisibleCattyThinkingLevel,
} from '../../infrastructure/ai/cattyReasoning';
import {
  readComposerModelPrefs,
  rememberComposerRecentModel,
  subscribeComposerModelPrefs,
  toggleComposerPinnedModel,
} from '../../infrastructure/ai/composerModelPrefs';
import {
  ComposerModelPicker,
  COMPOSER_MODEL_PICKER_WIDTH,
  COMPOSER_PROVIDER_PICKER_WIDTH,
} from './ComposerModelPicker';
import { ComposerThinkingChip } from './ComposerThinkingChip';
import {
  buildSlashCommandItems,
  filterQuickMessages,
  filterSystemSlashCommands,
  filterUserSkillsForSlash,
  getSlashCommandItemKey,
  getSystemSlashCommand,
  SYSTEM_BUILTIN_SLASH_COMMANDS,
  type AIQuickMessage,
  type SlashCommandItem,
  type UserSkillSlashOption,
} from '../../infrastructure/ai/quickMessages';
import { SlashCommandPicker } from './SlashCommandPicker';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { createPortal } from 'react-dom';
import type { FormEvent } from 'react';
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from '../ai-elements/prompt-input';
import type { PromptInputStatus } from '../ai-elements/prompt-input';
import type { AgentModelPreset, AIPermissionMode, ProviderConfig, UploadedFile } from '../../infrastructure/ai/types';
import type { VaultNote } from '../../domain/models';
import { createVaultNoteSearchIndex } from '../../domain/notes';
import { ProviderIconBadge } from '../settings/tabs/ai/ProviderIconBadge';
import { VariableSizeVirtualList, type VariableSizeVirtualListHandle } from '../ui/VariableSizeVirtualList';
import { MentionHighlightOverlay } from './MentionHighlightOverlay';
import { MentionGroupedMenu, type MentionGroupSpec, type MentionGroupedMenuHandle } from './MentionGroupedMenu';
import {
  splitMentionSegments,
  getAgentMentionLabel,
  moveCaretAcrossMention,
  findMentionAtCaret,
  findMentionAtOffset,
  type MentionAgentLike,
  type MentionHostLike,
  type MentionNoteLike,
  type MentionModelLike,
} from '../../application/ai/taskRouter';
import { getModelMentionLabel, resolveFavoriteModels } from '../../application/ai/modelMention';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { isAppLockOverlayActive } from '../../infrastructure/appLockOverlayDom';
import type { AgentContextUsage } from '../../application/state/useAgentCompactionUi';
import { markAiComposerActivity, setAiComposerComposing } from './aiMarkdownWarmup';
import {
  CHAT_INPUT_DEFAULT_HEIGHT,
  CHAT_INPUT_MAX_HEIGHT,
  CHAT_INPUT_MIN_HEIGHT,
  CHAT_INPUT_PANEL_RESERVE,
  resolveChatInputAriaHeight,
  resolveChatInputMaxHeight,
  resolveChatInputResizeHeight,
  resolveVisibleChatInputHeight,
  resolveVisibleChatInputMaxHeight,
} from './chatInputResize';

const PERMISSION_PICKER_WIDTH = 200;
const THINKING_PICKER_WIDTH = 168;
const MENU_VIEWPORT_GUTTER = 8;
const CONTEXT_USAGE_RING_RADIUS = 10;
const CONTEXT_USAGE_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_USAGE_RING_RADIUS;

function formatContextTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}K`;
  return String(Math.max(0, Math.round(tokens)));
}

/**
 * Provider picker payload used by Catty Agent. When set, the model chip
 * opens a single-column model list. The current provider sits on a
 * one-line header that drills into a second-level provider list.
 */
export interface ProviderSwitcherConfig {
  /** Every configured provider — Settings-level visibility, not the
   *  `enabled` toggle, since the user expects to swap between everything
   *  they've set up. */
  providers: ProviderConfig[];
  /** Currently bound provider id (falls back to providers[0] when missing). */
  selectedProviderId?: string;
  /** Currently bound model id under the selected provider. */
  selectedModelId?: string;
  /** Fires when the user picks a (providerId, modelId) pair. */
  onSelect: (providerId: string, modelId: string, contextWindow?: number) => void;
}

type ComposerHasTextStore = {
  subscribe: (listener: () => void) => () => void;
  get: () => boolean;
  set: (next: boolean) => void;
};

function createComposerHasTextStore(initial: boolean): ComposerHasTextStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => value,
    set: (next) => {
      if (value === next) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

const ComposerSendUi = React.memo(function ComposerSendUi({
  hasTextStore,
  hasTerminalSelectionAttachment,
  composerDisabled,
  disabled,
  isStreaming,
  canSteer,
  isSteering,
  status,
  onStop,
  steerSendingLabel,
  steerLabel,
}: {
  hasTextStore: ComposerHasTextStore;
  hasTerminalSelectionAttachment: boolean;
  composerDisabled: boolean;
  disabled: boolean;
  isStreaming: boolean;
  canSteer: boolean;
  isSteering: boolean;
  status: PromptInputStatus;
  onStop?: () => void;
  steerSendingLabel: string;
  steerLabel: string;
}) {
  const hasComposerText = useSyncExternalStore(hasTextStore.subscribe, hasTextStore.get, hasTextStore.get);
  const sendDisabled = (!hasComposerText && !hasTerminalSelectionAttachment) || disabled;
  if (isStreaming && canSteer) {
    return (
      <>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="submit"
              disabled={(!hasComposerText && !hasTerminalSelectionAttachment) || composerDisabled}
              aria-label={isSteering ? steerSendingLabel : steerLabel}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-foreground/20 bg-foreground text-background shadow-sm transition-colors hover:bg-foreground/90 disabled:border-border/80 disabled:bg-muted/52 disabled:text-foreground/72"
            >
              {isSteering ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={14} />}
            </button>
          </TooltipTrigger>
          <TooltipContent>{isSteering ? steerSendingLabel : steerLabel}</TooltipContent>
        </Tooltip>
        <PromptInputSubmit status="streaming" onStop={onStop} />
      </>
    );
  }
  return (
    <PromptInputSubmit
      status={status}
      onStop={onStop}
      disabled={sendDisabled}
    />
  );
});

export interface FavoriteModelPoolLike {
  modelId: string;
  label: string;
  vendor: string;
  backend: { kind: 'provider'; providerId: string } | { kind: 'agent'; agentId: string };
}

/**
 * Provider catalog display names, so the @收藏模型 list names a model exactly
 * like the model picker does ("国外-免费", not a guessed "@Claude").
 *
 * 2026-12-24 user report: "收藏与显示的模型名称不一致" — the picker showed
 * "国外-免费" while the mention menu showed "@Claude" for the same model.
 */
export interface FavoriteModelNames {
  /** `providerId::modelId` → the model picker row's display name. */
  models: ReadonlyMap<string, string>;
  /** providerId → the provider's display name (vendor line). */
  providers: ReadonlyMap<string, string>;
}

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onCompact?: () => void;
  /** When false, hide/ignore `/compact` so the composer is not cleared as a silent no-op. */
  canCompact?: boolean;
  contextUsage?: AgentContextUsage | null;
  onSteer?: () => void;
  onStop?: () => void;
  isStreaming?: boolean;
  canSteer?: boolean;
  isSteering?: boolean;
  lockTurnConfiguration?: boolean;
  disabled?: boolean;
  providerName?: string;
  modelName?: string;
  agentName?: string;
  placeholder?: string;
  /** Available model presets for the current agent */
  modelPresets?: AgentModelPreset[];
  /** Currently selected model ID */
  selectedModelId?: string;
  /** Callback when user selects a model */
  onModelSelect?: (modelId: string) => void;
  /** Attached files (images, PDFs, etc.) */
  files?: UploadedFile[];
  /** Callback to add files (paste/drop) */
  onAddFiles?: (files: File[]) => void;
  /** Callback to remove a file */
  onRemoveFile?: (id: string) => void;
  /** Quoted message snippets rendered as standalone chips above the textarea (ChatGPT-style). */
  quotedSnippets?: ReadonlyArray<{ id: string; text: string }>;
  /** Callback to remove a quoted snippet chip */
  onRemoveQuotedSnippet?: (id: string) => void;
  /** Available Vault hosts for @ mention (all saved hosts, not just active sessions) */
  hosts?: Array<{ id: string; hostname: string; label: string; connected?: boolean }>;
  /** Workspace files available for @ mention (basename token + full path). */
  workspaceFiles?: Array<{ token: string; path: string }>;
  /** Callback when the user picks a workspace file from the @ mention menu. */
  onMentionFile?: (file: { token: string; path: string }) => void;
  /** Available Vault → Notes entries for the Mention Note picker */
  notes?: VaultNote[];
  /** Registries for whole-token @mention highlighting in the composer text. */
  mentionAgents?: MentionAgentLike[];
  mentionNotes?: MentionNoteLike[];
  /** Callback when the user picks a note to attach as context */
  onMentionNote?: (note: VaultNote) => void;
  /** User skills currently selected for the next send */
  selectedUserSkills?: Array<{ id: string; slug: string; name: string; description: string }>;
  /** Available user skills for /skill-slug insertion */
  userSkills?: Array<{ id: string; slug: string; name: string; description: string }>;
  /** Custom slash prompts configured in Settings → AI */
  quickMessages?: AIQuickMessage[];
  /** Callback to add a selected user skill */
  onAddUserSkill?: (slug: string) => void;
  /** Callback to remove a selected user skill */
  onRemoveUserSkill?: (slug: string) => void;
  /** Permission mode (only shown for Catty Agent) */
  permissionMode?: AIPermissionMode;
  /** Callback when user changes permission mode */
  onPermissionModeChange?: (mode: AIPermissionMode) => void;
  /**
   * Provider→model two-level picker payload. When provided, replaces the
   * single-list model dropdown with a provider-aware picker. Used for the
   * Catty Agent only — external SDK agents (Claude/Codex) keep the
   * `modelPresets` dropdown because their provider is wired inside the CLI.
   */
  providerSwitcher?: ProviderSwitcherConfig;
  /** Scope key for recent/pinned model prefs. */
  pickerScope?: string;
  /** Catty-only reasoning effort, stored separately from the model id. */
  thinkingLevel?: string;
  onThinkingLevelChange?: (level: string) => void;
  /** Hidden retained panels must not leave body-portaled menus open. */
  parked?: boolean;
  /**
   * IDE-mode working-folder picker (2026-12-24). Provided only by the terminal
   * side panel; the workbench owns its own working folder and passes none.
   */
  workspacePicker?: React.ReactNode;
  /**
   * Shared model pool used to resolve @收藏模型 tokens (the pinned models of
   * the model picker). Empty = no favorite-model group in the @ menu.
   */
  favoriteModelPool?: FavoriteModelPoolLike[];
  /**
   * Provider catalog display names, so the @收藏模型 entry reads exactly like
   * the model picker row ("国外-免费"), not a token guessed from the model id.
   */
  favoriteModelNames?: FavoriteModelNames;
}

const ChatInput: React.FC<ChatInputProps> = ({
  value,
  onChange,
  onSend,
  onCompact,
  canCompact = false,
  contextUsage,
  onSteer,
  onStop,
  isStreaming = false,
  canSteer = false,
  isSteering = false,
  lockTurnConfiguration = false,
  disabled = false,
  providerName,
  modelName,
  agentName,
  placeholder,
  modelPresets = [],
  selectedModelId,
  onModelSelect,
  files = [],
  quotedSnippets = [],
  onRemoveQuotedSnippet,
  onAddFiles,
  onRemoveFile,
  hosts = [],
  workspaceFiles = [],
  onMentionFile,
  notes = [],
  mentionAgents = [],
  mentionNotes = [],
  onMentionNote,
  selectedUserSkills = [],
  userSkills = [],
  quickMessages = [],
  onAddUserSkill,
  onRemoveUserSkill,
  permissionMode,
  onPermissionModeChange,
  providerSwitcher,
  pickerScope = 'default',
  thinkingLevel,
  onThinkingLevelChange,
  parked = false,
  workspacePicker,
  favoriteModelPool = [],
  favoriteModelNames,
}) => {
  const { t } = useI18n();
  const hasTerminalSelectionAttachment = files.some((file) => file.terminalSelection || file.vaultNoteId);
  const composerDisabled = disabled || isSteering;
  const composerTextRef = useRef(value);
  // 2026-12-23：@ 内容整体带背景色显示（agent / file / host / note）。
  // 只在文本含 "@" 时同步镜像，避免普通输入的额外渲染开销。
  const [mentionMirrorText, setMentionMirrorText] = useState(value.includes('@') ? value : '');
  const mentionMirrorRef = useRef<HTMLDivElement | null>(null);
  const syncMentionMirror = useCallback((text: string) => {
    setMentionMirrorText((prev) => {
      const next = text.includes('@') ? text : '';
      return prev === next ? prev : next;
    });
  }, []);
  const hasTextStoreRef = useRef<ComposerHasTextStore | null>(null);
  if (hasTextStoreRef.current == null) {
    hasTextStoreRef.current = createComposerHasTextStore(value.trim().length > 0);
  }
  const hasTextStore = hasTextStoreRef.current;
  const pushedParentTextRef = useRef(value);
  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  const [composerMaxHeight, setComposerMaxHeight] = useState(CHAT_INPUT_MAX_HEIGHT);
  const composerDesiredHeightRef = useRef<number | null>(null);
  // Consolidate menu state into a single discriminated union to prevent multiple menus open simultaneously
  type ActiveMenu = 'model' | 'thinking' | 'attach' | 'atMention' | 'fileMention' | 'noteMention' | 'slashCommand' | 'perm' | null;
  const [activeMenu, setActiveMenu] = useState<ActiveMenu>(null);
  const [fileQuery, setFileQuery] = useState('');
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null);
  const [inputPanelPos, setInputPanelPos] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const [modelPrefs, setModelPrefs] = useState<ComposerModelPrefs>(() => readComposerModelPrefs(pickerScope));
  const [slashQuery, setSlashQuery] = useState('');
  const [slashRange, setSlashRange] = useState<{ start: number; end: number } | null>(null);
  // Search query for the Mention Note picker
  const [noteQuery, setNoteQuery] = useState('');
  // Active highlight index for @ mention / slash skill keyboard navigation
  const [activeMenuIndex, setActiveMenuIndex] = useState(0);

  // Derived booleans for readability
  const showModelPicker = activeMenu === 'model';
  const showThinkingPicker = activeMenu === 'thinking';
  const showAttachMenu = activeMenu === 'attach';
  const mentionHosts = useMemo<MentionHostLike[]>(
    () => hosts.map((host) => ({ label: host.label, hostname: host.hostname })),
    [hosts],
  );
  const mentionNotesResolved = useMemo<MentionNoteLike[]>(
    () => mentionNotes.length ? mentionNotes : notes.map((note) => ({ title: note.title })),
    [mentionNotes, notes],
  );
  // ⭐ 收藏模型（2026-12-24）：复用模型选择器的置顶列表，与监督控制台同一份
  // 收藏。@模型 token 用紫色高亮，与 @agent / @文件 区分。
  const [favoriteModelPrefs, setFavoriteModelPrefs] = useState(() => readComposerModelPrefs(pickerScope).pinned);
  useEffect(() => subscribeComposerModelPrefs(() => {
    setFavoriteModelPrefs(readComposerModelPrefs(pickerScope).pinned);
  }), [pickerScope]);
  const favoriteModels = useMemo(
    () => resolveFavoriteModels({
      pinned: favoriteModelPrefs,
      modelPool: favoriteModelPool,
      catalogNames: favoriteModelNames?.models,
      providerNames: favoriteModelNames?.providers,
    }),
    [favoriteModelPrefs, favoriteModelPool, favoriteModelNames],
  );
  const mentionModels = useMemo<MentionModelLike[]>(
    () => favoriteModels.map((model) => ({ token: model.token })),
    [favoriteModels],
  );
  const mentionMirrorActive = useMemo(
    () => Boolean(mentionMirrorText) && splitMentionSegments(
      mentionMirrorText, mentionAgents, workspaceFiles,
      { hosts: mentionHosts, notes: mentionNotesResolved, models: mentionModels },
    ).some((segment) => segment.mention),
    [mentionMirrorText, mentionAgents, workspaceFiles, mentionHosts, mentionNotesResolved, mentionModels],
  );
  // 镜像层与 textarea 的排印度量必须逐像素一致（padding 会随 skill chips 等变化），
  // 每次布局后从真实 textarea 同步，避免 @ 高亮块与光标再次错位。
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    const mirror = mentionMirrorRef.current;
    if (!ta || !mirror) return;
    const cs = getComputedStyle(ta);
    mirror.style.fontSize = cs.fontSize;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.padding = cs.padding;
    mirror.style.fontWeight = cs.fontWeight;
  }, [mentionMirrorActive, composerHeight, selectedUserSkills.length]);
  // 2026-12-23：@ 弹出分组折叠菜单，默认全部折叠；只有从「+」菜单指定项打开时才预展开对应组。
  const [atMentionInitialGroup, setAtMentionInitialGroup] = useState<MentionGroupSpec['id'] | null>(null);
  const showAtMention = activeMenu === 'atMention';
  const showFileMention = activeMenu === 'fileMention';
  const showNoteMention = activeMenu === 'noteMention';
  const showSlashCommandPicker = activeMenu === 'slashCommand';
  const showPermPicker = activeMenu === 'perm';

  const closeAllMenus = useCallback(() => {
    setActiveMenu(null);
    setMenuPos(null);
    setInputPanelPos(null);
    setSlashQuery('');
    setSlashRange(null);
    setNoteQuery('');
    setFileQuery('');
  }, []);

  useEffect(() => {
    const refresh = () => setModelPrefs(readComposerModelPrefs(pickerScope));
    refresh();
    return subscribeComposerModelPrefs(refresh);
  }, [pickerScope]);

  useEffect(() => {
    if (parked) closeAllMenus();
  }, [closeAllMenus, parked]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputShellRef = useRef<HTMLDivElement>(null);
  const resizeStartRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    maxHeight: number;
    previousUserSelect: string;
    pendingY: number | null;
    frame: number | null;
  } | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement>(null);
  const permBtnRef = useRef<HTMLButtonElement>(null);
  const attachBtnRef = useRef<HTMLButtonElement>(null);
  const slashPickerListRef = useRef<HTMLDivElement>(null);
  const atMentionListRef = useRef<VariableSizeVirtualListHandle>(null);
  // 2026-12-24：@分组菜单的键盘控制句柄（上下键选组、回车展开、回车选中）。
  const atMentionGroupMenuRef = useRef<MentionGroupedMenuHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const getComposerMaxHeight = useCallback(() => {
    const panel = inputShellRef.current?.closest<HTMLElement>('[data-section="ai-chat-panel"]');
    return resolveChatInputMaxHeight(
      panel?.clientHeight ?? CHAT_INPUT_MAX_HEIGHT + CHAT_INPUT_PANEL_RESERVE,
    );
  }, []);

  const applyPendingComposerResize = useCallback(() => {
    const resizeStart = resizeStartRef.current;
    if (!resizeStart) return;
    resizeStart.frame = null;
    if (resizeStart.pendingY == null) return;
    const nextHeight = resolveChatInputResizeHeight(
      resizeStart.startHeight,
      resizeStart.startY,
      resizeStart.pendingY,
      resizeStart.maxHeight,
    );
    resizeStart.pendingY = null;
    composerDesiredHeightRef.current = nextHeight;
    setComposerHeight(nextHeight);
  }, []);

  const finishComposerResize = useCallback((target?: HTMLDivElement, pointerId?: number) => {
    const resizeStart = resizeStartRef.current;
    if (!resizeStart) return;
    if (resizeStart.frame !== null) {
      cancelAnimationFrame(resizeStart.frame);
      applyPendingComposerResize();
    }
    resizeStartRef.current = null;
    document.body.style.userSelect = resizeStart.previousUserSelect;
    if (target && pointerId != null && target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  }, [applyPendingComposerResize]);

  const handleComposerResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !inputShellRef.current) return;
    event.preventDefault();
    closeAllMenus();
    const maxHeight = getComposerMaxHeight();
    resizeStartRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: inputShellRef.current.getBoundingClientRect().height,
      maxHeight,
      previousUserSelect: document.body.style.userSelect,
      pendingY: null,
      frame: null,
    };
    setComposerMaxHeight(maxHeight);
    document.body.style.userSelect = 'none';
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [closeAllMenus, getComposerMaxHeight]);

  const handleComposerResizeMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const resizeStart = resizeStartRef.current;
    if (!resizeStart || resizeStart.pointerId !== event.pointerId) return;
    resizeStart.pendingY = event.clientY;
    if (resizeStart.frame === null) {
      resizeStart.frame = requestAnimationFrame(applyPendingComposerResize);
    }
  }, [applyPendingComposerResize]);

  const handleComposerResizeEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    finishComposerResize(event.currentTarget, event.pointerId);
  }, [finishComposerResize]);

  const handleComposerResizeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const maxHeight = getComposerMaxHeight();
    const currentHeight = inputShellRef.current?.getBoundingClientRect().height
      ?? composerHeight
      ?? CHAT_INPUT_DEFAULT_HEIGHT;
    const nextHeight = resolveChatInputResizeHeight(
      currentHeight,
      0,
      event.key === 'ArrowUp' ? -16 : 16,
      maxHeight,
    );
    setComposerMaxHeight(maxHeight);
    composerDesiredHeightRef.current = nextHeight;
    setComposerHeight(nextHeight);
  }, [composerHeight, getComposerMaxHeight]);

  useEffect(() => {
    const panel = inputShellRef.current?.closest<HTMLElement>('[data-section="ai-chat-panel"]');
    if (!panel || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const maxHeight = resolveVisibleChatInputMaxHeight(panel.clientHeight);
      if (maxHeight == null) return;
      const nextHeight = resolveVisibleChatInputHeight(
        composerDesiredHeightRef.current,
        maxHeight,
      );
      setComposerMaxHeight((current) => (current === maxHeight ? current : maxHeight));
      setComposerHeight((current) => (current === nextHeight ? current : nextHeight));
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    const resizeStart = resizeStartRef.current;
    if (!resizeStart) return;
    if (resizeStart.frame !== null) cancelAnimationFrame(resizeStart.frame);
    document.body.style.userSelect = resizeStart.previousUserSelect;
  }, []);

  const syncHasComposerText = useCallback((text: string) => {
    hasTextStore.set(text.trim().length > 0);
  }, [hasTextStore]);

  const readComposerText = useCallback(() => (
    textareaRef.current?.value ?? composerTextRef.current
  ), []);

  useEffect(() => {
    if (value === pushedParentTextRef.current) return;
    pushedParentTextRef.current = value;
    composerTextRef.current = value;
    if (textareaRef.current && textareaRef.current.value !== value) {
      textareaRef.current.value = value;
    }
    syncHasComposerText(value);
    syncMentionMirror(value);
  }, [syncHasComposerText, syncMentionMirror, value]);

  const commitComposerText = useCallback((next: string) => {
    composerTextRef.current = next;
    pushedParentTextRef.current = next;
    if (textareaRef.current && textareaRef.current.value !== next) {
      textareaRef.current.value = next;
    }
    syncHasComposerText(next);
    syncMentionMirror(next);
    onChange(next);
  }, [onChange, syncHasComposerText, syncMentionMirror]);

  const parkedRef = useRef(parked);
  useEffect(() => {
    const becameParked = parked && !parkedRef.current;
    parkedRef.current = parked;
    if (!becameParked) return;
    commitComposerText(readComposerText());
  }, [commitComposerText, parked, readComposerText]);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => () => {
    onChangeRef.current(textareaRef.current?.value ?? composerTextRef.current);
  }, []);

  const findSlashTrigger = useCallback((text: string, caretPosition: number) => {
    const beforeCaret = text.slice(0, caretPosition);
    const match = /(^|\s)\/([a-z0-9-]*)$/i.exec(beforeCaret);
    if (!match) return null;
    const start = beforeCaret.length - match[0].length + match[1].length;
    return {
      start,
      end: beforeCaret.length,
      query: String(match[2] || '').toLowerCase(),
    };
  }, []);

  const getInputPanelMenuPos = useCallback(() => {
    const rect = inputShellRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const horizontalMargin = 12;
    const safeRight = window.innerWidth - horizontalMargin;
    const width = Math.min(rect.width, safeRight - rect.left);
    return {
      left: rect.left,
      bottom: window.innerHeight - rect.top + 8,
      width,
    };
  }, []);

  const handleInputChange = useCallback((newValue: string, composing = false) => {
    markAiComposerActivity();
    const previousText = composerTextRef.current;
    composerTextRef.current = newValue;
    syncHasComposerText(newValue);
    syncMentionMirror(newValue);
    if (composing) return;
    commitComposerText(newValue);
    const caretPosition = textareaRef.current?.selectionStart ?? newValue.length;
    // Detect if user just typed @
    if (
      hosts.length > 0 &&
      newValue.length > previousText.length &&
      newValue.endsWith('@')
    ) {
      // Position the popover near the textarea
      const pos = getInputPanelMenuPos();
      if (pos) setInputPanelPos(pos);
      // 2026-12-25：手打 @ 必须回到「全部折叠」。此前从「+」菜单预展开过某个
      // 分组后 atMentionInitialGroup 会残留，再打 @ 仍是展开态。
      setAtMentionInitialGroup(null);
      setActiveMenu('atMention');
      return;
    }

    const slashTrigger = findSlashTrigger(newValue, caretPosition);
    if (slashTrigger) {
      const pos = getInputPanelMenuPos();
      if (pos) {
        setMenuPos(null);
        setInputPanelPos(pos);
      }
      setSlashQuery(slashTrigger.query);
      setSlashRange({ start: slashTrigger.start, end: slashTrigger.end });
      setActiveMenu('slashCommand');
      return;
    }

    if (showAtMention && !newValue.includes('@')) {
      setActiveMenu(null);
    } else if (showSlashCommandPicker) {
      closeAllMenus();
    }
  }, [commitComposerText, hosts.length, showAtMention, findSlashTrigger, showSlashCommandPicker, closeAllMenus, getInputPanelMenuPos, syncHasComposerText]);

  const insertInlineMentionToken = useCallback((name: string) => {
    // 2026-12-23：只在末尾有未完成的 @query 时替换它；从「+」菜单选 mention 时
    // 末尾可能是已完成的 @file/@agent token，不能用 lastIndexOf('@') 误删。
    const currentText = readComposerText();
    const trailingQuery = /(^|\s)@([^\s@]*)$/.exec(currentText);
    const newValue = trailingQuery
      ? currentText.slice(0, currentText.length - trailingQuery[2].length - 1) + `@${name} `
      : `${currentText}${currentText && !currentText.endsWith(' ') ? ' ' : ''}@${name} `;
    commitComposerText(newValue);
    closeAllMenus();
  }, [readComposerText, commitComposerText, closeAllMenus]);

  const handleSelectAtMention = useCallback((host: { label: string; hostname: string }) => {
    insertInlineMentionToken(host.label || host.hostname);
  }, [insertInlineMentionToken]);

  const handleSelectNoteMention = useCallback((note: VaultNote) => {
    onMentionNote?.(note);
    closeAllMenus();
  }, [onMentionNote, closeAllMenus]);

  const openInputPanelMenu = useCallback((
    menu: 'atMention' | 'fileMention' | 'noteMention' | 'slashCommand',
    initialGroup: MentionGroupSpec['id'] | null = null,
  ) => {
    const pos = getInputPanelMenuPos();
    if (!pos) return;
    setMenuPos(null);
    setInputPanelPos(pos);
    setActiveMenuIndex(0);
    setAtMentionInitialGroup(initialGroup);
    if (menu === 'fileMention') setFileQuery('');
    if (menu === 'slashCommand') {
      const currentText = readComposerText();
      const caret = textareaRef.current?.selectionStart ?? currentText.length;
      const trigger = findSlashTrigger(currentText, caret);
      if (trigger) {
        setSlashQuery(trigger.query);
        setSlashRange({ start: trigger.start, end: trigger.end });
      } else {
        setSlashQuery('');
        setSlashRange(null);
      }
    }
    setActiveMenu(menu);
  }, [findSlashTrigger, getInputPanelMenuPos, readComposerText]);

  const userSkillOptions = useMemo<UserSkillSlashOption[]>(
    () => (lockTurnConfiguration ? [] : userSkills).map((skill) => ({
      id: skill.id,
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
    })),
    [lockTurnConfiguration, userSkills],
  );

  useEffect(() => {
    if (lockTurnConfiguration && (showModelPicker || showThinkingPicker || showPermPicker)) closeAllMenus();
  }, [closeAllMenus, lockTurnConfiguration, showModelPicker, showThinkingPicker, showPermPicker]);

  const quickMessageSlugSet = useMemo(
    () => new Set(quickMessages.map((message) => message.slug)),
    [quickMessages],
  );
  const systemCommandSlugSet = useMemo(
    () => new Set<string>(SYSTEM_BUILTIN_SLASH_COMMANDS.map((command) => command.slug)),
    [],
  );

  const filteredQuickMessages = useMemo(
    () => filterQuickMessages(quickMessages, slashQuery)
      .filter((message) => !systemCommandSlugSet.has(message.slug)),
    [quickMessages, slashQuery, systemCommandSlugSet],
  );

  const availableSystemCommands = useMemo(
    () => SYSTEM_BUILTIN_SLASH_COMMANDS.filter((command) => (
      command.slug !== 'compact' || canCompact
    )),
    [canCompact],
  );

  const filteredSystemCommands = useMemo(
    () => filterSystemSlashCommands(availableSystemCommands, slashQuery),
    [availableSystemCommands, slashQuery],
  );

  const filteredUserSkills = useMemo(
    () => filterUserSkillsForSlash(userSkillOptions, slashQuery)
      .filter((skill) => (
        !quickMessageSlugSet.has(skill.slug)
        && !systemCommandSlugSet.has(skill.slug)
      )),
    [userSkillOptions, slashQuery, quickMessageSlugSet, systemCommandSlugSet],
  );

  const slashCommandItems = useMemo(
    () => buildSlashCommandItems(quickMessages, userSkillOptions, slashQuery, true)
      .filter((item) => item.kind !== 'system' || item.command.slug !== 'compact' || canCompact),
    [quickMessages, userSkillOptions, slashQuery, canCompact],
  );

  const isSlashCatalogEmpty = quickMessages.length === 0 && userSkills.length === 0 && filteredSystemCommands.length === 0;
  const slashPickerNoResultsLabel = isSlashCatalogEmpty
    ? t('ai.chat.slashEmptyHint')
    : t('ai.chat.slashNoResults');
  const slashPickerListboxId = menuPos ? 'slash-command-toolbar' : 'slash-command-input';
  const showSlashPickerUI = showSlashCommandPicker && (inputPanelPos != null || menuPos != null);

  const removeSlashQueryFromInput = useCallback(() => {
    const currentText = readComposerText();
    if (!slashRange) return currentText;
    const before = currentText.slice(0, slashRange.start);
    const after = currentText.slice(slashRange.end);
    if (/\s$/.test(before) && /^\s/.test(after)) {
      return `${before}${after.slice(1)}`;
    }
    return `${before}${after}`;
  }, [slashRange, readComposerText]);

  const insertUserSkillToken = useCallback((skill: { slug: string }) => {
    if (lockTurnConfiguration) return;
    onAddUserSkill?.(skill.slug);
    if (slashRange) {
      commitComposerText(removeSlashQueryFromInput());
    }
    closeAllMenus();
  }, [closeAllMenus, lockTurnConfiguration, onAddUserSkill, commitComposerText, removeSlashQueryFromInput, slashRange]);

  const insertQuickMessage = useCallback((message: AIQuickMessage) => {
    const currentText = readComposerText();
    if (slashRange) {
      const before = currentText.slice(0, slashRange.start);
      const after = currentText.slice(slashRange.end);
      const spacerBefore = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
      const spacerAfter = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
      commitComposerText(`${before}${spacerBefore}${message.content}${spacerAfter}${after}`);
    } else {
      const spacer = currentText.length > 0 && !/\s$/.test(currentText) ? ' ' : '';
      commitComposerText(`${currentText}${spacer}${message.content}`);
    }
    closeAllMenus();
  }, [closeAllMenus, commitComposerText, readComposerText, slashRange]);

  const handleSelectSlashCommandItem = useCallback((item: SlashCommandItem) => {
    if (item.kind === 'system') {
      const command = item.command.slug;
      if (command === 'compact') {
        if (!canCompact) {
          closeAllMenus();
          return;
        }
        onCompact?.();
      }
      if (command === 'stop') onStop?.();
      commitComposerText('');
      closeAllMenus();
      return;
    }
    if (item.kind === 'quickMessage') {
      insertQuickMessage(item.message);
      return;
    }
    insertUserSkillToken(item.skill);
  }, [canCompact, closeAllMenus, commitComposerText, insertQuickMessage, insertUserSkillToken, onCompact, onStop]);

  // Reset active highlight when a menu opens or when the *identity* of the
  // visible items changes. Watching only `.length` misses cases where the
  // filter produces a different set with the same count (e.g. user types
  // another character into the slash query) — Enter would then commit an
  // unexpected item. Derive a stable key from the visible ids instead.
  const slashCommandKey = useMemo(
    () => slashCommandItems.map(getSlashCommandItemKey).join('|'),
    [slashCommandItems],
  );
  useEffect(() => {
    if (showSlashCommandPicker) setActiveMenuIndex(0);
  }, [showSlashCommandPicker, slashCommandKey]);

  // Mention Note picker: filtered notes, highlight reset, search-input focus
  const searchMentionNotes = useMemo(
    () => showNoteMention ? createVaultNoteSearchIndex(notes) : null,
    [notes, showNoteMention],
  );
  const noteMentionItems = useMemo(
    () => searchMentionNotes?.(noteQuery) ?? [],
    [searchMentionNotes, noteQuery],
  );
  const noteMentionKey = useMemo(
    () => JSON.stringify(noteMentionItems.map((note) => note.id)),
    [noteMentionItems],
  );
  const noteSearchInputRef = useRef<HTMLInputElement>(null);
  const noteListId = React.useId();
  useEffect(() => {
    if (showNoteMention) setActiveMenuIndex(0);
  }, [showNoteMention, noteMentionKey]);
  useEffect(() => {
    if (!showNoteMention || noteMentionItems.length === 0) return;
    atMentionListRef.current?.scrollToIndex(activeMenuIndex);
  }, [activeMenuIndex, noteMentionKey, noteMentionItems.length, showNoteMention]);
  useEffect(() => {
    if (!showNoteMention) return;
    noteSearchInputRef.current?.focus();
  }, [showNoteMention]);

  // Workspace file picker for @ mention (2026-12-22). Follows the note/host
  // popover pattern: search box + virtual list + Enter to insert @basename.
  const fileMentionItems = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return workspaceFiles
      .filter((file) => !q || file.token.toLowerCase().includes(q))
      .slice(0, 200);
  }, [workspaceFiles, fileQuery]);
  const fileMentionKey = useMemo(
    () => JSON.stringify(fileMentionItems.map((file) => file.path)),
    [fileMentionItems],
  );
  const fileSearchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (showFileMention) setActiveMenuIndex(0);
  }, [showFileMention, fileMentionKey]);
  useEffect(() => {
    if (!showFileMention || fileMentionItems.length === 0) return;
    atMentionListRef.current?.scrollToIndex(activeMenuIndex);
  }, [activeMenuIndex, fileMentionKey, fileMentionItems.length, showFileMention]);
  useEffect(() => {
    if (!showFileMention) return;
    fileSearchInputRef.current?.focus();
  }, [showFileMention]);

  const handleSelectFileMention = useCallback((file: { token: string; path: string }) => {
    // 2026-12-23：@文件统一以内联 @token 出现在对话文本中，不单独显示 chip。
    // 与 agent/host 一致：先同步写 textarea DOM（commitComposerText），避免点击
    // 菜单项触发的 onBlur 用旧 DOM 值覆盖新文本；再通知侧栏登记文件正文。
    insertInlineMentionToken(file.token);
    onMentionFile?.(file);
    closeAllMenus();
  }, [insertInlineMentionToken, onMentionFile, closeAllMenus]);

  const handleFileMentionKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAllMenus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const file = fileMentionItems[Math.min(activeMenuIndex, fileMentionItems.length - 1)];
      if (file) handleSelectFileMention(file);
      return;
    }
    if (fileMentionItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i + 1) % fileMentionItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i - 1 + fileMentionItems.length) % fileMentionItems.length);
    }
  }, [closeAllMenus, fileMentionItems, activeMenuIndex, handleSelectFileMention]);

  const handleNoteMentionKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAllMenus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const note = noteMentionItems[Math.min(activeMenuIndex, noteMentionItems.length - 1)];
      if (note) handleSelectNoteMention(note);
      return;
    }
    if (noteMentionItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i + 1) % noteMentionItems.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i - 1 + noteMentionItems.length) % noteMentionItems.length);
    }
  }, [activeMenuIndex, closeAllMenus, handleSelectNoteMention, noteMentionItems]);

  useEffect(() => {
    if (!showSlashCommandPicker || !menuPos || slashCommandItems.length === 0) return;
    slashPickerListRef.current?.focus();
  }, [showSlashCommandPicker, menuPos, slashCommandKey, slashCommandItems.length]);

  const handleSlashCommandKeyDown = useCallback((e: KeyboardEvent | React.KeyboardEvent) => {
    if ('nativeEvent' in e && e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAllMenus();
      return;
    }
    if (e.key === 'Enter') {
      if ('shiftKey' in e && e.shiftKey) {
        return;
      }
      if (slashCommandItems.length > 0) {
        e.preventDefault();
        const item = slashCommandItems[Math.min(activeMenuIndex, slashCommandItems.length - 1)];
        if (item) handleSelectSlashCommandItem(item);
        return;
      }
      // Mid-slash token with no matches: block accidental send of "/query" text.
      if (slashRange) {
        e.preventDefault();
      }
      return;
    }
    if (slashCommandItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i + 1) % slashCommandItems.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveMenuIndex((i) => (i - 1 + slashCommandItems.length) % slashCommandItems.length);
      return;
    }
  }, [activeMenuIndex, closeAllMenus, handleSelectSlashCommandItem, slashCommandItems, slashRange]);

  useEffect(() => {
    if (!showSlashCommandPicker || !menuPos) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isAppLockOverlayActive()) return;
      handleSlashCommandKeyDown(event);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleSlashCommandKeyDown, menuPos, showSlashCommandPicker]);

  const handleTextareaKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // 2026-12-24：@分组菜单全键盘可用 —— 上下键在组之间/组内移动，
    // 回车（或空格）展开当前组，再回车/空格选中条目。
    // 必须先于发送处理：否则回车会把消息发出去而不是展开菜单。
    if (showAtMention) {
      const handled = atMentionGroupMenuRef.current?.handleKey(e.key, e.shiftKey);
      if (handled) {
        e.preventDefault();
        return;
      }
    }
    // / command popover keyboard navigation (input-anchored picker)
    if (showSlashCommandPicker && !menuPos) {
      handleSlashCommandKeyDown(e);
      return;
    }
    // 2026-12-23：@短语作为整体，左右方向键直接跳到 @主体前后，不在中间逐字移动。
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ta = textareaRef.current;
      if (ta && ta.selectionStart === ta.selectionEnd) {
        const next = moveCaretAcrossMention({
          text: ta.value,
          caret: ta.selectionStart,
          direction: e.key === 'ArrowLeft' ? 'left' : 'right',
          agents: mentionAgents,
          files: workspaceFiles,
          extras: { hosts: mentionHosts, notes: mentionNotesResolved, models: mentionModels },
        });
        if (next != null) {
          e.preventDefault();
          ta.setSelectionRange(next, next);
        }
      }
    }
    // 2026-12-24 用户反馈：@的内容应该作为整体方便删除和修改。
    // Backspace / Delete 一次吃掉整个 @token（含尾随空格），而不是逐字删。
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const ta = textareaRef.current;
      if (ta && ta.selectionStart === ta.selectionEnd) {
        const caret = ta.selectionStart;
        const hit = findMentionAtCaret({
          text: ta.value,
          caret,
          agents: mentionAgents,
          files: workspaceFiles,
          extras: { hosts: mentionHosts, notes: mentionNotesResolved, models: mentionModels },
        });
        // Backspace: caret right after the token or its trailing space → eat
        // the whole block. Delete: caret right before the `@` → eat the block.
        const matches = e.key === 'Backspace'
          ? (caret === hit?.end || caret === hit?.tokenEnd)
          : caret === hit?.start;
        if (hit && matches) {
          e.preventDefault();
          const next = ta.value.slice(0, hit.start) + ta.value.slice(hit.end);
          commitComposerText(next);
          ta.setSelectionRange(hit.start, hit.start);
        }
      }
    }
  }, [showAtMention, hosts, showSlashCommandPicker, menuPos, activeMenuIndex, handleSelectAtMention, handleSlashCommandKeyDown, closeAllMenus, mentionAgents, workspaceFiles, mentionHosts, mentionNotesResolved, mentionModels, commitComposerText, syncMentionMirror, syncHasComposerText]);

  // 2026-12-24：双击 @token 选中整块，方便直接改写（替代逐字删除）。
  // 浏览器双击会把选区落在被双击的单词内；用 selectionStart/End 任一落点
  // 命中整块即可，避免 @file.token 这种带点的文件名只选中半截。
  const handleTextareaDoubleClick = useCallback((e: React.MouseEvent<HTMLTextAreaElement>) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const extras = { hosts: mentionHosts, notes: mentionNotesResolved, models: mentionModels };
    for (const caret of [ta.selectionStart ?? 0, ta.selectionEnd ?? 0]) {
      const hit = findMentionAtOffset({
        text: ta.value,
        offset: caret,
        agents: mentionAgents,
        files: workspaceFiles,
        extras,
      });
      if (hit) {
        ta.setSelectionRange(hit.start, hit.tokenEnd);
        e.preventDefault();
        return;
      }
    }
  }, [mentionAgents, workspaceFiles, mentionHosts, mentionNotesResolved, mentionModels]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    if (composerDisabled) return;
    const pastedFiles = Array.from(e.clipboardData.items)
      .map((item: DataTransferItem) => item.getAsFile())
      .filter((f): f is File => !!f);
    if (pastedFiles.length > 0) {
      e.preventDefault();
      onAddFiles?.(pastedFiles);
    }
  }, [composerDisabled, onAddFiles]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (composerDisabled) return;
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length > 0) {
      onAddFiles?.(droppedFiles);
    }
  }, [composerDisabled, onAddFiles]);

  const defaultPlaceholder = agentName
    ? t('ai.chat.placeholder').replace('{agent}', agentName)
    : t('ai.chat.placeholderDefault');

  const handleSubmit = useCallback(
    (_text: string, _event: FormEvent<HTMLFormElement>) => {
      const submittedText = readComposerText();
      commitComposerText(submittedText);
      const systemCommand = getSystemSlashCommand(submittedText);
      if (systemCommand) {
        if (systemCommand === 'compact') {
          if (!canCompact) return;
          onCompact?.();
          commitComposerText('');
          return;
        }
        if (systemCommand === 'stop') {
          onStop?.();
          commitComposerText('');
          return;
        }
        return;
      }
      if (isStreaming && canSteer) {
        onSteer?.();
        return;
      }
      // Do not empty the box here. handleSend awaits provider sync and may
      // abort; the parent clears value only after the user message is accepted.
      onSend();
    },
    [canCompact, canSteer, commitComposerText, isStreaming, onCompact, onSend, onSteer, onStop, readComposerText],
  );

  const status: PromptInputStatus = isStreaming ? 'streaming' : 'idle';

  // Permission mode chip removed — agents run in auto mode

  // selectedModelId may be "<modelId>/<thinkingLevel>" for codex ChatGPT models
  // (e.g. "gpt-5.4/high"). Note: custom config.toml / OpenRouter model ids
  // themselves can contain '/' (e.g. "qwen/qwen3.6-plus"), so don't just
  // split on the first '/'. Match against the full id first; only treat the
  // trailing segment as a thinking level when we find a preset whose
  // declared thinkingLevels make the combined form equal to selectedModelId.
  const { preset: selectedPreset, thinking: selectedPresetThinking } = resolveThinkingSelection(
    selectedModelId,
    modelPresets,
  );
  const selectedBaseModelId = selectedPreset?.id;
  // Provider switcher mode (Catty Agent): single-column popover, chip carries
  // the provider's icon + name + model name. Falls back to the existing
  // single-list model dropdown for external SDK agents.
  const hasProviderSwitcher = !!providerSwitcher && providerSwitcher.providers.length > 0;
  // Resolve to the actually-bound provider only — no `?? providers[0]`
  // fallback, since a provider that isn't really bound will still hit the
  // `!sendActiveProvider` guard at send time. Faking a selection in the
  // chip would lie about a state the rest of the system treats as empty.
  const selectedSwitcherProvider = hasProviderSwitcher
    ? providerSwitcher!.providers.find((p) => p.id === providerSwitcher!.selectedProviderId)
    : undefined;
  const providerSwitcherChipLabel = hasProviderSwitcher
    ? (selectedSwitcherProvider
        ? (providerSwitcher!.selectedModelId
            ? `${selectedSwitcherProvider.name} · ${providerSwitcher!.selectedModelId}`
            : selectedSwitcherProvider.name)
        : t('ai.chat.selectProvider'))
    : '';
  const modelLabel = hasProviderSwitcher
    ? providerSwitcherChipLabel
    : (selectedPreset?.name || modelName || providerName || t('ai.chat.noModel'));
  const modelChipMaxWidth = hasProviderSwitcher ? 'max-w-[168px]' : 'max-w-[96px]';
  const hasModelPicker = hasProviderSwitcher || (modelPresets.length > 0 && !!onModelSelect);
  const thinkingLevels = useMemo(
    () => (
      hasProviderSwitcher && onThinkingLevelChange
        ? cattyReasoningLevelsForSelection(
          selectedSwitcherProvider,
          providerSwitcher?.selectedModelId,
        )
        : (selectedPreset?.thinkingLevels ?? [])
    ),
    [
      hasProviderSwitcher,
      onThinkingLevelChange,
      selectedSwitcherProvider,
      providerSwitcher?.selectedModelId,
      selectedPreset?.thinkingLevels,
    ],
  );
  const selectedThinking = hasProviderSwitcher
    ? thinkingLevel
    : selectedPresetThinking;
  const visibleThinking = hasProviderSwitcher
    ? (selectedThinking
      ? resolveVisibleCattyThinkingLevel(thinkingLevels, selectedThinking)
      : undefined)
    : selectedThinking;

  useEffect(() => {
    if (!hasProviderSwitcher || !onThinkingLevelChange) return;
    if (!thinkingLevels.length) return;
    if (!thinkingLevel) return;
    if (thinkingLevels.includes(thinkingLevel)) return;
    const next = resolveVisibleCattyThinkingLevel(thinkingLevels, thinkingLevel);
    if (next && next !== thinkingLevel) onThinkingLevelChange(next);
  }, [
    hasProviderSwitcher,
    onThinkingLevelChange,
    providerSwitcher?.selectedProviderId,
    providerSwitcher?.selectedModelId,
    thinkingLevel,
    thinkingLevels,
  ]);
  const showThinkingChip = thinkingLevels.length > 0 && (!hasProviderSwitcher || !!onThinkingLevelChange);
  const popoverMaxWidth = hasProviderSwitcher
    ? COMPOSER_PROVIDER_PICKER_WIDTH
    : COMPOSER_MODEL_PICKER_WIDTH;
  const contextUsagePercent = contextUsage
    ? Math.min(100, Math.max(0, (contextUsage.inputTokens / contextUsage.contextWindow) * 100))
    : 0;
  const contextUsageRingColor = contextUsagePercent >= 80
    ? 'stroke-red-400'
    : contextUsagePercent >= 50
      ? 'stroke-amber-400'
      : 'stroke-emerald-400';
  const contextUsageRingOffset = CONTEXT_USAGE_RING_CIRCUMFERENCE
    * (1 - contextUsagePercent / 100);
  const contextUsageLabel = contextUsage
    ? `${contextUsage.estimated ? '~' : ''}${t('ai.chat.contextUsage')}`
      .replace('{used}', formatContextTokens(contextUsage.inputTokens))
      .replace('{max}', formatContextTokens(contextUsage.contextWindow))
    : '';
  const chipClassName =
    'inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] text-foreground/72';
  const selectedSkillChipClassName =
    'inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/18 bg-primary/8 pl-2.5 pr-1.5 text-[11px] font-medium text-foreground/86 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]';
  const iconButtonClassName =
    'h-6 w-6 shrink-0 rounded-full bg-transparent text-foreground/62 hover:bg-muted/24 hover:text-foreground';

  return (
    <div className="shrink-0 px-4 pb-4">
      <div
        ref={inputShellRef}
        className="relative"
        style={composerHeight == null ? undefined : { height: composerHeight }}
      >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('ai.chat.resizeInput')}
        aria-valuemin={CHAT_INPUT_MIN_HEIGHT}
        aria-valuemax={composerMaxHeight}
        aria-valuenow={Math.round(resolveChatInputAriaHeight(
          composerHeight,
          composerMaxHeight,
        ))}
        tabIndex={0}
        title={t('ai.chat.resizeInput')}
        onPointerDown={handleComposerResizeStart}
        onPointerMove={handleComposerResizeMove}
        onPointerUp={handleComposerResizeEnd}
        onPointerCancel={handleComposerResizeEnd}
        onLostPointerCapture={handleComposerResizeEnd}
        onKeyDown={handleComposerResizeKeyDown}
        onDoubleClick={() => {
          composerDesiredHeightRef.current = null;
          setComposerHeight(null);
        }}
        className="group/resize absolute inset-x-2 -top-1 z-20 flex h-2 cursor-ns-resize touch-none items-start justify-center outline-none"
      >
        <span className="mt-[3px] h-0.5 w-10 rounded-full bg-border opacity-0 transition-opacity group-hover/resize:opacity-80 group-focus-visible/resize:opacity-80" />
      </div>
      <PromptInput
        onSubmit={handleSubmit}
        allowEmptySubmit={hasTerminalSelectionAttachment || quotedSnippets.length > 0}
        className={composerHeight == null ? undefined : 'h-full'}
        inputGroupClassName={composerHeight == null ? undefined : 'h-full'}
      >
        {/* 引用片段卡片（2026-12-28 用户指定：引用以独立 chip 显示在输入框上方，不直接写成 > 文本） */}
        {quotedSnippets.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2 pb-0.5" data-ai-quoted-snippets="true">
            {quotedSnippets.map((snippet) => (
              <div
                key={snippet.id}
                className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-border/50 bg-muted/55 pl-2.5 pr-1 text-xs text-foreground/85 shadow-xs"
                data-ai-quoted-chip="true"
                title={snippet.text}
              >
                <MessageSquare size={12} className="shrink-0 text-muted-foreground/70" />
                <span className="min-w-0 truncate max-w-[240px]">
                  {snippet.text.length > 28 ? `${snippet.text.slice(0, 28)}…` : snippet.text}
                </span>
                {onRemoveQuotedSnippet && (
                  <button
                    type="button"
                    className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 hover:bg-muted-foreground/15 hover:text-foreground"
                    onClick={() => onRemoveQuotedSnippet(snippet.id)}
                    aria-label={t('common.close') || 'Remove quote'}
                    data-ai-quoted-chip-remove="true"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {/* File attachment chips */}
        {files.length > 0 && (
          <div className="flex gap-1.5 px-3 pt-2 pb-0.5 flex-wrap">
            {files.map((file) => (
              <div
                key={file.id}
                className={[
                  "inline-flex items-center gap-1 pl-1.5 pr-1 rounded-md bg-muted/30 border border-border/30 text-[11px] text-foreground/70 group",
                  file.terminalSelection ? "h-6 max-w-[260px]" : "h-6",
                ].join(" ")}
              >
                {file.terminalSelection ? (
                  <SquareTerminal size={12} className="text-muted-foreground/70 shrink-0" />
                ) : file.vaultNoteId ? (
                  <BookOpen size={11} className="text-muted-foreground/60 shrink-0" />
                ) : file.mediaType.startsWith('image/') ? (
                  <ImageIcon size={11} className="text-muted-foreground/60 shrink-0" />
                ) : (
                  <FileText size={11} className="text-muted-foreground/60 shrink-0" />
                )}
                {file.terminalSelection ? (
                  <span className="min-w-0">
                    <span className="block truncate max-w-[210px] text-foreground/82">
                      {t('ai.chat.terminalSelectionAttachment')}
                      {file.lineCount ? ` · ${t('ai.chat.terminalSelectionLines').replace('{count}', String(file.lineCount))}` : ''}
                    </span>
                  </span>
                ) : file.vaultNoteId ? (
                  <span className="min-w-0">
                    <span className="block truncate max-w-[210px] text-foreground/82">
                      {file.vaultNoteTitle || file.filename}
                    </span>
                  </span>
                ) : (
                  <span className="truncate max-w-[80px]">{file.filename}</span>
                )}
                <button
                  type="button"
                  onClick={() => onRemoveFile?.(file.id)}
                  disabled={composerDisabled}
                  className="h-3.5 w-3.5 rounded-sm flex items-center justify-center opacity-50 hover:opacity-100 hover:bg-muted/50 transition-opacity cursor-pointer shrink-0"
                >
                  <X size={8} />
                </button>
              </div>
            ))}
          </div>
        )}
        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              onAddFiles?.(Array.from(e.target.files));
              e.target.value = '';
            }
          }}
        />

        {/* Resizable textarea */}
        <div
          data-section="ai-chat-input-body"
          className={[
            'relative',
            composerHeight != null ? 'flex min-h-0 flex-1 flex-col' : undefined,
          ].filter(Boolean).join(' ')}
          onPaste={handlePaste}
          onDrop={handleDrop}
          onDragOver={(e) => e.preventDefault()}
        >
          {selectedUserSkills.length > 0 && (
            <div className="px-3 pt-3 pb-1.5">
              <div className="flex flex-wrap gap-2">
                {selectedUserSkills.map((skill) => (
                  <Tooltip key={skill.id}>
                    <TooltipTrigger asChild>
                      <div
                        className={selectedSkillChipClassName}
                      >
                        <Package size={11} className="text-primary/72 shrink-0" />
                        <span className="truncate max-w-[180px]">
                          {skill.name && skill.name !== skill.slug ? skill.name : `/${skill.slug}`}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveUserSkill?.(skill.slug)}
                          disabled={lockTurnConfiguration}
                          className="inline-flex h-4.5 w-4.5 items-center justify-center rounded-full text-foreground/42 hover:bg-primary/10 hover:text-foreground/72 transition-colors cursor-pointer"
                          aria-label={`Remove skill ${skill.name || skill.slug}`}
                        >
                          <X size={9} />
                        </button>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent>{skill.description || skill.name || skill.slug}</TooltipContent>
                  </Tooltip>
                ))}
              </div>
            </div>
          )}
          <MentionHighlightOverlay
            ref={mentionMirrorRef}
            text={mentionMirrorText}
            agents={mentionAgents}
            fileMentions={workspaceFiles}
            mentionHosts={mentionHosts}
            mentionNotes={mentionNotesResolved}
            mentionModels={mentionModels}
            className={mentionMirrorActive ? '' : 'invisible'}
            // MENTION_COMPOSER_METRICS 的内联 fontSize/padding 会覆盖 Tailwind class，
            // 必须与 InputGroupTextarea 的实际 13px / padding 14px 16px 8px 完全一致，
            // 否则 @ 高亮块与文字/光标错位（2026-12-23 用户截图反馈）。
            style={{ fontSize: '13px', lineHeight: '20px', padding: '14px 16px 8px' }}
          />
          <PromptInputTextarea
            ref={textareaRef}
            onScroll={(event) => {
              if (mentionMirrorRef.current) mentionMirrorRef.current.scrollTop = event.currentTarget.scrollTop;
            }}
            data-ai-chat-composer="true"
            defaultValue={value}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => handleInputChange(e.target.value, e.nativeEvent.isComposing)}
            onFocus={() => markAiComposerActivity()}
            onCompositionStart={() => setAiComposerComposing(true)}
            onCompositionUpdate={() => markAiComposerActivity()}
            onCompositionEnd={(e) => {
              setAiComposerComposing(false);
              handleInputChange(e.currentTarget.value);
            }}
            onBlur={() => commitComposerText(readComposerText())}
            onKeyDown={handleTextareaKeyDown}
            onDoubleClick={handleTextareaDoubleClick}
            placeholder={placeholder || (isStreaming && canSteer ? t('ai.codex.steer.placeholder') : defaultPlaceholder)}
            disabled={composerDisabled}
            className={[
              'field-sizing-fixed',
              mentionMirrorActive ? 'text-transparent' : undefined,
              selectedUserSkills.length > 0 ? 'pt-1.5' : undefined,
              composerHeight != null ? 'min-h-0 max-h-none flex-1' : undefined,
            ].filter(Boolean).join(' ')}
            // text-transparent 只隐藏文字让镜像层上色；caret 必须显式上色，否则
            // 光标继承透明色而看不见（2026-12-23 用户截图反馈）。
            style={{ caretColor: 'hsl(var(--foreground))' }}
            maxLength={100000}
          />
        </div>

        {/* @ grouped collapsible mention menu (default all collapsed) */}
        {showAtMention && inputPanelPos && createPortal(
          <>
            <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
            <MentionGroupedMenu
              ref={atMentionGroupMenuRef}
              key={atMentionInitialGroup ?? 'collapsed'}
              defaultExpanded={atMentionInitialGroup}
              style={{ left: inputPanelPos.left, bottom: inputPanelPos.bottom }}
              onClose={closeAllMenus}
              groups={[
                {
                  id: 'model',
                  label: t('ai.chat.mentionGroupModels'),
                  icon: '⭐',
                  items: favoriteModels.map((model) => ({
                    id: model.modelId,
                    label: model.label,
                    // 2026-12-25: 菜单只显示模型名称（无 @ 前缀、无副标题、
                    // 无 "· routing group" 后缀），选中时仍插入 @token。
                    onPick: () => insertInlineMentionToken(model.token),
                  })),
                },
                {
                  id: 'agent',
                  label: t('ai.chat.mentionGroupAgents'),
                  icon: '🤖',
                  items: mentionAgents.map((agent) => {
                    const label = getAgentMentionLabel(agent);
                    return {
                      id: agent.id,
                      label,
                      onPick: () => insertInlineMentionToken(label),
                    };
                  }),
                },
                {
                  id: 'host',
                  label: t('ai.chat.mentionGroupHosts'),
                  icon: '🖥️',
                  items: hosts.map((host) => ({
                    id: host.id,
                    label: host.label || host.hostname,
                    sublabel: host.hostname !== host.label ? host.hostname : undefined,
                    connected: Boolean(host.connected),
                    onPick: () => insertInlineMentionToken(host.label || host.hostname),
                  })),
                },
                {
                  id: 'file',
                  label: t('ai.chat.mentionGroupFiles'),
                  icon: '📄',
                  items: workspaceFiles.map((file) => ({
                    id: file.path,
                    label: file.token,
                    onPick: () => handleSelectFileMention(file),
                  })),
                },
              ]}
            />
          </>,
          document.body,
        )}

        {/* Mention Workspace File popover */}
        {showFileMention && inputPanelPos && createPortal(
          <>
            <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
            <div
              className="fixed z-[1000] overflow-hidden rounded-lg border border-border/50 bg-popover shadow-lg"
              style={{ left: inputPanelPos.left, bottom: inputPanelPos.bottom, width: 'auto', minWidth: Math.min(280, inputPanelPos.width), maxWidth: inputPanelPos.width }}
            >
              <div className="p-1.5 border-b border-border/40">
                <input
                  ref={fileSearchInputRef}
                  role="combobox"
                  aria-label={t('ai.chat.menuMentionWorkspaceFile')}
                  aria-expanded={true}
                  type="text"
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  onKeyDown={handleFileMentionKeyDown}
                  placeholder={t('ai.chat.mentionWorkspaceFileSearch')}
                  className="w-full h-6 rounded-md bg-muted/40 px-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/50"
                />
              </div>
              <div role="listbox" aria-label={t('ai.chat.menuMentionWorkspaceFile')}>
                {fileMentionItems.length === 0 ? (
                  <div className="px-3 py-2 text-[11px] text-muted-foreground/60">{t('ai.chat.mentionWorkspaceFileEmpty')}</div>
                ) : (
                  <div className="max-h-[280px] overflow-y-auto p-1">
                    {fileMentionItems.map((file, idx) => (
                      <button
                        key={file.path}
                        type="button"
                        role="option"
                        aria-selected={idx === activeMenuIndex}
                        onMouseEnter={() => setActiveMenuIndex(idx)}
                        onClick={() => handleSelectFileMention(file)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] ${idx === activeMenuIndex ? 'bg-muted/40' : 'hover:bg-muted/30'}`}
                      >
                        <FileText size={12} className="shrink-0 text-muted-foreground/60" />
                        <span className="min-w-0 flex-1 truncate text-foreground/90">{file.token}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>,
          document.body,
        )}

        {/* Mention Note popover */}
        {showNoteMention && inputPanelPos && createPortal(
          <>
            <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
            <div
              className="fixed z-[1000] overflow-hidden rounded-lg border border-border/50 bg-popover shadow-lg"
              style={{ left: inputPanelPos.left, bottom: inputPanelPos.bottom, width: 'auto', minWidth: Math.min(240, inputPanelPos.width), maxWidth: inputPanelPos.width }}
            >
              <div className="p-1.5 border-b border-border/40">
                <input
                  ref={noteSearchInputRef}
                  role="combobox"
                  aria-label={t('ai.chat.menuMentionNote')}
                  aria-expanded={true}
                  aria-controls={noteListId}
                  aria-autocomplete="list"
                  aria-activedescendant={noteMentionItems[activeMenuIndex] ? `${noteListId}-${activeMenuIndex}` : undefined}
                  type="text"
                  value={noteQuery}
                  onChange={(e) => setNoteQuery(e.target.value)}
                  onKeyDown={handleNoteMentionKeyDown}
                  placeholder={t('ai.chat.mentionNoteSearch')}
                  className="w-full h-6 rounded-md bg-muted/40 px-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/50"
                />
              </div>
              <div id={noteListId} role="listbox" aria-label={t('ai.chat.menuMentionNote')}>
              {noteMentionItems.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground/60">{t('ai.chat.mentionNoteEmpty')}</div>
              ) : (
                <div className="max-h-[280px]" style={{ height: Math.min(280, 8 + noteMentionItems.reduce((total, note) => total + (note.group ? 52 : 36), 0)) }}>
                  <VariableSizeVirtualList
                    ref={atMentionListRef}
                    items={noteMentionItems}
                    getItemHeight={(note) => note.group ? 52 : 36}
                    getItemKey={(note) => note.id}
                    className="h-full"
                    contentClassName="p-1"
                    renderItem={(note, idx) => {
                      const isActive = idx === activeMenuIndex;
                      return (
                        <button
                          id={`${noteListId}-${idx}`}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setActiveMenuIndex(idx)}
                          onClick={() => handleSelectNoteMention(note)}
                          className={`h-full w-full rounded-md px-2 py-1 text-left transition-colors cursor-pointer ${isActive ? 'bg-muted/40' : 'hover:bg-muted/30'}`}
                        >
                          <div className="flex items-center gap-2 text-[12px] text-foreground/90">
                            <BookOpen size={11} className="text-muted-foreground/50 shrink-0" />
                            <span className="truncate">{note.title || t('ai.chat.untitledNote')}</span>
                          </div>
                          {note.group ? (
                            <div className="pl-5 text-[10px] text-muted-foreground/60 truncate">
                              {note.group}
                            </div>
                          ) : null}
                        </button>
                      );
                    }}
                  />
                </div>
              )}
              </div>
            </div>
          </>,
          document.body,
        )}

        {/* / command popover */}
        {showSlashPickerUI && createPortal(
          <>
            <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
            <SlashCommandPicker
              listRef={slashPickerListRef}
              listboxId={slashPickerListboxId}
              ariaLabel={t('ai.chat.slashCommands')}
              systemCommands={filteredSystemCommands}
              quickMessages={filteredQuickMessages}
              userSkills={filteredUserSkills}
              slashCommandItems={slashCommandItems}
              activeMenuIndex={activeMenuIndex}
              onActiveIndexChange={setActiveMenuIndex}
              onSelectQuickMessage={insertQuickMessage}
              onSelectSystemCommand={(command) => handleSelectSlashCommandItem({ kind: 'system', command })}
              onSelectSkill={insertUserSkillToken}
              systemCommandsSectionLabel={t('ai.chat.slashSystemCommands')}
              systemCommandDescription={(command) => t(command.descriptionKey)}
              quickMessagesSectionLabel={t('ai.chat.slashQuickMessages')}
              userSkillsSectionLabel={t('ai.chat.slashUserSkills')}
              noResultsLabel={slashPickerNoResultsLabel}
              className="fixed z-[1000] overflow-hidden rounded-lg border border-border/50 bg-popover shadow-lg outline-none"
              style={
                menuPos
                  ? {
                      left: menuPos.left,
                      bottom: menuPos.bottom,
                      minWidth: 220,
                      maxWidth: 360,
                    }
                  : {
                      left: inputPanelPos!.left,
                      bottom: inputPanelPos!.bottom,
                      width: 'auto',
                      minWidth: Math.min(200, inputPanelPos!.width),
                      maxWidth: inputPanelPos!.width,
                    }
              }
            />
          </>,
          document.body,
        )}

        {/* Footer toolbar */}
        <PromptInputFooter
          data-section="ai-chat-input-footer"
          className="shrink-0 gap-1.5 border-t-0 bg-transparent px-3 pb-2 pt-0"
        >
          <PromptInputTools className="gap-1 min-w-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  ref={attachBtnRef}
                  type="button"
                  disabled={composerDisabled}
                  onClick={() => {
                    if (!showAttachMenu) {
                      const rect = attachBtnRef.current?.getBoundingClientRect();
                      if (rect) setMenuPos({ left: rect.left, bottom: window.innerHeight - rect.top + 6 });
                      setActiveMenu('attach');
                    } else {
                      closeAllMenus();
                    }
                  }}
                  className={iconButtonClassName}
                  aria-label={t('ai.chat.attach')}
                  aria-expanded={showAttachMenu}
                >
                  <Plus size={13} />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('ai.chat.attach')}</TooltipContent>
            </Tooltip>
            {showAttachMenu && menuPos && createPortal(
              <>
                <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
                <div className="fixed inset-0 z-[999] cursor-default" onClick={closeAllMenus} />
                <div
                  role="menu"
                  className="fixed z-[1000] min-w-[170px] rounded-lg border border-border/50 bg-popover shadow-lg py-1"
                  style={{ left: menuPos.left, bottom: menuPos.bottom }}
                >
                  <div className="px-3 py-1 text-[10px] text-muted-foreground/40 tracking-wide">{t('ai.chat.menuContext')}</div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { fileInputRef.current?.setAttribute('accept', '*/*'); fileInputRef.current?.click(); closeAllMenus(); }}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <FileText size={13} className="text-muted-foreground/60" />
                    <span className="text-foreground/85">{t('ai.chat.menuFiles')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { fileInputRef.current?.setAttribute('accept', 'image/*'); fileInputRef.current?.click(); closeAllMenus(); }}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <ImageIcon size={13} className="text-muted-foreground/60" />
                    <span className="text-foreground/85">{t('ai.chat.menuImage')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={t('ai.chat.menuMentionNote')}
                    disabled={!onMentionNote}
                    title={!onMentionNote ? t('ai.chat.mentionNoteUnavailable') : undefined}
                    onClick={() => openInputPanelMenu('noteMention')}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <BookOpen size={13} className="text-muted-foreground/60" />
                    <span className="flex-1 text-foreground/85">{t('ai.chat.menuMentionNote')}</span>
                    {notes.length > 0 && <ChevronRight size={10} className="text-muted-foreground/50" />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={t('ai.chat.menuMentionWorkspaceFile')}
                    disabled={!onMentionFile || workspaceFiles.length === 0}
                    title={!onMentionFile || workspaceFiles.length === 0 ? t('ai.chat.mentionWorkspaceFileUnavailable') : undefined}
                    onClick={() => openInputPanelMenu('fileMention')}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <FileText size={13} className="text-muted-foreground/60" />
                    <span className="flex-1 text-foreground/85">{t('ai.chat.menuMentionWorkspaceFile')}</span>
                    {workspaceFiles.length > 0 && <ChevronRight size={10} className="text-muted-foreground/50" />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Mention host"
                    onClick={() => openInputPanelMenu('atMention', 'host')}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <AtSign size={13} className="text-muted-foreground/60" />
                    <span className="flex-1 text-foreground/85">{t('ai.chat.menuMentionHost')}</span>
                    {hosts.length > 0 && <ChevronRight size={10} className="text-muted-foreground/50" />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={t('ai.chat.slashCommands')}
                    onClick={() => openInputPanelMenu('slashCommand')}
                    className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <MessageSquare size={13} className="text-muted-foreground/60" />
                    <span className="flex-1 text-foreground/85">{t('ai.chat.menuSlashCommands')}</span>
                    <ChevronRight size={10} className="text-muted-foreground/50" />
                  </button>
                </div>
              </>,
              document.body,
            )}
            {workspacePicker}
            <button
              ref={modelBtnRef}
              type="button"
              onClick={() => {
                if (!hasModelPicker || lockTurnConfiguration) return;
                if (!showModelPicker) {
                  const rect = modelBtnRef.current?.getBoundingClientRect();
                  if (rect) {
                    // Clamp so the popover stays inside the viewport when
                    // the chip is near the right edge of a narrow AI side
                    // panel.
                    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverMaxWidth - 8));
                    setMenuPos({ left, bottom: window.innerHeight - rect.top + 6 });
                  }
                  setActiveMenu('model');
                } else {
                  closeAllMenus();
                }
              }}
              disabled={lockTurnConfiguration}
              className={`${chipClassName} min-w-0 ${hasModelPicker && !lockTurnConfiguration ? 'cursor-pointer hover:bg-muted/24 transition-colors' : 'opacity-60'}`}
              aria-label={hasProviderSwitcher ? t('ai.chat.selectProviderAndModel') : t('ai.chat.selectModel')}
              aria-expanded={showModelPicker}
            >
              {hasProviderSwitcher && selectedSwitcherProvider ? (
                <ProviderIconBadge provider={selectedSwitcherProvider} size="xs" />
              ) : (
                <Cpu size={11} className="text-muted-foreground/64" />
              )}
              <span className={`truncate min-w-0 ${modelChipMaxWidth}`}>{modelLabel}</span>
              {hasModelPicker && <ChevronDown size={9} className="text-muted-foreground/50" />}
            </button>
            {contextUsage && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div
                    role="progressbar"
                    aria-label={contextUsageLabel}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(contextUsagePercent)}
                    className="relative flex h-4 w-4 shrink-0 items-center justify-center"
                  >
                    <svg
                      aria-hidden="true"
                      className="h-4 w-4"
                      viewBox="0 0 28 28"
                    >
                      <circle
                        className="stroke-muted/40"
                        cx="14"
                        cy="14"
                        fill="none"
                        r={CONTEXT_USAGE_RING_RADIUS}
                        strokeWidth="3.5"
                      />
                      <circle
                        className={`${contextUsageRingColor} transition-[stroke-dashoffset] duration-300`}
                        cx="14"
                        cy="14"
                        fill="none"
                        r={CONTEXT_USAGE_RING_RADIUS}
                        strokeDasharray={CONTEXT_USAGE_RING_CIRCUMFERENCE}
                        strokeDashoffset={contextUsageRingOffset}
                        strokeLinecap="round"
                        strokeWidth="3.5"
                        transform="rotate(-90 14 14)"
                      />
                    </svg>
                  </div>
                </TooltipTrigger>
                <TooltipContent>{contextUsageLabel}</TooltipContent>
              </Tooltip>
            )}
            {showModelPicker && hasModelPicker && menuPos && createPortal(
              <>
                <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
                <div
                  role="listbox"
                  aria-label={hasProviderSwitcher ? t('ai.chat.selectProviderAndModel') : t('ai.chat.selectModel')}
                  className="fixed z-[1000] overflow-hidden rounded-lg border border-border/50 bg-popover shadow-lg"
                  style={{ left: menuPos.left, bottom: menuPos.bottom, maxWidth: popoverMaxWidth }}
                >
                  <ComposerModelPicker
                    providers={hasProviderSwitcher ? providerSwitcher!.providers : undefined}
                    selectedProviderId={providerSwitcher?.selectedProviderId}
                    selectedModelId={hasProviderSwitcher ? providerSwitcher?.selectedModelId : selectedBaseModelId}
                    modelPresets={hasProviderSwitcher ? undefined : modelPresets}
                    prefs={modelPrefs}
                    onSelectProviderModel={(providerId, modelId, contextWindow) => {
                      providerSwitcher?.onSelect(providerId, modelId, contextWindow);
                      setModelPrefs(rememberComposerRecentModel(pickerScope, { providerId, modelId }));
                      closeAllMenus();
                    }}
                    onSelectModel={(modelId) => {
                      const preset = modelPresets.find((item) => item.id === modelId);
                      const nextId = preset
                        ? resolveModelSelectionWithThinking(preset, selectedPresetThinking)
                        : modelId;
                      onModelSelect?.(nextId);
                      setModelPrefs(rememberComposerRecentModel(pickerScope, { modelId }));
                      closeAllMenus();
                    }}
                    onTogglePinned={(entry) => {
                      setModelPrefs(toggleComposerPinnedModel(pickerScope, entry));
                    }}
                  />
                </div>
              </>,
              document.body,
            )}
            {showThinkingChip && (
              <ComposerThinkingChip
                levels={thinkingLevels}
                selectedLevel={visibleThinking}
                allowDefault={hasProviderSwitcher && !!onThinkingLevelChange}
                disabled={lockTurnConfiguration}
                open={showThinkingPicker}
                menuPos={showThinkingPicker ? menuPos : null}
                onToggle={(rect) => {
                  if (lockTurnConfiguration) return;
                  if (!showThinkingPicker) {
                    if (rect) {
                      const left = Math.max(
                        MENU_VIEWPORT_GUTTER,
                        Math.min(rect.left, window.innerWidth - THINKING_PICKER_WIDTH - MENU_VIEWPORT_GUTTER),
                      );
                      setMenuPos({ left, bottom: window.innerHeight - rect.top + 6 });
                    }
                    setActiveMenu('thinking');
                  } else {
                    closeAllMenus();
                  }
                }}
                onSelect={(level) => {
                  if (hasProviderSwitcher) {
                    onThinkingLevelChange?.(level);
                  } else if (selectedPreset) {
                    onModelSelect?.(
                      level && selectedPreset.thinkingLevels?.includes(level)
                        ? `${selectedPreset.id}/${level}`
                        : selectedPreset.id,
                    );
                  }
                  closeAllMenus();
                }}
                onClose={closeAllMenus}
              />
            )}
            {/* Permission mode chip — only for Catty Agent */}
            {permissionMode && onPermissionModeChange && (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      ref={permBtnRef}
                      type="button"
                      disabled={lockTurnConfiguration}
                      onClick={() => {
                        if (lockTurnConfiguration) return;
                        if (!showPermPicker) {
                          const rect = permBtnRef.current?.getBoundingClientRect();
                          if (rect) {
                            const left = Math.max(
                              MENU_VIEWPORT_GUTTER,
                              Math.min(
                                rect.left,
                                window.innerWidth - PERMISSION_PICKER_WIDTH - MENU_VIEWPORT_GUTTER,
                              ),
                            );
                            setMenuPos({ left, bottom: window.innerHeight - rect.top + 6 });
                          }
                          setActiveMenu('perm');
                        } else {
                          closeAllMenus();
                        }
                      }}
                      className={`${chipClassName} shrink-0 cursor-pointer hover:bg-muted/24 transition-colors`}
                      aria-label={t('ai.safety.permissionMode')}
                      aria-expanded={showPermPicker}
                    >
                      {permissionMode === 'observer' && <Eye size={11} className="text-blue-400/70" />}
                      {permissionMode === 'confirm' && <ShieldCheck size={11} className="text-yellow-400/70" />}
                      {permissionMode === 'auto' && <Zap size={11} className="text-green-400/70" />}
                      <span className="truncate max-w-[72px]">
                        {permissionMode === 'observer' && t('ai.chat.permObserver')}
                        {permissionMode === 'confirm' && t('ai.chat.permConfirm')}
                        {permissionMode === 'auto' && t('ai.chat.permAuto')}
                      </span>
                      <ChevronDown size={9} className="text-muted-foreground/50" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{t('ai.safety.permissionMode')}</TooltipContent>
                </Tooltip>
                {showPermPicker && menuPos && createPortal(
                  <>
                    <div className="fixed inset-0 z-[999]" onClick={closeAllMenus} />
                    <div className="fixed inset-0 z-[999] cursor-default" onClick={closeAllMenus} />
                    <div
                      role="listbox"
                      aria-label="Permission mode"
                      className="fixed z-[1000] w-[200px] max-w-[calc(100vw-16px)] rounded-lg border border-border/50 bg-popover shadow-lg py-1"
                      style={{ left: menuPos.left, bottom: menuPos.bottom }}
                    >
                      {([
                        { mode: 'auto' as const, icon: Zap, color: 'text-green-400/70', label: t('ai.chat.permAuto'), desc: t('ai.chat.permAutoDesc') },
                        { mode: 'confirm' as const, icon: ShieldCheck, color: 'text-yellow-400/70', label: t('ai.chat.permConfirm'), desc: t('ai.chat.permConfirmDesc') },
                        { mode: 'observer' as const, icon: Eye, color: 'text-blue-400/70', label: t('ai.chat.permObserver'), desc: t('ai.chat.permObserverDesc') },
                      ]).map(({ mode, icon: Icon, color, label, desc }) => (
                        <button
                          key={mode}
                          type="button"
                          disabled={lockTurnConfiguration}
                          role="option"
                          aria-selected={permissionMode === mode}
                          onClick={() => {
                            onPermissionModeChange(mode);
                            closeAllMenus();
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] hover:bg-muted/30 transition-colors cursor-pointer"
                        >
                          {permissionMode === mode
                            ? <Check size={11} className="text-primary shrink-0" />
                            : <span className="w-[11px] shrink-0" />
                          }
                          <Icon size={12} className={`${color} shrink-0`} />
                          <div className="flex-1 min-w-0 flex items-baseline gap-1.5">
                            <span className="text-foreground/85 shrink-0">{label}</span>
                            <span className="text-[11px] text-muted-foreground/45 truncate">{desc}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </>,
                  document.body,
                )}
              </>
            )}
          </PromptInputTools>

          <div className="flex-1 min-w-0" />

          <div className="flex items-center gap-1">
            <ComposerSendUi
              hasTextStore={hasTextStore}
              hasTerminalSelectionAttachment={hasTerminalSelectionAttachment}
              composerDisabled={composerDisabled}
              disabled={disabled}
              isStreaming={isStreaming}
              canSteer={canSteer}
              isSteering={isSteering}
              status={status}
              onStop={onStop}
              steerSendingLabel={t('ai.codex.steer.sending')}
              steerLabel={t('ai.codex.steer.addInstruction')}
            />
          </div>
        </PromptInputFooter>
      </PromptInput>
      </div>
    </div>
  );
};

function contextUsageEqual(
  prev: AgentContextUsage | null | undefined,
  next: AgentContextUsage | null | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.sessionId === next.sessionId
    && prev.inputTokens === next.inputTokens
    && prev.contextWindow === next.contextWindow
    && prev.estimated === next.estimated
  );
}

function chatInputPropsAreEqual(prev: ChatInputProps, next: ChatInputProps): boolean {
  return (
    prev.value === next.value
    && prev.onChange === next.onChange
    && prev.onSend === next.onSend
    && prev.onCompact === next.onCompact
    && prev.canCompact === next.canCompact
    && contextUsageEqual(prev.contextUsage, next.contextUsage)
    && prev.onSteer === next.onSteer
    && prev.onStop === next.onStop
    && prev.isStreaming === next.isStreaming
    && prev.canSteer === next.canSteer
    && prev.isSteering === next.isSteering
    && prev.lockTurnConfiguration === next.lockTurnConfiguration
    && prev.disabled === next.disabled
    && prev.providerName === next.providerName
    && prev.modelName === next.modelName
    && prev.agentName === next.agentName
    && prev.placeholder === next.placeholder
    && prev.modelPresets === next.modelPresets
    && prev.selectedModelId === next.selectedModelId
    && prev.onModelSelect === next.onModelSelect
    && prev.files === next.files
    && prev.onAddFiles === next.onAddFiles
    && prev.onRemoveFile === next.onRemoveFile
    && prev.quotedSnippets === next.quotedSnippets
    && prev.onRemoveQuotedSnippet === next.onRemoveQuotedSnippet
    && prev.hosts === next.hosts
    // The workspace file list arrives asynchronously (the panel loads it when
    // the working folder changes). Without this the memo would swallow the
    // update and the @ file group would stay permanently empty.
    && prev.workspaceFiles === next.workspaceFiles
    && prev.onMentionFile === next.onMentionFile
    && prev.notes === next.notes
    && prev.onMentionNote === next.onMentionNote
    && prev.selectedUserSkills === next.selectedUserSkills
    && prev.userSkills === next.userSkills
    && prev.quickMessages === next.quickMessages
    && prev.onAddUserSkill === next.onAddUserSkill
    && prev.onRemoveUserSkill === next.onRemoveUserSkill
    && prev.permissionMode === next.permissionMode
    && prev.onPermissionModeChange === next.onPermissionModeChange
    && prev.providerSwitcher === next.providerSwitcher
    && prev.pickerScope === next.pickerScope
    && prev.thinkingLevel === next.thinkingLevel
    && prev.onThinkingLevelChange === next.onThinkingLevelChange
    && prev.parked === next.parked
    && prev.workspacePicker === next.workspacePicker
    && prev.favoriteModelPool === next.favoriteModelPool
    && prev.favoriteModelNames === next.favoriteModelNames
  );
}

export default React.memo(ChatInput, chatInputPropsAreEqual);
