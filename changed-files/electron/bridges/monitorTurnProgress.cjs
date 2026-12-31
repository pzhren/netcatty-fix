'use strict';

/**
 * Pure helpers shared by Node tests AND the phone dashboard inline script.
 * Injected into the phone page via `fn.toString()` so there is exactly ONE
 * implementation (zero template-string escaping drift). Do NOT reference
 * module-scope variables or Node globals inside these functions.
 */

function shortToolName(name) {
  var s = String(name || '?');
  var i = s.lastIndexOf('__');
  if (i >= 0 && i + 2 < s.length) s = s.slice(i + 2);
  return s;
}

function formatElapsed(ms) {
  var sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (sec < 60) return sec + 's';
  var m = Math.floor(sec / 60);
  var s = sec % 60;
  if (m < 60) return m + 'm' + (s > 0 ? s + 's' : '');
  var h = Math.floor(m / 60);
  return h + 'h' + (m % 60) + 'm';
}

function buildToolsGroupSummary(toolNames) {
  var list = Array.isArray(toolNames) ? toolNames : [];
  var total = list.length;
  if (total === 0) return '';
  var counts = {};
  var order = [];
  for (var i = 0; i < list.length; i++) {
    var n = shortToolName(list[i]);
    if (!Object.prototype.hasOwnProperty.call(counts, n)) { counts[n] = 0; order.push(n); }
    counts[n] += 1;
  }
  var parts = [];
  for (var j = 0; j < order.length && j < 3; j++) {
    var name = order[j];
    parts.push(counts[name] > 1 ? name + ' ×' + counts[name] : name);
  }
  var tail = order.length > 3 ? ' 等' : '';
  return '🔧 执行过程（' + total + ' 个工具：' + parts.join('、') + tail + '）';
}

/**
 * Compute current-turn progress from snapshot messages + live SSE tool map.
 * Snapshot toolCalls/toolResults are the source of truth (live map gets reset
 * on every snapshot SSE event); live tools only fill in brand-new calls not
 * yet flushed into the snapshot.
 */
function computeTurnProgress(messages, liveTools, now) {
  var msgs = Array.isArray(messages) ? messages : [];
  var ts = typeof now === 'number' ? now : Date.now();
  var uIdx = -1;
  for (var i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === 'user') { uIdx = i; break; }
  }
  var startAt = uIdx >= 0 && msgs[uIdx].timestamp ? msgs[uIdx].timestamp
    : (msgs.length && msgs[msgs.length - 1].timestamp ? msgs[msgs.length - 1].timestamp : ts);

  var knownCallIds = {};
  var doneIds = {};
  var totalTools = 0;
  var noTextTools = 0;
  var activeToolName = '';
  var sinceLastText = 0;

  for (var k = 0; k < msgs.length; k++) {
    var m = msgs[k];
    if (!m || !m.toolResults) continue;
    for (var r = 0; r < m.toolResults.length; r++) {
      var tr = m.toolResults[r];
      if (tr && tr.toolCallId) doneIds[tr.toolCallId] = true;
    }
  }

  for (var j = Math.max(0, uIdx + 1); j < msgs.length; j++) {
    var msg = msgs[j];
    if (!msg || msg.role !== 'assistant') continue;
    if (msg.content && String(msg.content).trim()) {
      sinceLastText = 0;
    }
    var calls = Array.isArray(msg.toolCalls) ? msg.toolCalls : [];
    for (var c = 0; c < calls.length; c++) {
      var call = calls[c];
      if (!call) continue;
      totalTools += 1;
      sinceLastText += 1;
      if (call.id) knownCallIds[call.id] = true;
    }
  }
  noTextTools = sinceLastText;

  // Last pending tool call from snapshot (after uIdx), scanning backwards.
  for (var b = msgs.length - 1; b > uIdx && !activeToolName; b--) {
    var bm = msgs[b];
    if (!bm || bm.role !== 'assistant' || !Array.isArray(bm.toolCalls)) continue;
    for (var x = bm.toolCalls.length - 1; x >= 0; x--) {
      var tc = bm.toolCalls[x];
      if (!tc) continue;
      if (tc.id && doneIds[tc.id]) continue;
      // toolResults may only carry toolCallId; calls without id match if all are done.
      activeToolName = tc.name || '?';
      break;
    }
  }

  // Live SSE tools not yet present in snapshot: pick the last unfinished one.
  if (liveTools && typeof liveTools === 'object') {
    var keys = Object.keys(liveTools);
    var livePending = '';
    var liveNewCount = 0;
    for (var y = 0; y < keys.length; y++) {
      var lk = keys[y];
      var lt = liveTools[lk];
      if (!lt || lt.done) continue;
      if (lk && knownCallIds[lk]) continue;
      livePending = lt.name || '?';
      liveNewCount += 1;
    }
    if (!activeToolName && livePending) activeToolName = livePending;
    totalTools += liveNewCount;
    if (liveNewCount > 0 && !msgs.length) noTextTools += liveNewCount;
  }

  return {
    turnStartAt: startAt,
    totalTools: totalTools,
    noTextTools: noTextTools,
    activeToolName: activeToolName,
    elapsedMs: Math.max(0, ts - startAt),
  };
}

function buildProgressView(progress) {
  var p = progress || {};
  var elapsed = formatElapsed(p.elapsedMs || 0);
  var total = Number(p.totalTools) || 0;
  var main = p.activeToolName
    ? '正在执行 ' + shortToolName(p.activeToolName) + ' · 已用 ' + elapsed + ' · 本轮 ' + total + ' 个工具'
    : '模型思考 / 生成中 · 已用 ' + elapsed + ' · 本轮 ' + total + ' 个工具';
  var sub = '';
  if ((Number(p.noTextTools) || 0) >= 12) {
    sub = '已连续 ' + p.noTextTools + ' 个工具未输出正文（仍在推进中），需要纠偏可点下方「⚡ 插队」';
  }
  return { main: main, sub: sub };
}

module.exports = {
  shortToolName,
  formatElapsed,
  buildToolsGroupSummary,
  computeTurnProgress,
  buildProgressView,
};
