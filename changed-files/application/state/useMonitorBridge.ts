/**
 * useMonitorBridge — phone monitoring glue for AI conversations.
 *
 * Responsibilities:
 *  1. Push sanitized session snapshots to the main process (served to the
 *     phone dashboard over HTTP, plus live SSE stream).
 *  2. Relay remote-control events (send message / stop streaming) from the
 *     dashboard to the chat panel callbacks.
 *
 * Mounted inside AIChatSidePanel. The remote-send path is now durable: the
 * main process queues every /api/send command on disk, and this hook drains
 * that queue when the panel becomes available. `monitorOnEnsureAiPanel` at the
 * app root opens the side panel automatically, so a command no longer depends
 * on the user having manually opened the AI chat tab.
 */

import { useEffect, useRef } from 'react';
import type { AISession } from '../../infrastructure/ai/types';
import { getNetcattyBridge } from '../../infrastructure/ai/aiChatStreamingSupport';
import { getAgentRuntime } from '../../infrastructure/ai/harness/globalAgentRuntime';
import { getAIMonitorCoordinator } from './aiMonitorSendCoordinator';
import { getSessionSnapshot } from './sessionSnapshotStore';

export interface UseMonitorBridgeParams {
  sessions: AISession[];
  streamingSessionIds: Set<string>;
  onRemoteSend: (payload: { sessionId: string | null; text: string }) => void;
  onRemoteStop: (sessionId: string | null) => void;
  /**
   * Scope gate: AIChatSidePanel is mounted once per terminal tab, and the
   * first mounted instance to see the broadcast used to claim every command.
   * A session from another tab's scope cannot be displayed there, so the send
   * fell through to the draft branch and created a brand-new session instead
   * of continuing the phone-selected one. Instances that do not own the
   * session's scope decline, and the deferred router below re-offers the
   * command to scope-matching instances.
   */
  shouldHandleRemoteSend?: (cmd: { id?: string; sessionId?: string | null; text?: string }) => boolean;
}

const MAX_PUSHED_MESSAGES = 200;
const MAX_PUSHED_CONTENT_CHARS = 40_000;
const SNAPSHOT_DEBOUNCE_MS = 700;
// Shared by every mounted panel instance in this renderer, so a command that
// was both broadcast live and returned by drain is delivered exactly once.
const claimedCommandIds = new Set<string>();
const MAX_CLAIMED_COMMAND_IDS = 500;

// Scope-aware deferred router. Commands declined by every currently-visible
// claimant (session lives in an unmounted scope) are parked here and re-offered
// periodically until a scope-matching panel instance takes them. Unclaimed
// commands are never acked, so they also stay on disk as a safety net.
type DeferredRemoteCommand = { id?: string; sessionId?: string | null; text?: string };
interface RemoteCommandDeliverer {
  shouldHandle(cmd: DeferredRemoteCommand): boolean;
  deliver(cmd: DeferredRemoteCommand): void;
}
const remoteCommandDeliverers = new Set<RemoteCommandDeliverer>();
const deferredRemoteCommands = new Map<string, { cmd: DeferredRemoteCommand; tries: number }>();
const REMOTE_RETRY_INTERVAL_MS = 1500;
const MAX_REMOTE_DEFER_TRIES = 40;
let remoteRetryTimer: ReturnType<typeof setTimeout> | undefined;

function retryDeferredRemoteCommands() {
  for (const [id, entry] of [...deferredRemoteCommands]) {
    const owner = [...remoteCommandDeliverers].find((candidate) => {
      try {
        return candidate.shouldHandle(entry.cmd);
      } catch {
        return false;
      }
    });
    if (owner) {
      deferredRemoteCommands.delete(id);
      try {
        owner.deliver(entry.cmd);
      } catch (err) {
        console.warn('[Monitor] deferred remote delivery failed:', err);
      }
    } else {
      entry.tries += 1;
      if (entry.tries >= MAX_REMOTE_DEFER_TRIES) deferredRemoteCommands.delete(id);
    }
  }
  if (deferredRemoteCommands.size > 0) scheduleRemoteRetry();
}

function scheduleRemoteRetry() {
  if (remoteRetryTimer) return;
  remoteRetryTimer = setTimeout(() => {
    remoteRetryTimer = undefined;
    retryDeferredRemoteCommands();
  }, REMOTE_RETRY_INTERVAL_MS);
}

/** Ack a durable command after the panel accepted it (delivery, not completion). */
function ackRemoteCommand(bridge: ReturnType<typeof getNetcattyBridge>, id?: string) {
  if (!id || !bridge?.monitorAckPending) return;
  try {
    Promise.resolve(bridge.monitorAckPending(id)).catch((err) => {
      console.warn('[Monitor] remote command ack failed:', err);
    });
  } catch (err) {
    console.warn('[Monitor] remote command ack failed:', err);
  }
}

/** Per-session context shown on the phone dashboard list rows. */
export interface MonitorSessionMeta {
  /** Agent display name (e.g. Catty / Codex CLI name). */
  agentName?: string;
  /** Server / workspace the session is bound to (scope label). */
  host?: string;
  /** Model of the most recent assistant turn. */
  model?: string;
}

export type MonitorSessionMetaResolver = (session: AISession) => MonitorSessionMeta | undefined;

/**
 * Build the sanitized session array pushed to the main-process monitor bridge.
 *
 * `scope` is included so an external supervisor driving /api/send can tell
 * which host a session is attached to (multi-server task decomposition).
 * Attachments, base64 payloads and oversized text are deliberately stripped.
 * `resolveMeta` optionally attaches display metadata (agent / host / model)
 * for the phone dashboard; it stays a parameter so this function remains a
 * pure, unit-testable snapshot builder.
 */
export function sanitizeMonitorSessions(
  sessions: AISession[],
  resolveMeta?: MonitorSessionMetaResolver,
) {
  return sessions.map((session) => ({
    id: session.id,
    title: session.title,
    agentId: session.agentId,
    meta: resolveMeta?.(session) ?? null,
    kind: session.kind ?? 'main',
    parentSessionId: session.parentSessionId,
    scope: session.scope
      ? {
          type: session.scope.type,
          targetId: session.scope.targetId,
          hostIds: session.scope.hostIds,
        }
      : null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: (session.messages || []).slice(-MAX_PUSHED_MESSAGES).map((msg) => ({
      id: msg.id,
      role: msg.role,
      content: (msg.content || '').slice(0, MAX_PUSHED_CONTENT_CHARS),
      errorInfo: msg.errorInfo,
      statusText: msg.statusText,
      executionStatus: msg.executionStatus,
      timestamp: msg.timestamp,
      model: msg.model,
      toolCalls: msg.toolCalls?.map((tc) => ({ id: tc.id, name: tc.name })),
      // Tool messages carry content:'' and real output in toolResults — include it
      // (truncated) so phone monitoring can group & show summaries instead of "(空)" bubbles.
      toolResults: msg.toolResults?.map((tr) => ({
        toolCallId: tr.toolCallId,
        toolName: tr.toolName,
        isError: Boolean(tr.isError),
        content: (tr.content || '').slice(0, 1200),
      })),
    })),
  }));
}

/**
 * Resolve the phone-dashboard display metadata (agent / host / model) for a
 * session using the live coordinator + session snapshot stores. Pure lookups;
 * any store miss degrades to an omitted field.
 */
function resolveMonitorSessionMeta(session: AISession): MonitorSessionMeta {
  const coordinator = getAIMonitorCoordinator();
  const agentName = session.agentId === 'catty'
    ? 'Catty'
    : (coordinator?.getAgentDisplayName(session.agentId) ?? session.agentId);
  const snapshot = getSessionSnapshot();
  let host: string | undefined;
  if (session.scope.type === 'workspace' && session.scope.targetId) {
    host = snapshot.workspaces.find((item) => item.id === session.scope.targetId)?.title || undefined;
  } else {
    // Prefer the exact scoped terminal tab; fall back to any live tab of the
    // session's hosts. Never expose the raw scope UUID on the phone.
    const terminals = snapshot.sessions;
    const target = session.scope.targetId
      ? terminals.find((item) => item.id === session.scope.targetId)
      : undefined;
    const viaHost = target ?? (session.scope.hostIds?.length
      ? terminals.find((item) => session.scope.hostIds!.includes(item.hostId))
      : undefined);
    host = viaHost
      ? (viaHost.hostLabel || viaHost.hostname || undefined)
      : undefined;
  }
  const model = [...(session.messages || [])]
    .reverse()
    .find((msg) => msg.role === 'assistant' && msg.model)?.model;
  return {
    agentName,
    host,
    model: model || undefined,
  };
}

export function useMonitorBridge({
  sessions,
  streamingSessionIds,
  onRemoteSend,
  onRemoteStop,
  shouldHandleRemoteSend,
}: UseMonitorBridgeParams): void {
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  // 1. Snapshot push (debounced; strips attachments/base64 and caps sizes).
  useEffect(() => {
    const bridge = getNetcattyBridge();
    if (!bridge?.monitorPushSnapshot) return;
    const timer = setTimeout(() => {
      try {
        const sanitized = sanitizeMonitorSessions(sessions, resolveMonitorSessionMeta);
        bridge.monitorPushSnapshot?.({
          savedAt: Date.now(),
          sessions: sanitized,
          streamingIds: [...streamingSessionIds],
        });
      } catch (err) {
        console.warn('[Monitor] snapshot push failed:', err);
      }
    }, SNAPSHOT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [sessions, streamingSessionIds]);

  // 2. Remote-control listeners (register once) + durable queue drain.
  const sendRef = useRef(onRemoteSend);
  sendRef.current = onRemoteSend;
  const shouldHandleRef = useRef(shouldHandleRemoteSend);
  shouldHandleRef.current = shouldHandleRemoteSend;
  const stopRef = useRef(onRemoteStop);
  stopRef.current = onRemoteStop;
  useEffect(() => {
    const bridge = getNetcattyBridge();
    if (!bridge?.monitorOnSend && !bridge?.monitorOnStop && !bridge?.monitorDrainPending) return;

    const deliver = (cmd: DeferredRemoteCommand) => {
      if (!cmd || typeof cmd.text !== 'string' || !cmd.text.trim()) return;
      // Scope gate first: a command for another tab's session must not be
      // claimed (or acked) here — park it for the scope-matching instance.
      if (cmd.sessionId && shouldHandleRef.current && !shouldHandleRef.current(cmd)) {
        if (cmd.id && !deferredRemoteCommands.has(cmd.id)) {
          deferredRemoteCommands.set(cmd.id, { cmd, tries: 0 });
          scheduleRemoteRetry();
        }
        return;
      }
      if (cmd.id) {
        if (claimedCommandIds.has(cmd.id)) return;
        claimedCommandIds.add(cmd.id);
        if (claimedCommandIds.size > MAX_CLAIMED_COMMAND_IDS) {
          claimedCommandIds.delete(claimedCommandIds.values().next().value as string);
        }
      }
      try {
        sendRef.current({ sessionId: cmd.sessionId ?? null, text: cmd.text });
      } catch (err) {
        console.warn('[Monitor] remote send delivery failed:', err);
      } finally {
        // Ack means "handed to the chat panel"; the supervisor round closes
        // later from the pushed snapshot, as before. Never block the queue.
        ackRemoteCommand(bridge, cmd.id);
      }
    };

    const deliverer: RemoteCommandDeliverer = {
      shouldHandle: (cmd) => (shouldHandleRef.current ? shouldHandleRef.current(cmd) : true),
      deliver,
    };
    remoteCommandDeliverers.add(deliverer);

    const offSend = bridge.monitorOnSend?.((payload) => deliver(payload));
    const offStop = bridge.monitorOnStop?.((payload) => stopRef.current(payload.sessionId));
    // Phone "插队" native steer: handled globally by chatSessionId in the shared
    // AgentRuntime. Multiple AIChatSidePanel instances listen on this broadcast,
    // so claim by steer request id to execute at most once.
    const offSteer = bridge.monitorOnSteer?.((payload) => {
      if (!payload || !payload.id || !payload.sessionId || !payload.text) return;
      const claimKey = `steer:${payload.id}`;
      if (claimedCommandIds.has(claimKey)) return;
      claimedCommandIds.add(claimKey);
      void (async () => {
        let result: { status: string; message?: string };
        try {
          result = await getAgentRuntime().steerTurn({
            chatSessionId: payload.sessionId!,
            userMessageId: `m-steer-${payload.clientId || payload.id}`,
            userText: payload.text!,
            prompt: payload.text!,
            attachments: [],
            attachedImages: [],
          });
        } catch (err) {
          result = { status: 'failed', message: err instanceof Error ? err.message : String(err) };
        }
        try { bridge.monitorSteerResult?.({ id: payload.id, result }); } catch { /* best effort */ }
      })();
    });

    // Commands sent while no AI panel was mounted are still on disk. Give the
    // panel a moment to hydrate its session store before dispatching them.
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    if (bridge.monitorDrainPending) {
      drainTimer = setTimeout(() => {
        Promise.resolve(bridge.monitorDrainPending!())
          .then((commands) => { (commands || []).forEach(deliver); })
          .catch((err) => console.warn('[Monitor] pending command drain failed:', err));
      }, 800);
    }
    return () => {
      offSend?.();
      offStop?.();
      offSteer?.();
      remoteCommandDeliverers.delete(deliverer);
      if (drainTimer) clearTimeout(drainTimer);
    };
  }, []);
}
