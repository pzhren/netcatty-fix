"use strict";

/**
 * monitorStreamHub — singleton pub/sub that mirrors AI agent stream events to
 * the monitor dashboard over SSE (Server-Sent Events, plain HTTP, no extra
 * dependency). Producers:
 *   - sdkStreamHandlers.cjs (via createStreamEmitter's onEvent hook) publishes
 *     `{ type: 'live', chatSessionId, event }` for token-level streaming.
 *   - monitorServerBridge.cjs publishes `{ type: 'snapshot', ... }` whenever
 *     the renderer pushes a sanitized session snapshot.
 * Consumers: GET /api/stream in monitorServerBridge registers an SSE response.
 */

const clients = new Set();

function addClient(res) {
  clients.add(res);
}

function removeClient(res) {
  clients.delete(res);
}

function clientCount() {
  return clients.size;
}

function cap(value, max) {
  const s = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
  if (s.length <= max) return s;
  return s.slice(0, max) + `…(+${s.length - max})`;
}

/** Sanitize one stream event so a huge tool payload cannot bloat the pipe. */
function capEvent(event) {
  if (!event || typeof event !== "object") return event;
  const out = { ...event };
  if (out.textDelta) out.textDelta = cap(out.textDelta, 8000);
  if (out.delta) out.delta = cap(out.delta, 8000);
  if (out.args !== undefined) out.args = cap(out.args, 2000);
  if (out.output !== undefined) out.output = cap(out.output, 4000);
  if (out.error) out.error = cap(out.error, 2000);
  if (out.changes) out.changes = cap(out.changes, 4000);
  if (out.items) out.items = cap(out.items, 4000);
  return out;
}

/** Broadcast one JSON payload to every connected SSE client. */
function publish(payload) {
  if (clients.size === 0) return 0;
  let frame;
  try {
    frame = `data: ${JSON.stringify(payload)}\n\n`;
  } catch {
    return 0;
  }
  let sent = 0;
  for (const res of clients) {
    try {
      res.write(frame);
      sent += 1;
    } catch {
      clients.delete(res);
    }
  }
  return sent;
}

function closeAll() {
  for (const res of clients) {
    try { res.end(); } catch {}
  }
  clients.clear();
}

module.exports = { addClient, removeClient, clientCount, publish, closeAll, capEvent };
