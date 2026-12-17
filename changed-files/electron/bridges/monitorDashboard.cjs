"use strict";

/**
 * monitorDashboard — the HTML page served by monitorServerBridge.
 *
 * Mobile-first, dependency-free (no CDN). Token is provided via ?token= or
 * asked once and cached in localStorage. Sessions come from
 * GET /api/sessions (snapshot pushed by the renderer).
 *
 * Resilience notes (mobile Safari is the hard case):
 *  - The current snapshot is INLINED into the HTML by the server, so the very
 *    first paint already has sessions even if every later request fails.
 *  - Polling never bails out on document.hidden (home-screen / bfcache-restored
 *    pages report hidden while visible) and rAF has a setTimeout fallback.
 *  - visibilitychange / pageshow / focus / online all trigger an immediate
 *    refresh; SSE is only an accelerator and reconnects after CLOSED.
 *  - Polling is single-flight with an 8s timeout. On flaky Tailscale / 5G a
 *    failed refresh keeps the inlined snapshot and says so plainly instead of
 *    claiming "连接失败" while real sessions are on screen.
 *  - Remote sends carry an idempotent clientId and retry; the server queues
 *    the command durably, so a lost response never means a lost message.
 *  - An always-visible diagnostic block + "重新拉取" button makes a broken
 *    connection self-diagnosable from a single screenshot.
 */

const BOOTSTRAP_MARK = "/*__MONITOR_BOOTSTRAP__*/null";

const MONITOR_DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Netcatty 监控</title>
<style>
  :root {
    --bg: #0f1115; --panel: #171a21; --panel2: #1d212b; --border: #2a2f3a;
    --text: #e6e8ee; --muted: #8b93a3; --accent: #4f8cff; --accent2: #7f77dd;
    --green: #4caf7d; --red: #e2564f; --amber: #d9992e;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    background: var(--bg); color: var(--text);
    font: 14px/1.55 -apple-system, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
    display: flex; flex-direction: column; overflow: hidden;
  }
  header {
    display: flex; align-items: center; gap: 10px; padding: 10px 14px;
    border-bottom: 1px solid var(--border); background: var(--panel); flex-shrink: 0;
  }
  header h1 { font-size: 15px; font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  header .sync { font-size: 11px; color: var(--muted); flex-shrink: 0; }
  .iconbtn {
    background: none; border: 1px solid var(--border); color: var(--muted);
    border-radius: 8px; width: 30px; height: 30px; font-size: 15px; cursor: pointer; flex-shrink: 0;
  }
  .iconbtn:active { background: var(--panel2); }
  #app { flex: 1; display: flex; min-height: 0; }
  #listPane { width: 100%; overflow-y: auto; -webkit-overflow-scrolling: touch; }
  #detailPane { display: none; width: 100%; flex-direction: column; min-height: 0; }
  body.show-detail #listPane { display: none; }
  body.show-detail #detailPane { display: flex; }
  @media (min-width: 720px) {
    #listPane { width: 300px; border-right: 1px solid var(--border); display: block !important; }
    #detailPane { width: auto; flex: 1; display: flex !important; }
    .backbtn { display: none !important; }
  }
  .sess {
    padding: 11px 14px; border-bottom: 1px solid var(--border); cursor: pointer;
  }
  .sess:active, .sess.sel { background: var(--panel2); }
  .sess .t { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 6px; }
  .sess .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green); flex-shrink: 0; }
  .sess .p { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
  .sess .time { color: var(--muted); font-size: 11px; margin-top: 2px; }
  .sess .time .meta { color: #7aa2c2; }
  .empty { padding: 22px 16px 30px; text-align: center; }
  .empty .msgline { font-size: 14px; color: var(--muted); }
  .empty .refresh {
    margin-top: 14px; background: var(--panel2); border: 1px solid var(--border);
    color: var(--text); border-radius: 9px; padding: 9px 18px; font: inherit; cursor: pointer;
  }
  .empty .refresh:active { background: var(--border); }
  .empty .diag {
    margin: 16px auto 0; max-width: 460px; text-align: left; font-size: 11px;
    line-height: 1.85; color: var(--muted); word-break: break-all;
    background: var(--panel2); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px;
  }
  .empty .diag b { color: var(--text); font-weight: 600; }
  .msg { padding: 8px 14px; }
  .bubble { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 8px 11px; }
  .msg.user .bubble { border-color: #2c4a76; }
  .msg .who { font-size: 11px; color: var(--muted); margin-bottom: 3px; display: flex; gap: 6px; align-items: center; }
  .msg.assistant .who .r { color: var(--accent); }
  .msg.user .who .r { color: var(--amber); }
  .content { word-break: break-word; white-space: normal; overflow-wrap: anywhere; }
  .content pre { background: #0c0e12; border: 1px solid var(--border); border-radius: 8px; padding: 8px; overflow-x: auto; margin: 6px 0; font-size: 12px; }
  .content code { background: #0c0e12; border-radius: 4px; padding: 1px 4px; font-size: 12px; }
  .content pre code { padding: 0; background: none; }
  .content a { color: var(--accent); }
  .err { border-color: var(--red) !important; background: rgba(226,86,79,.08); }
  .errtxt { color: var(--red); font-size: 12px; }
  .tools { margin-top: 6px; font-size: 11px; color: var(--muted); }
  .tools summary { cursor: pointer; }
  .streaming-note { color: var(--amber); font-size: 12px; padding: 2px 14px 6px; }
  .cursor { display: inline-block; width: 7px; height: 14px; background: var(--accent); animation: blink 1s infinite; vertical-align: text-bottom; border-radius: 2px; }
  @keyframes blink { 50% { opacity: 0; } }
  .livetag { color: var(--amber); font-size: 11px; }
  .toolrow { font-size: 11px; color: #3aa8b8; padding: 1px 0; }
  .toolrow.done { color: var(--muted); }
  .toolrow .out { color: var(--muted); }
  #composer {
    display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--border);
    background: var(--panel); flex-shrink: 0; padding-bottom: calc(10px + env(safe-area-inset-bottom));
  }
  #composer textarea {
    flex: 1; background: var(--panel2); border: 1px solid var(--border); color: var(--text);
    border-radius: 10px; padding: 8px 10px; font: inherit; resize: none; height: 40px; max-height: 120px; outline: none;
  }
  #composer button {
    background: var(--accent); color: #fff; border: none; border-radius: 10px;
    padding: 0 16px; font: inherit; cursor: pointer; flex-shrink: 0;
  }
  #composer button.stop { background: var(--red); display: none; }
  #composer button:disabled { opacity: .45; cursor: default; }
  .backbtn {
    display: inline-flex; background: none; border: none; color: var(--accent);
    font-size: 14px; cursor: pointer; padding: 8px 2px 4px;
  }
  #settings {
    position: fixed; inset: 0; background: rgba(0,0,0,.55); display: none;
    align-items: flex-end; justify-content: center; z-index: 50;
  }
  #settings.open { display: flex; }
  #settings .sheet {
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px 16px 0 0;
    width: 100%; max-width: 480px; max-height: 82vh; overflow-y: auto; padding: 18px 18px calc(18px + env(safe-area-inset-bottom));
  }
  #settings h2 { font-size: 15px; margin-bottom: 14px; }
  #settings label { display: block; font-size: 12px; color: var(--muted); margin: 12px 0 4px; }
  #settings input[type=text], #settings input[type=number] {
    width: 100%; background: var(--panel2); border: 1px solid var(--border); color: var(--text);
    border-radius: 8px; padding: 8px 10px; font: inherit; outline: none;
  }
  #settings .chk { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 13px; }
  #settings .btnrow { display: flex; gap: 10px; margin-top: 16px; }
  #settings .btnrow button { flex: 1; padding: 9px; border-radius: 10px; border: 1px solid var(--border); background: var(--panel2); color: var(--text); font: inherit; cursor: pointer; }
  #settings .btnrow button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  #settings .urlbox { margin-top: 12px; font-size: 11px; color: var(--muted); word-break: break-all; background: var(--panel2); border-radius: 8px; padding: 8px; }
  #authMask { position: fixed; inset: 0; background: var(--bg); z-index: 99; display: none; align-items: center; justify-content: center; padding: 20px; }
  #authMask .box { max-width: 380px; width: 100%; }
  #authMask input { width: 100%; background: var(--panel2); border: 1px solid var(--border); color: var(--text); border-radius: 10px; padding: 10px; font: inherit; outline: none; }
  #authMask button { width: 100%; margin-top: 10px; background: var(--accent); border: none; color: #fff; border-radius: 10px; padding: 10px; font: inherit; cursor: pointer; }
  #toast {
    position: fixed; bottom: 76px; left: 50%; transform: translateX(-50%);
    background: var(--panel2); border: 1px solid var(--border); color: var(--text);
    border-radius: 10px; padding: 8px 14px; font-size: 13px; display: none; z-index: 60; max-width: 80vw;
  }
</style>
</head>
<body>
<header>
  <button class="iconbtn backbtn" id="backBtn" title="返回">←</button>
  <h1 id="title">Netcatty 监控</h1>
  <span class="sync" id="syncInfo"></span>
  <button class="iconbtn" id="settingsBtn" title="设置">⚙</button>
</header>
<div id="app">
  <div id="listPane"></div>
  <div id="detailPane">
    <div id="msgs" style="flex:1; overflow-y:auto; -webkit-overflow-scrolling:touch;"></div>

    <div id="composer">
      <textarea id="input" placeholder="输入指令发给该会话…"></textarea>
      <button id="stopBtn" class="stop" title="停止流式">停止</button>
      <button id="sendBtn">发送</button>
    </div>
  </div>
</div>
<div id="settings">
  <div class="sheet">
    <h2>监控设置</h2>
    <label>服务端口</label>
    <input type="number" id="cfgPort">
    <div class="urlbox" id="cfgUrls"></div>
    <div class="urlbox" id="cfgDiag"></div>
    <div class="btnrow">
      <button id="cfgCancel">取消</button>
      <button id="cfgSave" class="primary">保存</button>
    </div>
  </div>
</div>
<div id="authMask">
  <div class="box">
    <h2 style="font-size:15px;margin-bottom:10px">输入访问令牌</h2>
    <p style="font-size:12px;color:var(--muted);margin-bottom:10px">令牌显示在 Netcatty 应用 AI 面板顶栏的「手机监控」弹窗里。</p>
    <input type="text" id="tokenInput" placeholder="访问令牌 token">
    <button id="tokenBtn">进入</button>
  </div>
</div>
<div id="toast"></div>
<script>
(function () {
  'use strict';
  var BUILD = 'v5';
  // Replaced by the server with the current snapshot JSON. Keeping the literal
  // null here means the page still parses when served straight from source.
  var BOOTSTRAP = /*__MONITOR_BOOTSTRAP__*/null;
  var TOKEN_KEY = 'netcatty_monitor_token';
  var qs = new URLSearchParams(location.search);
  var token = qs.get('token') || '';
  try { token = token || localStorage.getItem(TOKEN_KEY) || ''; } catch (err) {}
  if (qs.get('token')) {
    token = qs.get('token');
    try { localStorage.setItem(TOKEN_KEY, token); } catch (err) {}
    // Keep ?token= in the URL on purpose: the server authenticates only via
    // the query string, so stripping it makes a refresh / home-screen launch
    // fail with 403. The copy above is just a convenience fallback.
  }
  var bootSessions = BOOTSTRAP && Array.isArray(BOOTSTRAP.sessions) ? BOOTSTRAP.sessions : [];
  var state = {
    sessions: bootSessions,
    streamingIds: BOOTSTRAP && Array.isArray(BOOTSTRAP.streamingIds) ? BOOTSTRAP.streamingIds : [],
    selectedId: null, timer: null, sending: false,
    polls: 0, lastStatus: 0, lastError: '', lastSavedAt: BOOTSTRAP ? BOOTSTRAP.savedAt || null : null,
    bootCount: BOOTSTRAP ? bootSessions.length : -1, sseState: '未连接',
    polling: false, lastSseErrorAt: 0, lastSyncFailed: false, pendingSends: 0
  };
  var live = {};      // chatSessionId -> in-flight turn buffer (streaming deltas)
  var sse = null;     // EventSource
  var renderQueued = false;

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    var run = function () {
      if (!renderQueued) return;
      renderQueued = false;
      renderAll();
    };
    // iOS Safari freezes requestAnimationFrame for hidden / bfcache-restored
    // pages. A timer guarantees the paint still happens.
    setTimeout(run, 30);
    try { requestAnimationFrame(run); } catch (err) { run(); }
  }

  function startSse() {
    if (sse) return;
    try {
      sse = new EventSource('/api/stream?token=' + encodeURIComponent(token));
    } catch (err) { state.sseState = '不支持'; return; }
    state.sseState = '连接中';
    // SSE only accelerates updates; poll() below stays the reliable fallback.
    sse.onopen = function () { state.sseState = '已连接'; poll(); };
    sse.onerror = function () {
      state.sseState = '重连中';
      // A dead VPN link fires onerror in a tight loop; don't pile up polls.
      var now = Date.now();
      if (now - state.lastSseErrorAt > 1200) { state.lastSseErrorAt = now; poll(); }
    };
    sse.onmessage = function (ev) {
      var data;
      try { data = JSON.parse(ev.data); } catch (err) { return; }
      if (data.type === 'snapshot') {
        live = {};
        state.sessions = data.sessions || [];
        state.streamingIds = data.streamingIds || [];
        state.lastSavedAt = data.savedAt || null;
        state.lastStatus = 200;
        state.lastError = '';
        document.getElementById('syncInfo').textContent = (data.savedAt ? '同步于 ' + fmtTime(data.savedAt) : '等待快照') + ' · ' + BUILD;
        queueRender();
      } else if (data.type === 'live' && data.chatSessionId) {
        mergeLive(data.chatSessionId, data.event);
      }
    };
  }

  function mergeLive(sessionId, e) {
    if (!e || !e.type) return;
    if (!live[sessionId]) live[sessionId] = { text: '', reasoning: '', tools: {}, ended: false, statusText: '' };
    var lv = live[sessionId];
    if (e.type === 'text-delta') { lv.text += (e.textDelta || ''); queueRender(); }
    else if (e.type === 'reasoning-delta') { lv.reasoning += (e.delta || ''); queueRender(); }
    else if (e.type === 'tool-call') { lv.tools[e.toolCallId || e.toolName] = { name: e.toolName || '?', args: String(typeof e.args === 'string' ? e.args : JSON.stringify(e.args || {})).slice(0, 160), done: false }; queueRender(); }
    else if (e.type === 'tool-result') { var t = lv.tools[e.toolCallId]; if (t) { t.done = true; t.out = String(e.output || '').slice(0, 300); } queueRender(); }
    else if (e.type === 'status') { lv.statusText = e.message || ''; queueRender(); }
    else if (e.type === 'done' || e.type === 'error') { lv.ended = true; if (e.type === 'error') lv.err = e.error || ''; queueRender(); }
  }

  function liveToolsHtml(lv) {
    var out = '';
    for (var id in lv.tools) {
      var t = lv.tools[id];
      out += '<div class="toolrow' + (t.done ? ' done' : '') + '">' + (t.done ? '✓' : '⏳') + ' ' + esc(t.name)
        + (t.args ? ' <span class="out">' + esc(t.args) + '</span>' : '') + '</div>';
    }
    return out;
  }

  function api(path, opts) {
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    return fetch(path + sep + 'token=' + encodeURIComponent(token), opts);
  }
  function toast(msg, isErr) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.style.display = 'block';
    el.style.borderColor = isErr ? 'var(--red)' : 'var(--border)';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.display = 'none'; }, 2600);
  }
  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function md(src) {
    var text = esc(src);
    var parts = text.split(/\`\`\`/);
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) { out += '<pre><code>' + parts[i].replace(/^\\w*\\n/, '') + '</code></pre>'; continue; }
      var seg = parts[i];
      seg = seg.replace(/\`([^\`\\n]+)\`/g, '<code>$1</code>');
      seg = seg.replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<b>$1</b>');
      seg = seg.replace(/(https?:\\/\\/[^\\s<]+)/g, '<a href="$1" target="_blank">$1</a>');
      seg = seg.replace(/^#### (.*)$/gm, '<b>$1</b>').replace(/^### (.*)$/gm, '<b>$1</b>').replace(/^## (.*)$/gm, '<b>$1</b>').replace(/^# (.*)$/gm, '<b>$1</b>');
      out += seg.replace(/\\n/g, '<br>');
    }
    return out;
  }
  function fmtTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var now = Date.now();
    var diff = now - ts;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function lastPreview(sess) {
    var msgs = sess.messages || [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      if (m.role === 'user' && m.content) return m.content.slice(0, 60);
      if (m.role === 'assistant' && m.content) return m.content.slice(0, 60);
      if (m.errorInfo) return '[出错] ' + (m.errorInfo.message || '').slice(0, 50);
    }
    return '(空)';
  }
  function isStreaming(id) { return state.streamingIds.indexOf(id) >= 0; }

  function diagLines() {
    return [
      '<b>诊断 ' + BUILD + '</b> · 首屏会话 ' + (state.bootCount < 0 ? '未注入' : state.bootCount) + ' · 当前 ' + state.sessions.length,
      '轮询 ' + state.polls + ' 次 · HTTP ' + (state.lastStatus || '—') + ' · ' + (state.lastSyncFailed ? '刷新失败' : '正常') + ' · 错误：' + (state.lastError || '无'),
      '令牌 ' + (token ? '✓ 已读取' : '✗ 缺失') + ' · 页面 ' + (document.hidden ? '隐藏' : '可见') + ' · SSE ' + state.sseState,
      '快照 ' + (state.lastSavedAt ? fmtTime(state.lastSavedAt) : '无') + ' · 待执行指令 ' + state.pendingSends + ' · 点「重新拉取」可强制重试'
    ];
  }
  function diagHtml() {
    return '<div class="diag">' + diagLines().join('<br>') + '</div>';
  }

  function renderList() {
    var pane = document.getElementById('listPane');
    var html = '';
    var sorted = state.sessions.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    for (var i = 0; i < sorted.length; i++) {
      var s = sorted[i];
      // Session context line: agent / model / server, so the phone list can
      // tell multi-host, multi-agent work apart at a glance.
      var m = s.meta || {};
      var metaParts = [m.agentName, m.model, m.host].filter(function (v) { return !!v; });
      html += '<div class="sess' + (s.id === state.selectedId ? ' sel' : '') + '" data-id="' + esc(s.id) + '">'
        + '<div class="t">' + (isStreaming(s.id) ? '<span class="dot"></span>' : '') + esc(s.title || '未命名会话') + '</div>'
        + '<div class="p">' + esc(lastPreview(s)) + '</div>'
        + '<div class="time">' + fmtTime(s.updatedAt)
        + (metaParts.length ? '<span class="meta"> · ' + esc(metaParts.join(' · ')) + '</span>' : '')
        + '</div></div>';
    }
    pane.innerHTML = html || ('<div class="empty">'
      + '<div class="msgline">还没有会话快照，等桌面端推送…</div>'
      + '<button class="refresh" id="refreshBtn" type="button">🔄 重新拉取</button>'
      + diagHtml() + '</div>');
    pane.querySelectorAll('.sess').forEach(function (el) {
      el.addEventListener('click', function () { selectSession(el.getAttribute('data-id')); });
    });
    var refresh = document.getElementById('refreshBtn');
    if (refresh) refresh.addEventListener('click', function () { poll(); if (!sse) startSse(); });
  }

  function renderDetail() {
    var sess = null;
    for (var i = 0; i < state.sessions.length; i++) {
      if (state.sessions[i].id === state.selectedId) { sess = state.sessions[i]; break; }
    }
    var titleEl = document.getElementById('title');
    var box = document.getElementById('msgs');
    var stopBtn = document.getElementById('stopBtn');
    var sendBtn = document.getElementById('sendBtn');
    if (!sess) {
      titleEl.textContent = 'Netcatty 监控';
      box.innerHTML = '<div style="padding:20px;color:var(--muted);text-align:center">选择左侧会话查看</div>';
      stopBtn.style.display = 'none'; sendBtn.disabled = true;
      return;
    }
    titleEl.textContent = sess.title || '未命名会话';
    var dm = sess.meta || {};
    var dMeta = [dm.agentName, dm.model, dm.host].filter(function (v) { return !!v; }).join(' · ');
    titleEl.textContent = dMeta ? titleEl.textContent + ' (' + dMeta + ')' : titleEl.textContent;
    sendBtn.disabled = false;
    var streaming = isStreaming(sess.id);
    stopBtn.style.display = streaming ? 'block' : 'none';
    var lv = live[sess.id];
    // While a turn is in flight the renderer snapshot already contains a
    // partially-filled trailing assistant message; drop it and render the
    // live SSE buffer instead, otherwise the same text would show twice.
    var msgs = sess.messages || [];
    var hideTrailing = lv && streaming && msgs.length > 0 && msgs[msgs.length - 1].role === 'assistant';
    var html = streaming ? '<div class="streaming-note">● 正在流式回复…</div>' : '';
    for (var j = 0; j < msgs.length; j++) {
      if (hideTrailing && j === msgs.length - 1) continue;
      var m = msgs[j];
      var who = m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI' : m.role;
      var modelTag = m.model ? ' · ' + esc(m.model) : '';
      var body = '';
      if (m.errorInfo) {
        body += '<div class="errtxt">出错：' + esc(m.errorInfo.message || '') + (m.errorInfo.type ? ' (' + esc(m.errorInfo.type) + ')' : '') + '</div>';
      }
      if (m.statusText) body += '<div style="color:var(--amber);font-size:12px">' + esc(m.statusText) + '</div>';
      if (m.content) body += '<div class="content">' + md(m.content) + '</div>';
      if (m.toolCalls && m.toolCalls.length) {
        body += '<details class="tools"><summary>工具调用 ×' + m.toolCalls.length + '</summary>';
        for (var k = 0; k < m.toolCalls.length; k++) {
          var tc = m.toolCalls[k] || {};
          body += '<div style="margin-top:4px">· ' + esc(tc.toolName || tc.name || '?') + '</div>';
        }
        body += '</details>';
      }
      if (!body) body = '<div style="color:var(--muted);font-size:12px">(空)</div>';
      html += '<div class="msg ' + esc(m.role) + '">'
        + '<div class="who"><span class="r">' + esc(who) + '</span>' + modelTag + '<span style="margin-left:auto">' + fmtTime(m.timestamp) + '</span></div>'
        + '<div class="bubble' + (m.errorInfo ? ' err' : '') + '">' + body + '</div></div>';
    }
    if (hideTrailing) {
      var lvBody = '';
      if (lv.statusText) lvBody += '<div style="color:var(--amber);font-size:12px">' + esc(lv.statusText) + '</div>';
      if (lv.text || lv.reasoning) lvBody += '<div class="content">' + md(lv.text || lv.reasoning) + (lv.ended ? '' : '<span class="cursor"></span>') + '</div>';
      if (lv.err) lvBody += '<div class="errtxt">出错：' + esc(lv.err) + '</div>';
      var lvTools = liveToolsHtml(lv);
      if (lvTools) lvBody += '<div style="margin-top:4px">' + lvTools + '</div>';
      if (!lvBody) lvBody = '<div style="color:var(--muted);font-size:12px">等待输出…<span class="cursor"></span></div>';
      html += '<div class="msg assistant"><div class="who"><span class="r">AI</span>'
        + '<span class="livetag" style="margin-left:auto">' + (lv.ended ? '本轮结束，同步中…' : '● 实时流式') + '</span></div>'
        + '<div class="bubble">' + lvBody + '</div></div>';
    }
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = html;
    if (atBottom || streaming) box.scrollTop = box.scrollHeight;
  }

  function renderAll() { renderList(); renderDetail(); }

  function selectSession(id) {
    state.selectedId = id;
    document.body.classList.add('show-detail');
    renderAll();
  }

  async function poll() {
    // NEVER skip on visibility. iOS Safari reports document.hidden=true for
    // home-screen launches and bfcache restores, and freezes both timers and
    // rAF there; bailing out leaves a permanently empty shell even though the
    // server already has a snapshot.
    // Single-flight: overlapping refreshes on a flaky cellular Tailscale link
    // used to exhaust Safari's 6-connection budget and time out every request.
    if (state.polling) return;
    state.polling = true;
    state.polls += 1;
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timeout = ctl ? setTimeout(function () { try { ctl.abort(); } catch (err) {} }, 8000) : null;
    try {
      if (sse && sse.readyState === 2) { try { sse.close(); } catch (err) {} sse = null; startSse(); }
      var resp = await api('/api/sessions', ctl ? { signal: ctl.signal } : undefined);
      state.lastStatus = resp.status;
      if (resp.status === 403) { state.lastError = 'invalid token'; showAuth(); renderAll(); return; }
      var data = await resp.json();
      // A successful but empty response must not erase an inlined bootstrap
      // snapshot: only overwrite when the server actually has sessions.
      if (Array.isArray(data.sessions) && (data.sessions.length > 0 || state.sessions.length === 0)) {
        state.sessions = data.sessions;
      }
      state.streamingIds = data.streamingIds || [];
      state.lastSavedAt = data.savedAt || state.lastSavedAt;
      state.lastError = '';
      state.lastSyncFailed = false;
      document.getElementById('syncInfo').textContent = (data.savedAt
        ? '同步于 ' + fmtTime(data.savedAt) + ' · ' + state.sessions.length + ' 会话'
        : '等待快照') + ' · ' + BUILD;
      renderAll();
    } catch (err) {
      state.lastError = (err && err.message) || 'network error';
      state.lastSyncFailed = true;
      // With an inlined snapshot on screen this is a failed *refresh*, not a
      // dead connection. Say that, and show when the visible data came from.
      document.getElementById('syncInfo').textContent = state.sessions.length
        ? '刷新失败，重试中 · ' + (state.lastSavedAt ? '上次 ' + fmtTime(state.lastSavedAt) : '首屏数据') + ' · ' + BUILD
        : '连接失败，正在重试… · ' + BUILD;
      renderAll(); // never leave the list/detail panes empty
    } finally {
      if (timeout) clearTimeout(timeout);
      state.polling = false;
    }
  }

  function showAuth() {
    document.getElementById('authMask').style.display = 'flex';
  }

  async function sendText(text) {
    if (!text || !state.selectedId || state.sending) return false;
    state.sending = true;
    document.getElementById('sendBtn').disabled = true;
    // The server queues commands durably and deduplicates on clientId, so a
    // retried POST after a dropped Tailscale packet can never double-send.
    var clientId = 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    var ok = false, lastErr = '';
    for (var attempt = 0; attempt < 3 && !ok; attempt++) {
      if (attempt > 0) await new Promise(function (r) { setTimeout(r, attempt * 1200); });
      try {
        var resp = await api('/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: state.selectedId, text: text, clientId: clientId, source: 'phone' })
        });
        var data = await resp.json().catch(function () { return {}; });
        if (resp.ok && data.ok) {
          ok = true;
          toast(data.deduped ? '已发送（重复请求已忽略）' : '已发送，桌面端将自动接管…');
        } else {
          lastErr = (data && data.error) || resp.status;
        }
      } catch (err) {
        lastErr = (err && err.message) || 'network error';
      }
    }
    if (!ok) toast('发送失败：' + lastErr + '（内容已保留，稍后重试）', true);
    state.sending = false;
    document.getElementById('sendBtn').disabled = false;
    return ok;
  }

  async function send() {
    var input = document.getElementById('input');
    var text = input.value.trim();
    if (!text) return;
    var ok = await sendText(text);
    // Keep the draft on failure: the user can simply tap 发送 again.
    if (ok && text === input.value.trim()) { input.value = ''; input.style.height = '40px'; }
  }

  async function stopStream() {
    if (!state.selectedId) return;
    try {
      await api('/api/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: state.selectedId })
      });
      toast('已请求停止');
    } catch (err) { toast('停止失败：' + err.message, true); }
  }

  async function openSettings() {
    document.getElementById('cfgDiag').textContent = diagLines().map(function (line) {
      return line.replace(/<[^>]+>/g, '');
    }).join('\\n');
    try {
      var cfgResp = await api('/api/config');
      if (cfgResp.status === 403) { showAuth(); return; }
      var cfg = await cfgResp.json();
      var stResp = await api('/api/status');
      var st = await stResp.json();
      state.pendingSends = Number(st.pendingSends) || 0;
      document.getElementById('cfgPort').value = cfg.port || 8787;
      document.getElementById('cfgUrls').textContent = st.urls && st.urls.length
        ? '监控地址（同局域网可访问）：\\n' + st.urls.join('\\n')
        : '未检测到局域网地址，可尝试 Tailscale IP：http://<ts-ip>:' + st.port + '/?token=' + st.token;
      document.getElementById('settings').classList.add('open');
    } catch (err) { toast('读取配置失败：' + err.message, true); }
  }

  async function saveSettings() {
    try {
      var resp = await api('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          port: Number(document.getElementById('cfgPort').value) || 8787,
        })
      });
      var data = await resp.json().catch(function () { return {}; });
      if (resp.ok && data.ok) { toast('已保存'); document.getElementById('settings').classList.remove('open'); }
      else toast('保存失败：' + (data.error || resp.status), true);
    } catch (err) { toast('保存失败：' + err.message, true); }
  }

  function handleHash() {
    var m = location.hash.match(/^#\\/s\\/(.+)$/);
    if (m) { selectSession(decodeURIComponent(m[1])); }
  }

  function resume() {
    poll();
    if (!sse) startSse();
  }

  document.getElementById('backBtn').addEventListener('click', function () {
    document.body.classList.remove('show-detail');
  });
  document.getElementById('sendBtn').addEventListener('click', send);
  document.getElementById('stopBtn').addEventListener('click', stopStream);
  document.getElementById('settingsBtn').addEventListener('click', openSettings);
  document.getElementById('cfgCancel').addEventListener('click', function () {
    document.getElementById('settings').classList.remove('open');
  });
  document.getElementById('cfgSave').addEventListener('click', saveSettings);
  document.getElementById('tokenBtn').addEventListener('click', function () {
    var v = document.getElementById('tokenInput').value.trim();
    if (!v) return;
    token = v;
    try { localStorage.setItem(TOKEN_KEY, v); } catch (err) {}
    document.getElementById('authMask').style.display = 'none';
    if (sse) { try { sse.close(); } catch (err) {} sse = null; }
    startSse();
    poll();
  });
  document.getElementById('input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  window.addEventListener('hashchange', handleHash);
  window.addEventListener('pageshow', resume);   // iOS bfcache restore
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
  if (document.addEventListener) {
    document.addEventListener('visibilitychange', function () { if (!document.hidden) resume(); });
  }

  if (!token) { showAuth(); }
  document.getElementById('syncInfo').textContent = (state.sessions.length
    ? '首屏 ' + state.sessions.length + ' 会话'
    : '等待快照') + ' · ' + BUILD;
  renderAll(); // paint immediately, using the inlined snapshot when present
  handleHash();
  poll();
  startSse();
  state.timer = setInterval(poll, 2500);
})();
</script>
</body>
</html>`;

/**
 * Build the served HTML with the current main-process snapshot inlined.
 * Escaping `<` as \\u003c prevents a `</script>` inside a chat message from
 * breaking out of the inline script tag.
 */
function renderMonitorDashboardHtml(snapshot) {
  let json = "null";
  try {
    if (snapshot && Array.isArray(snapshot.sessions)) {
      json = JSON.stringify({
        savedAt: snapshot.savedAt || null,
        streamingIds: Array.isArray(snapshot.streamingIds) ? snapshot.streamingIds : [],
        sessions: snapshot.sessions,
      })
        .replace(/</g, "\\u003c")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
    }
  } catch {
    json = "null";
  }
  return MONITOR_DASHBOARD_HTML.replace(BOOTSTRAP_MARK, () => json);
}

module.exports = { MONITOR_DASHBOARD_HTML, renderMonitorDashboardHtml };
