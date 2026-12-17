import React, { type Dispatch, type SetStateAction } from 'react';
import { AlignJustify, Check, History, Laptop, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import {
  Dropdown,
  DropdownContent,
  DropdownTrigger,
} from './ui/dropdown';
import type { AIPanelLineDensity } from '../application/state/aiPanelLineDensity';
import type { AIPermissionMode, AISession, ChatMessage, DiscoveredAgent, ExternalAgentConfig, AgentModelPreset, ProviderConfig, UploadedFile } from '../infrastructure/ai/types';
import type { Host, VaultNote } from '../types';
import type { UserSkillOption } from './ai/userSkillsState';
import type { AIQuickMessage } from '../infrastructure/ai/quickMessages';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { AsidePanel } from './ui/aside-panel';
import { STORAGE_KEY_AI_BRANCH_PANEL_WIDTH } from '../infrastructure/config/storageKeys';
import { useAgentProfiles } from '../application/state/supervisorProfiles';
import AgentSelector from './ai/AgentSelector';
import ChatInput from './ai/ChatInput';
import { WorkbenchSquadBar } from './ai/WorkbenchSquadBar';
import ChatMessageList from './ai/ChatMessageList';
import ConversationExport from './ai/ConversationExport';
import MonitorStatusButton from './ai/MonitorStatusButton';
import { SessionHistoryDrawer, formatRelativeTime } from './AIChatSessionHistoryDrawer';
import { cn } from '../lib/utils';
import { toggleLocalShellGrant, useLocalShellGrant } from '../application/state/localShellGrant';
import { TERMINAL_SIDE_PANEL_INNER_HEADER_CLASS } from './terminalLayer/terminalSidePanelChrome';
import {
  getAIPanelDiagnosticHiddenParts,
  getAIPanelProfilerProps,
  isAIPanelDiagnosticPartHidden,
} from './ai/aiPanelDiagnostics';

type Translate = (key: string) => string;
type ExportFormat = 'md' | 'json' | 'txt';
type TerminalSessionSummary = {
  sessionId: string;
  hostname: string;
  label: string;
  connected: boolean;
};

/** Codex-style branch chat: a second sidebar inheriting the main chat context. */
export interface AIChatBranchState {
  /** Null until a branch is opened — pane only renders when it is set. */
  session: AISession | null;
  messages: ChatMessage[];
  isStreaming: boolean;
  inputValue: string;
  setInputValue: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
  onClose: () => void;
  canSend?: boolean;
  agentName?: string;
  modelName?: string;
}

interface AIChatPanelContentProps {
  t: Translate;
  currentAgentId: string;
  externalAgents: ExternalAgentConfig[];
  discoveredAgents: DiscoveredAgent[];
  isDiscovering: boolean;
  handleAgentChange: (agentId: string) => void;
  handleEnableDiscoveredAgent: (agent: DiscoveredAgent) => void;
  rediscover: () => void;
  handleOpenSettings: () => void;
  activeSession: AISession | null;
  handleExport: (format: ExportFormat) => void;
  showHistory: boolean;
  setShowHistory: Dispatch<SetStateAction<boolean>>;
  /** Chat message body line density (normal | compact), toggled in the header. */
  lineDensity?: AIPanelLineDensity;
  onToggleLineDensity?: () => void;
  /** Chat message font size (px) + available options, header dropdown. */
  chatFontSize?: number;
  chatFontSizes?: readonly number[];
  onChatFontSizeChange?: (size: number) => void;
  /** Line-height multiplier shared by all three workbench columns. */
  textLineHeight?: number;
  textLineHeights?: readonly number[];
  onTextLineHeightChange?: (value: number) => void;
  /** Embedded chatgpt.com page replaces the chat body while true. */
  handleNewChat: () => void;
  historySessions: AISession[];
  activeSessionId: string | null;
  handleSelectSession: (sessionId: string) => void;
  handleDeleteSession: (event: React.MouseEvent, sessionId: string) => void;
  messages: ChatMessage[];
  isStreaming: boolean;
  activeCompaction?: import('../application/state/useAgentCompactionUi').ActiveCompactionUi | null;
  contextUsage?: import('../application/state/useAgentCompactionUi').AgentContextUsage | null;
  inputValue: string;
  setInputValue: (value: string) => void;
  handleSend: () => void;
  handleCompact: () => void;
  canCompact?: boolean;
  handleSteer: () => void;
  handleStop: () => void;
  canSteer: boolean;
  isSteering: boolean;
  steerWarning?: string;
  lockTurnConfiguration: boolean;
  canSendCurrentAgent: boolean;
  providerDisplayName?: string;
  modelDisplayName?: string;
  modelCatalogWarning?: string;
  agentModelPresets: AgentModelPreset[];
  selectedAgentModel: string;
  handleAgentModelSelect: (modelId: string) => void;
  cattyConfiguredProviders: ProviderConfig[];
  effectiveActiveProvider?: ProviderConfig;
  effectiveActiveModelId?: string;
  handleAgentProviderModelSelect: (providerId: string, modelId: string, contextWindow?: number) => void;
  selectedCattyThinking?: string;
  handleCattyThinkingSelect?: (level: string) => void;
  files: UploadedFile[];
  addFiles: (inputFiles: File[]) => Promise<void>;
  removeFile: (fileId: string) => void;
  terminalSessions: TerminalSessionSummary[];
  selectedUserSkills: UserSkillOption[];
  userSkillOptions: UserSkillOption[];
  quickMessages: AIQuickMessage[];
  addSelectedUserSkill: (slug: string) => void;
  removeSelectedUserSkill: (slug: string) => void;
  globalPermissionMode: AIPermissionMode;
  setGlobalPermissionMode?: (mode: AIPermissionMode) => void;
  notes?: VaultNote[];
  hosts?: Host[];
  /** Mention Note: attach a Vault → Notes entry as inline context. */
  onMentionNote?: (note: VaultNote) => void;
  onOpenVaultNote?: (noteId: string) => void;
  onOpenVaultHost?: (hostId: string) => void;
  onOpenVaultSection?: (section: 'notes' | 'hosts') => void;
  /** Hidden retained panels keep the composer warm without the message tree. */
  parked?: boolean;
  /** Disable header transitions while send preflight is in flight. */
  sending?: boolean;
  /** When provided, an open branch renders a second sidebar. */
  branch?: AIChatBranchState;
  /** Create a branch from the selected assistant turn (memory cut at that turn). */
  onBranchFromMessage?: (messageId: string) => void;
  /** Hover 「回退」 on a user message — drop it and everything after, refill composer. */
  onRewindMessage?: (messageId: string, text: string) => void;
  /**
   * Side-panel assistant mode. 'auto' keeps the normal agent chat; 'supervisor'
   * routes the user through the Supervisor Agent console instead.
   */
  assistantMode?: 'smart' | 'auto' | 'supervisor' | 'collab';
  onAssistantModeChange?: (mode: 'smart' | 'auto' | 'supervisor' | 'collab') => void;
  /** 🌐 Open the in-panel web viewer (back/forward/reload included). */
  onBrowseWeb?: () => void;
  /** Supervisor console rendered in place of the chat composer in 自主模式. */
  supervisorPane?: React.ReactNode;
  /** 🤝 协作模式 console (host decompose → parallel execute → review → integrate). */
  collabPane?: React.ReactNode;
  /**
   * Run-history pane for 自主模式: the supervisor console keeps one live
   * transcript, so its archived runs get their own history list instead of
   * mixing with the normal chat session history.
   */
  supervisorHistoryPane?: React.ReactNode;
  /** 🧩 Workbench-only: show the current working combination (roles + models)
   *  summary strip directly below the composer toolbar. */
  workbenchSquadBar?: boolean;
}

export const AIChatPanelContent: React.FC<AIChatPanelContentProps> = ({
  t,
  currentAgentId,
  externalAgents,
  discoveredAgents,
  isDiscovering,
  handleAgentChange,
  handleEnableDiscoveredAgent,
  rediscover,
  handleOpenSettings,
  activeSession,
  handleExport,
  showHistory,
  setShowHistory,
  lineDensity = 'normal',
  onToggleLineDensity,
  chatFontSize = 13,
  chatFontSizes,
  onChatFontSizeChange,
  textLineHeight = 1.5,
  textLineHeights,
  onTextLineHeightChange,
  handleNewChat,
  historySessions,
  activeSessionId,
  handleSelectSession,
  handleDeleteSession,
  messages,
  isStreaming,
  activeCompaction = null,
  contextUsage = null,
  inputValue,
  setInputValue,
  handleSend,
  handleCompact,
  canCompact = false,
  handleSteer,
  handleStop,
  canSteer,
  isSteering,
  steerWarning,
  lockTurnConfiguration,
  canSendCurrentAgent,
  providerDisplayName,
  modelDisplayName,
  modelCatalogWarning,
  agentModelPresets,
  selectedAgentModel,
  handleAgentModelSelect,
  cattyConfiguredProviders,
  effectiveActiveProvider,
  effectiveActiveModelId,
  handleAgentProviderModelSelect,
  selectedCattyThinking,
  handleCattyThinkingSelect,
  files,
  addFiles,
  removeFile,
  terminalSessions,
  selectedUserSkills,
  userSkillOptions,
  quickMessages,
  addSelectedUserSkill,
  removeSelectedUserSkill,
  globalPermissionMode,
  setGlobalPermissionMode,
  notes = [],
  hosts = [],
  onMentionNote,
  onOpenVaultNote,
  onOpenVaultHost,
  onOpenVaultSection,
  parked = false,
  sending = false,
  branch,
  onBranchFromMessage,
  onRewindMessage,
  assistantMode = 'auto',
  onAssistantModeChange,
  onBrowseWeb,
  supervisorPane,
  collabPane,
  supervisorHistoryPane,
  workbenchSquadBar = false,
}) => {
  // Global local-shell grant — shared by the workbench and terminal side-panel
  // agents. The button below grants/revokes the hidden local terminal that lets
  // an agent download locally then sftp.upload to a server without internet.
  const localShellGrantedId = useLocalShellGrant();
  const localShellEnabled = Boolean(localShellGrantedId);

  // 自主模式 header override: show the squad's lead agent instead of the chat
  // agent in the top-left selector. Only a label swap — the dropdown menu,
  // highlights and chat routing keep using the real currentAgentId.
  const { profiles: agentSquadProfiles } = useAgentProfiles();
  const supervisorLeadDisplayAgentId = React.useMemo(() => {
    if (assistantMode !== 'supervisor') return undefined;
    const lead = agentSquadProfiles.find((profile) => profile.role === 'lead');
    if (!lead) return undefined;
    const agent = externalAgents.find((item) => item.id === lead.agentRef);
    // Only show enabled external CLI agents with a usable backend.
    return agent?.enabled ? agent.id : undefined;
  }, [assistantMode, agentSquadProfiles, externalAgents]);
  // Avatar shown next to assistant replies — same badge as the agent selector.
  const assistantAvatarAgent = React.useMemo(() => {
    if (currentAgentId === 'catty') {
      return { type: 'builtin' as const, name: 'Catty Agent' };
    }
    const agent = externalAgents.find((item) => item.id === currentAgentId);
    if (agent) {
      return {
        type: 'external' as const,
        id: agent.id,
        name: agent.name,
        command: agent.command,
        icon: agent.icon,
      };
    }
    return { type: 'builtin' as const, name: 'Catty Agent' };
  }, [currentAgentId, externalAgents]);
  const mentionHosts = React.useMemo(
    () => terminalSessions.map((session) => ({
      sessionId: session.sessionId,
      hostname: session.hostname,
      label: session.label,
      connected: session.connected,
    })),
    [terminalSessions],
  );
  const providerSwitcher = React.useMemo(
    () => (
      currentAgentId === 'catty' && cattyConfiguredProviders.length > 0
        ? {
            providers: cattyConfiguredProviders,
            selectedProviderId: effectiveActiveProvider?.id,
            selectedModelId: effectiveActiveModelId || undefined,
            onSelect: handleAgentProviderModelSelect,
          }
        : undefined
    ),
    [
      cattyConfiguredProviders,
      currentAgentId,
      effectiveActiveModelId,
      effectiveActiveProvider?.id,
      handleAgentProviderModelSelect,
    ],
  );
  const hiddenParts = getAIPanelDiagnosticHiddenParts();
  const hideHeader = isAIPanelDiagnosticPartHidden('header', hiddenParts);
  const hideHistory = isAIPanelDiagnosticPartHidden('history', hiddenParts);
  const hideMessages = isAIPanelDiagnosticPartHidden('messages', hiddenParts);
  const hideRecent = isAIPanelDiagnosticPartHidden('recent', hiddenParts);
  const hideInput = isAIPanelDiagnosticPartHidden('input', hiddenParts);

  // Message hover actions: quote the whole message into the composer as a
  // markdown blockquote, or prefill the composer with a user message for editing.
  const handleQuoteMessageToComposer = React.useCallback(
    (text: string) => {
      const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
      setInputValue(inputValue ? `${inputValue}\n${quoted}\n` : `${quoted}\n`);
    },
    [inputValue, setInputValue],
  );
  const handleEditMessagePrefill = React.useCallback(
    (text: string) => {
      setInputValue(text);
    },
    [setInputValue],
  );

  // ── 选中文字 → 「添加到对话」浮层（2026-12-10 用户要求）──
  // 用户在消息区拖选一段文字后，在选区旁弹出一个按钮，点击即把该段
  // 以引用块形式插入输入框（与消息 hover 的引号按钮同一条通道）。
  const [selectionMenu, setSelectionMenu] = React.useState<{ text: string; x: number; y: number } | null>(null);

  React.useEffect(() => {
    const HOST_ATTR = 'data-ai-chat-selection-host';

    const clear = () => setSelectionMenu(null);

    const handleSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) { clear(); return; }
      const text = sel.toString().trim();
      if (!text) { clear(); return; }
      // 只处理落在消息区域内的选区，避免误伤输入框/侧栏里的选择
      const host = document.querySelector(`[${HOST_ATTR}]`);
      if (!host) { clear(); return; }
      const anchor = sel.anchorNode;
      const focus = sel.focusNode;
      const inHost = (n: Node | null) => !!n && host.contains(n.nodeType === 1 ? (n as Element) : n.parentElement);
      if (!inHost(anchor) || !inHost(focus)) { clear(); return; }
      // 输入框里的选区不要弹（用户可能在自己打字时选中要替换的文字）
      const closestEditable = (n: Node | null) => {
        const el = n && (n.nodeType === 1 ? (n as Element) : n.parentElement);
        return el?.closest('textarea, input, [contenteditable="true"]') ?? null;
      };
      if (closestEditable(anchor) || closestEditable(focus)) { clear(); return; }

      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { clear(); return; }
      // 选区上方居中；贴顶时翻到下方
      const menuW = 132;
      const x = Math.min(Math.max(rect.left + rect.width / 2 - menuW / 2, 8), window.innerWidth - menuW - 8);
      const y = rect.top > 46 ? rect.top - 38 : rect.bottom + 8;
      setSelectionMenu({ text, x, y });
    };

    // 用 mouseup / keyup 而不是 selectionchange，避免拖选过程中反复抖动
    const onMouseUp = () => window.setTimeout(handleSelectionChange, 0);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key === 'Shift') window.setTimeout(handleSelectionChange, 0);
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-ai-selection-menu]')) return; // 点浮层本身不关
      clear();
    };
    const onScroll = () => clear();

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, []);

  return (
    <div className="flex h-full bg-background" data-section="ai-chat-panel">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {/* ── Header ── */}
      {!hideHeader && (
        <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Header')}>
          <div className={cn(
            TERMINAL_SIDE_PANEL_INNER_HEADER_CLASS,
            'px-2 flex items-center justify-between border-b border-border/50',
          )}>
            <AgentSelector
              currentAgentId={currentAgentId}
              displayAgentId={supervisorLeadDisplayAgentId}
              externalAgents={externalAgents}
              discoveredAgents={discoveredAgents}
              isDiscovering={isDiscovering}
              parked={parked}
              disabled={sending}
              onSelectAgent={handleAgentChange}
              onEnableDiscoveredAgent={handleEnableDiscoveredAgent}
              onRediscover={rediscover}
              onManageAgents={handleOpenSettings}
            />
            {onAssistantModeChange && (
              // 直接对话 ⇄ 自主模式: who the user is actually talking to.
              <div
                className="ml-1 flex shrink-0 rounded-md border border-border p-0.5 text-[10px]"
                data-ai-assistant-mode={assistantMode}
              >
                <button
                  type="button"
                  onClick={() => onAssistantModeChange('smart')}
                  disabled={sending}
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium transition-colors disabled:opacity-50',
                    assistantMode === 'smart' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/15',
                  )}
                  data-ai-assistant-mode-option="smart"
                >
                  <span className="text-[10px] leading-none">🧠</span>
                  {t('supervisor.side.modeSmart')}
                </button>
                <button
                  type="button"
                  onClick={() => onAssistantModeChange('auto')}
                  disabled={sending}
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium transition-colors disabled:opacity-50',
                    assistantMode === 'auto' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/15',
                  )}
                  data-ai-assistant-mode-option="auto"
                >
                  <Sparkles size={10} />
                  {t('supervisor.side.modeAuto')}
                </button>
                <button
                  type="button"
                  onClick={() => onAssistantModeChange('supervisor')}
                  disabled={sending}
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium transition-colors disabled:opacity-50',
                    assistantMode === 'supervisor' ? 'bg-violet-500/15 text-violet-600 dark:text-violet-400' : 'text-muted-foreground hover:bg-accent/15',
                  )}
                  data-ai-assistant-mode-option="supervisor"
                >
                  <ShieldCheck size={10} />
                  {t('supervisor.side.modeSupervisor')}
                </button>
                <button
                  type="button"
                  onClick={() => onAssistantModeChange('collab')}
                  disabled={sending}
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium transition-colors disabled:opacity-50',
                    assistantMode === 'collab' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground hover:bg-accent/15',
                  )}
                  data-ai-assistant-mode-option="collab"
                >
                  <span className="text-[10px] leading-none">🤝</span>
                  {t('supervisor.side.modeCollab')}
                </button>
              </div>
            )}
            <div className="flex items-center gap-0.5">
              {onBrowseWeb && (
                <button
                  type="button"
                  data-ai-panel-browse-web="true"
                  onClick={onBrowseWeb}
                  disabled={sending}
                  className="inline-flex h-6 items-center rounded-md px-1 text-[10px] text-muted-foreground hover:bg-accent/15 hover:text-foreground disabled:opacity-50"
                  title={t('aiWorkbench.browseWeb')}
                >
                  🌐
                </button>
              )}
              {onChatFontSizeChange && chatFontSizes && (
                <Dropdown>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground"
                          disabled={sending}
                          data-ai-panel-font-size-toggle={chatFontSize}
                        >
                          <span className="text-[13px] font-semibold leading-none ti-blue" aria-hidden="true">A</span>
                        </Button>
                      </DropdownTrigger>
                    </TooltipTrigger>
                    <TooltipContent>{t('ai.chat.chatFontSize')}</TooltipContent>
                  </Tooltip>
                  <DropdownContent
                    align="end"
                    sideOffset={6}
                    className="w-32 rounded-xl border border-border/60 bg-popover p-1.5 text-popover-foreground shadow-lg supports-[backdrop-filter]:bg-popover/95 supports-[backdrop-filter]:backdrop-blur-sm"
                  >
                    <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground/70">
                      {t('ai.chat.chatFontSize')}
                    </div>
                    {chatFontSizes.map((size) => (
                      <button
                        key={size}
                        type="button"
                        data-ai-panel-font-size-option={size}
                        onClick={() => onChatFontSizeChange(size)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[13px] transition-colors cursor-pointer hover:bg-accent hover:text-accent-foreground"
                      >
                        <span>{size}px</span>
                        {size === chatFontSize && <Check size={13} className="text-primary" />}
                      </button>
                    ))}
                  </DropdownContent>
                </Dropdown>
              )}
              {onTextLineHeightChange && textLineHeights && (
                <Dropdown>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground"
                          disabled={sending}
                          data-ai-panel-line-height-toggle={textLineHeight}
                        >
                          <AlignJustify size={12} className="ti-cyan" />
                        </Button>
                      </DropdownTrigger>
                    </TooltipTrigger>
                    <TooltipContent>{t('ai.chat.textLineHeight')}</TooltipContent>
                  </Tooltip>
                  <DropdownContent
                    align="end"
                    sideOffset={6}
                    className="w-32 rounded-xl border border-border/60 bg-popover p-1.5 text-popover-foreground shadow-lg supports-[backdrop-filter]:bg-popover/95 supports-[backdrop-filter]:backdrop-blur-sm"
                  >
                    <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground/70">
                      {t('ai.chat.textLineHeight')}
                    </div>
                    {textLineHeights.map((value) => (
                      <button
                        key={value}
                        type="button"
                        data-ai-panel-line-height-option={value}
                        onClick={() => onTextLineHeightChange(value)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[13px] transition-colors cursor-pointer hover:bg-accent hover:text-accent-foreground"
                      >
                        <span>{value}</span>
                        {value === textLineHeight && <Check size={13} className="text-primary" />}
                      </button>
                    ))}
                  </DropdownContent>
                </Dropdown>
              )}
              {!onChatFontSizeChange && onToggleLineDensity && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className={cn(
                        'h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground',
                        lineDensity === 'compact' && 'bg-primary/[0.10] text-primary',
                      )}
                      disabled={sending}
                      onClick={onToggleLineDensity}
                      data-ai-panel-line-toggle={lineDensity}
                    >
                      <AlignJustify size={12} className="ti-cyan" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{lineDensity === 'compact' ? t('ai.chat.lineDensityToNormal') : t('ai.chat.lineDensityToCompact')}</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      'h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground',
                      localShellEnabled && 'bg-emerald-500/[0.15] text-emerald-500 hover:text-emerald-500',
                    )}
                    disabled={sending}
                    onClick={() => toggleLocalShellGrant()}
                    data-ai-panel-local-shell-toggle="true"
                    data-enabled={localShellEnabled ? 'true' : 'false'}
                  >
                    {localShellEnabled
                      ? <ShieldCheck size={12} className="ti-green" />
                      : <Laptop size={12} className="ti-cyan" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {localShellEnabled
                    ? t('aiWorkbench.disableLocalShell')
                    : t('aiWorkbench.enableLocalShell')}
                </TooltipContent>
              </Tooltip>
              <ConversationExport
                session={activeSession}
                onExport={handleExport}
                className="h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground [&_svg]:size-3"
              />
              <MonitorStatusButton t={t} sending={sending} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 rounded-md text-muted-foreground/62 hover:bg-white/[0.05] hover:text-foreground"
                    disabled={sending}
                    onClick={() => setShowHistory(!showHistory)}
                  >
                    <History size={12} className="ti-amber" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{assistantMode === 'supervisor' ? t('supervisor.side.runHistory') : t('ai.chat.sessionHistory')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 rounded-md text-primary/82 hover:bg-primary/[0.10] hover:text-primary"
                    disabled={sending}
                    onClick={handleNewChat}
                  >
                    <Plus size={13} className="ti-green" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('ai.chat.newChat')}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </React.Profiler>
      )}

      {/* ── Main content ── */}
      {!parked && showHistory && !hideHistory ? (
        <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.History')}>
          {assistantMode === 'supervisor' && supervisorHistoryPane ? (
            supervisorHistoryPane
          ) : (
            <SessionHistoryDrawer
              sessions={historySessions}
              activeSessionId={activeSessionId}
              onSelect={sending ? () => undefined : handleSelectSession}
              onDelete={handleDeleteSession}
              onClose={() => setShowHistory(false)}
            />
          )}
        </React.Profiler>
      ) : assistantMode === 'supervisor' && supervisorPane && !parked ? (
        <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Supervisor')}>
          <div className="flex min-h-0 flex-1 flex-col" data-ai-supervisor-console="true">
            {supervisorPane}
          </div>
        </React.Profiler>
      ) : assistantMode === 'collab' && collabPane && !parked ? (
        <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Collab')}>
          <div className="flex min-h-0 flex-1 flex-col" data-ai-collab-console="true">
            {collabPane}
          </div>
        </React.Profiler>
      ) : (
        <>
          {/* Chat messages */}
          {!parked && !hideMessages && (
            <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Messages')}>
              <div className="flex min-h-0 flex-1 flex-col" data-ai-chat-selection-host="true">
              <ChatMessageList
                messages={messages}
                isStreaming={isStreaming}
                activeSessionId={activeSessionId}
                activeCompaction={activeCompaction}
                notes={notes}
                hosts={hosts}
                onOpenVaultNote={onOpenVaultNote}
                onOpenVaultHost={onOpenVaultHost}
                onOpenVaultSection={onOpenVaultSection}
                onBranchFromMessage={onBranchFromMessage}
                onQuoteMessage={handleQuoteMessageToComposer}
                onEditMessage={handleEditMessagePrefill}
                onRewindMessage={onRewindMessage}
                assistantAgent={assistantAvatarAgent}
              />
              </div>
            </React.Profiler>
          )}

          {/* Recent sessions (Zed-style, shown when no messages) */}
          {!parked && messages.length === 0 && historySessions.length > 0 && !hideRecent && (
            <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Recent')}>
              <div className="shrink-0 px-4 pb-1">
                <div className="flex items-baseline justify-between mb-2">
                  <span className="text-[11px] text-muted-foreground/30 tracking-wide">{t('ai.chat.recent')}</span>
                  <button
                    onClick={() => setShowHistory(true)}
                    className="text-[11px] text-muted-foreground/30 hover:text-muted-foreground/50 transition-colors cursor-pointer"
                  >
                    {t('ai.chat.viewAll')}
                  </button>
                </div>
                {historySessions.slice(0, 3).map((session) => (
                  <button
                    key={session.id}
                    disabled={sending}
                    onClick={() => handleSelectSession(session.id)}
                    className="w-full flex items-baseline justify-between py-1.5 text-left hover:text-foreground transition-colors cursor-pointer disabled:pointer-events-none disabled:opacity-50"
                  >
                    <span className="text-[13px] text-foreground/60 truncate pr-4">
                      {session.title || t('ai.chat.untitled')}
                    </span>
                    <span className="text-[11px] text-muted-foreground/25 shrink-0">
                      {formatRelativeTime(new Date(session.updatedAt), t)}
                    </span>
                  </button>
                ))}
              </div>
            </React.Profiler>
          )}

          {/* Input area */}
          {!hideInput && (
            <React.Profiler {...getAIPanelProfilerProps('AIChatPanel.Input')}>
              <div>
                {steerWarning ? (
                  <div role="status" className="mx-3 mb-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-4 text-amber-600 dark:text-amber-400">
                    {steerWarning}
                  </div>
                ) : modelCatalogWarning ? (
                  <div role="status" className="mx-3 mb-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-4 text-amber-600 dark:text-amber-400">
                    {modelCatalogWarning}
                  </div>
                ) : null}
                <ChatInput
                  parked={parked}
                  value={inputValue}
                  onChange={setInputValue}
                  onSend={handleSend}
                  onCompact={handleCompact}
                  canCompact={canCompact}
                  onSteer={handleSteer}
                  onStop={handleStop}
                  isStreaming={isStreaming}
                  canSteer={canSteer}
                  isSteering={isSteering}
                  lockTurnConfiguration={lockTurnConfiguration}
                  disabled={!canSendCurrentAgent}
                  providerName={providerDisplayName}
                  modelName={modelDisplayName}
                  agentName={currentAgentId === 'catty' ? 'Catty Agent' : externalAgents.find(a => a.id === currentAgentId)?.name}
                  modelPresets={agentModelPresets}
                  selectedModelId={selectedAgentModel}
                  onModelSelect={handleAgentModelSelect}
                  providerSwitcher={providerSwitcher}
                  pickerScope={currentAgentId}
                  thinkingLevel={currentAgentId === 'catty' ? selectedCattyThinking : undefined}
                  onThinkingLevelChange={currentAgentId === 'catty' ? handleCattyThinkingSelect : undefined}
                  files={files}
                  onAddFiles={addFiles}
                  onRemoveFile={removeFile}
                  hosts={mentionHosts}
                  notes={notes}
                  onMentionNote={onMentionNote}
                  selectedUserSkills={selectedUserSkills}
                  userSkills={userSkillOptions}
                  quickMessages={quickMessages}
                  onAddUserSkill={addSelectedUserSkill}
                  onRemoveUserSkill={removeSelectedUserSkill}
                  permissionMode={globalPermissionMode}
                  onPermissionModeChange={setGlobalPermissionMode}
                  contextUsage={contextUsage}
                />
                {workbenchSquadBar && <WorkbenchSquadBar />}
              </div>
            </React.Profiler>
          )}
        </>
      )}

      </div>

      {/* ── Branch sidebar (Codex-style) ── */}
      {!parked && branch?.session && (
        <AsidePanel
          open
          layout="inline"
          resizable
          persistWidthStorageKey={STORAGE_KEY_AI_BRANCH_PANEL_WIDTH}
          resizeAriaLabel={t('ai.chat.branch.resize')}
          title={t('ai.chat.branch.title')}
          subtitle={branch.session.title || t('ai.chat.untitled')}
          onClose={branch.onClose}
          dataSection="ai-chat-branch-pane"
          className="min-w-0"
        >
          <div className="flex min-h-0 flex-1 flex-col">
            {branch.messages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground/60">
                {t('ai.chat.branch.emptyHint')}
              </div>
            ) : (
              !hideMessages && (
                <ChatMessageList
                  messages={branch.messages}
                  isStreaming={branch.isStreaming}
                  activeSessionId={branch.session.id}
                  notes={notes}
                  hosts={hosts}
                  onOpenVaultNote={onOpenVaultNote}
                  onOpenVaultHost={onOpenVaultHost}
                  onOpenVaultSection={onOpenVaultSection}
                  assistantAgent={assistantAvatarAgent}
                />
              )
            )}
            {!hideInput && (
              <ChatInput
                parked={parked}
                value={branch.inputValue}
                onChange={branch.setInputValue}
                onSend={branch.onSend}
                onStop={branch.onStop}
                isStreaming={branch.isStreaming}
                disabled={branch.canSend === false}
                agentName={branch.agentName}
                modelName={branch.modelName}
                placeholder={t('ai.chat.branch.placeholder')}
              />
            )}
          </div>
        </AsidePanel>
      )}

      {/* 选中文字后的「添加到对话」浮层：position: fixed，跟随选区坐标 */}
      {selectionMenu && (
        <div
          data-ai-selection-menu="true"
          className="fixed z-50"
          style={{ left: selectionMenu.x, top: selectionMenu.y }}
        >
          <button
            type="button"
            data-ai-selection-add-to-chat="true"
            // mousedown 阶段就拦下来，否则 document 的 mousedown 会先清掉选区/浮层
            onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              // 先清选区再关浮层：残留的选区会让 mouseup/keyup 的监听
              // 在同一拍重新把浮层弹出来（点了按钮它又出现）。
              window.getSelection()?.removeAllRanges();
              setSelectionMenu(null);
              handleQuoteMessageToComposer(selectionMenu.text);
            }}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[11px] font-medium text-foreground shadow-lg transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
            title={t('ai.chat.msgQuote')}
          >
            <span aria-hidden="true">💬</span>
            <span>{t('ai.chat.msgQuote')}</span>
          </button>
        </div>
      )}

    </div>
  );
};
