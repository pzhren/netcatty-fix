import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProcessRenderBlocks } from './chatProcessBlocks';

test('consecutive tool and thinking messages collapse into ONE process block without counting tools twice', () => {
  const msgs = [
    { id: 'u1', role: 'user', content: '开始任务' },
    { id: 'a1', role: 'assistant', content: '我先查看一下服务器状态', toolCalls: [{ id: 't1' }] },
    { id: 'r1', role: 'tool', toolResults: [{ toolCallId: 't1' }] },
    { id: 'a2', role: 'assistant', content: '', thinking: '分析一下输出', toolCalls: [{ id: 't2' }] },
    { id: 'r2', role: 'tool', toolResults: [{ toolCallId: 't2' }] },
    { id: 'a3', role: 'assistant', content: '已完成检查：服务器 CPU 正常，内存正常，磁盘空间充足，无需进一步处理。这是一条足够长的完整正文回复段落，应当保留在折叠组外。' },
  ];
  const blocks = buildProcessRenderBlocks(msgs);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, 'single');
  assert.equal(blocks[1].kind, 'process');
  assert.equal(blocks[1].messages.length, 4);
  assert.equal(blocks[1].toolCount, 2, 't1 and t2 counted once each despite appearing in toolCalls and toolResults');
  assert.deepEqual(blocks[1].indices, [1, 2, 3, 4]);
  assert.equal(blocks[2].kind, 'single');
});

test('user messages, errors and long replies break process groups; lone thinking is not double-wrapped', () => {
  const msgs = [
    { id: 'a1', role: 'assistant', content: '', thinking: '只想了一下' },
    { id: 'u1', role: 'user', content: '继续' },
    { id: 't1', role: 'tool', toolResults: [{ toolCallId: 'x1' }] },
    { id: 'err', role: 'assistant', content: '', errorInfo: { message: '失败' } },
  ];
  const blocks = buildProcessRenderBlocks(msgs);
  assert.deepEqual(blocks.map((b) => b.kind), ['single', 'single', 'single', 'single']);
  // x1 工具块紧跟 user 后仍是单块 process（toolCount>0 不拆回 single）
  assert.equal(blocks[2].toolCount, 1);
});

test('streaming active message is never pulled into a process block', () => {
  const msgs = [
    { id: 'r0', role: 'tool', toolResults: [{ toolCallId: 'x' }] },
    { id: 'live', role: 'assistant', content: '正在输出' },
  ];
  const blocks = buildProcessRenderBlocks(msgs, 'live');
  assert.deepEqual(blocks.map((b) => b.kind), ['single', 'single']);
});
