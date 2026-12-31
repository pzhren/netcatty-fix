import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNextStepSuggestions } from './nextStepSuggestions';

test('returns empty for very short or blank replies', () => {
  assert.deepEqual(buildNextStepSuggestions({ replyText: '' }), []);
  assert.deepEqual(buildNextStepSuggestions({ replyText: '好的。' }), []);
});

test('extracts explicit next-step bullets from the reply', () => {
  const reply = [
    '已经改好了，dev 验证通过。',
    '',
    '下一步你可以：',
    '- 装机吧，把真机测试也跑一遍',
    '- 把这次改动整理成一份更新说明',
    '- 检查一下还有没有遗漏的边界情况',
  ].join('\n');
  const out = buildNextStepSuggestions({ replyText: reply });
  assert.deepEqual(out, [
    '装机吧，把真机测试也跑一遍',
    '把这次改动整理成一份更新说明',
    '检查一下还有没有遗漏的边界情况',
  ]);
});

test('fills remaining slots with context-aware fallbacks up to 3', () => {
  const reply = '已经修改了侧边栏组件，并补充了测试脚本。';
  const out = buildNextStepSuggestions({ replyText: reply });
  assert.equal(out.length, 3);
  assert.ok(out.some((s) => s.includes('测试')) || out.some((s) => s.includes('更新说明')));
});

test('regression: never picks result summary bullets over real 下一步建议 section', () => {
  const reply = [
    '**一句话总结**',
    '物理与任务目标：完全成功 ✅，耗时 47.0%。',
    '',
    '**下一步建议**：',
    '1. 录制文件都已完整落盘，如果主人想看这次过程视频，现在可以随时启动上游离线渲染器渲染 MP4。',
    '2. 接下来正式推进我们自己的研究主线 T1.4 → T2.1。',
  ].join('\n');
  const out = buildNextStepSuggestions({ replyText: reply });
  for (const item of out) {
    assert.ok(!item.includes('完全成功'), `must not surface result tag: ${item}`);
    assert.ok(!item.includes('✅'), `must not surface emoji status tag: ${item}`);
  }
  assert.ok(out.some((s) => s.includes('渲染 MP4') || s.includes('离线渲染器')));
  assert.ok(out.some((s) => s.includes('T1.4')));
});

test('strips markdown and never returns duplicates or questions', () => {
  const reply = '修复了 **报错** 的问题，代码已更新。下一步：继续排查还有没有类似的问题。';
  const out = buildNextStepSuggestions({ replyText: reply, userText: '报错修一下' });
  assert.equal(out.length, 3);
  assert.equal(new Set(out).size, 3);
  for (const s of out) {
    assert.ok(!s.includes('**') && !s.includes('`'));
    assert.ok(!s.includes('?') && !s.includes('？'));
    assert.ok(s.length <= 30);
  }
});

test('regression: rejects completion report mentioning 下一步 and subject-less adverbial fragments', () => {
  const reply = [
    '主人，下一步计划已执行完，校验全部通过',
    '## 检查结果', '- pytest code/tests -q：36 passed',
    '## 项目进度', '40.2%（20.5 / 51），比上次 33.3% 上升',
    '## 下一步',
    '1. 写 Global RSI Scheduler 和 Local Coordination Agents 的模型骨架（T1.6、T4.2/T4.3），先用纯 CPU 跑通结构；',
    '2. 用场景生成器补 T2.2/T2.3/T2.5/T2.6 和 B1–B7 基线；',
    '3. RoboTalk 只装数据集侧做离线协商评估；MAGMA-Bench 建 Python 3.12 环境安装并下载数据集；',
  ].join('\n');
  const out = buildNextStepSuggestions({ replyText: reply });
  for (const s of out) {
    assert.ok(!s.includes('计划已执行完') && !s.includes('校验全部通过'), `must not include report: ${s}`);
    assert.notEqual(s, '先用纯 CPU 跑通结构', `must not emit subject-less tail fragment: ${s}`);
  }
});
