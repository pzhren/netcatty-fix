'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shortToolName, formatElapsed, buildToolsGroupSummary, computeTurnProgress, buildProgressView,
} = require('./monitorTurnProgress.cjs');

test('shortToolName strips mcp server prefix and formatElapsed formats durations', () => {
  assert.equal(shortToolName('mcp__netcatty-remote-hosts__terminal_execute'), 'terminal_execute');
  assert.equal(shortToolName('Bash'), 'Bash');
  assert.equal(formatElapsed(37_000), '37s');
  assert.equal(formatElapsed(252_000), '4m12s');
  assert.equal(formatElapsed(3_720_000), '1h2m');
});

test('buildToolsGroupSummary dedups short names with counts, max 3 labels', () => {
  const names = [
    'mcp__netcatty-remote-hosts__terminal_execute',
    'mcp__netcatty-remote-hosts__terminal_execute',
    'Bash', 'Read', 'mcp__srv__sftp_write_file', 'Glob',
  ];
  assert.equal(buildToolsGroupSummary(names), '🔧 执行过程（6 个工具：terminal_execute ×2、Bash、Read 等）');
});

test('computeTurnProgress uses toolResults pairing for active tool and since-text count', () => {
  const base = 1_000_000;
  const msgs = [
    { role: 'user', content: '干活', timestamp: base },
    { role: 'assistant', content: '好的我先看看', timestamp: base + 1000 },
    { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'mcp__s__grep' }], timestamp: base + 2000 },
    { role: 'tool', content: '', toolCallId: 't1', toolResults: [{ toolCallId: 't1', content: 'ok' }], timestamp: base + 3000 },
    { role: 'assistant', content: '', toolCalls: [{ id: 't2', name: 'mcp__s__terminal_execute' }], timestamp: base + 10_000 },
    { role: 'tool', content: '', toolCallId: 't2', toolResults: [{ toolCallId: 't2', content: '...' }], timestamp: base + 12_000 },
    { role: 'assistant', content: '', toolCalls: [{ id: 't3', name: 'mcp__netcatty-remote-hosts__sftp_write_file' }], timestamp: base + 15_000 },
  ];
  const now = base + 20_000;
  const p = computeTurnProgress(msgs, { t3: { name: 'mcp__netcatty-remote-hosts__sftp_write_file', done: false } }, now);
  assert.equal(p.turnStartAt, base);
  assert.equal(p.elapsedMs, 20_000);
  assert.equal(p.totalTools, 3);
  assert.equal(p.noTextTools, 3);
  assert.equal(p.activeToolName, 'mcp__netcatty-remote-hosts__sftp_write_file');
  const v = buildProgressView(p);
  assert.equal(v.main, '正在执行 sftp_write_file · 已用 20s · 本轮 3 个工具');
  assert.equal(v.sub, '');

  // 12+ tools without body text triggers warning subline.
  const many = [{ role: 'user', content: 'x', timestamp: base }];
  for (let i = 0; i < 15; i++) many.push({ role: 'assistant', content: '', toolCalls: [{ id: 'c' + i, name: 'Bash' }], timestamp: base + i * 1000 });
  const p2 = computeTurnProgress(many, {}, base + 20_000);
  assert.equal(p2.noTextTools, 15);
  assert.equal(p2.activeToolName, 'Bash'); // none paired with toolResults -> last call still in flight
  assert.ok(buildProgressView(p2).sub.includes('已连续 15 个工具未输出正文'));
});

test('computeTurnProgress resets noTextTools after assistant prose and handles thinking state', () => {
  const base = 5_000_000;
  const msgs = [
    { role: 'user', content: '继续', timestamp: base },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'Read' }], timestamp: base + 1000 },
    { role: 'tool', toolResults: [{ toolCallId: 'a' }] },
    { role: 'assistant', content: '找到原因了，现在修改', timestamp: base + 2000 },
    { role: 'assistant', content: '', toolCalls: [{ id: 'b', name: 'Bash' }], timestamp: base + 3000 },
    { role: 'tool', toolResults: [{ toolCallId: 'b' }] },
  ];
  const p = computeTurnProgress(msgs, {}, base + 40_000);
  assert.equal(p.noTextTools, 1);
  assert.equal(p.activeToolName, '', 'all paired tool results done -> thinking state');
  assert.equal(buildProgressView(p).main, '模型思考 / 生成中 · 已用 40s · 本轮 2 个工具');
});

test('pure helpers stringify cleanly for browser injection (self-contained)', () => {
  for (const fn of [shortToolName, formatElapsed, buildToolsGroupSummary, computeTurnProgress, buildProgressView]) {
    assert.doesNotThrow(() => new Function(`return (${fn.toString()});`)());
  }
});
