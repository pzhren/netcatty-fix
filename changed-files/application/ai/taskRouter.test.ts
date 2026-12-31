import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTaskMode,
  parseAgentMention,
  getAgentMentionLabel,
  resolveAgentMentionToken,
  splitAgentMentionSegments,
  normalizeAgentMentionText,
  findAgentMentionTokenAtCaret,
  splitMentionSegments,
  findFileMentionTokenAtCaret,
  resolveFileMentionPaths,
  moveCaretAcrossMention,
} from './taskRouter';

test('simple single-shot asks route to 监管模式', () => {
  assert.equal(classifyTaskMode('这个报错是什么意思').mode, 'auto');
  assert.equal(classifyTaskMode('帮我看下磁盘占用').mode, 'auto');
  assert.equal(classifyTaskMode('').mode, 'auto');
});

test('parallel decomposable tasks route to 协作模式', () => {
  assert.equal(classifyTaskMode('同时对三台服务器执行安全审计').mode, 'collab');
  assert.equal(classifyTaskMode('分别对 A、B、C 三个项目跑 lint 和单测').mode, 'collab');
  assert.equal(classifyTaskMode('Run the tests on all hosts in parallel').mode, 'collab');
});

test('sequential long tasks route to 自主模式', () => {
  assert.equal(classifyTaskMode('先编译项目，然后部署到测试机，之后再跑冒烟测试').mode, 'supervisor');
  assert.equal(classifyTaskMode('依次检查每个节点的日志并汇总成报告').mode, 'supervisor');
  assert.equal(classifyTaskMode('Build the image, then deploy it, then verify the endpoint').mode, 'supervisor');
});

test('long multi-clause briefs lean sequential', () => {
  const long =
    '调研当前项目的依赖结构，找出循环依赖，给出重构方案，评估风险，整理成文档发给团队。';
  assert.equal(classifyTaskMode(long).mode, 'supervisor');
});

test('短寒暄与短问句不得被判为自主模式（2026-12-10 修复）', () => {
  // 三句日常闲聊只有 12 字，却因按标点切出 3 段曾被误路由到自主模式。
  assert.equal(classifyTaskMode('在吗？今天几号？天气如何').mode, 'auto');
  assert.equal(classifyTaskMode('你好，在吗，谢谢').mode, 'auto');
  assert.equal(classifyTaskMode('你好，在吗，今天几号，天气如何').mode, 'auto');
  assert.equal(classifyTaskMode('今天几号？天气如何').mode, 'auto');
  assert.equal(classifyTaskMode('A，B，C').mode, 'auto');
});

test('parallel wins over sequential when both appear', () => {
  assert.equal(classifyTaskMode('同时给三台机器跑巡检，然后汇总结果').mode, 'collab');
});

const AGENTS = [
  { id: 'catty', name: 'Catty' },
  { id: 'codex', name: 'Codex CLI' },
  { id: 'claude', name: 'Claude Code' },
];

test('@mention by id designates the agent and strips the token', () => {
  const m = parseAgentMention('@codex 修复登录页的报错', AGENTS);
  assert.ok(m);
  assert.equal(m.agentId, 'codex');
  assert.equal(m.cleanedText, '修复登录页的报错');
});

test('@mention matches agent names case-insensitively', () => {
  const m = parseAgentMention('帮我校准 @Claude 配置', AGENTS);
  assert.ok(m);
  assert.equal(m.agentId, 'claude');
  assert.equal(m.cleanedText, '帮我校准 配置');
});

test('@mention without preceding whitespace is ignored (emails etc.)', () => {
  assert.equal(parseAgentMention('联系 test@catty 查询', AGENTS), null);
});

test('@mention matching is earliest-first and unknown tokens are skipped', () => {
  const m = parseAgentMention('@unknown 然后 @catty 巡检', AGENTS);
  assert.ok(m);
  assert.equal(m.agentId, 'catty');
});

test('no mention returns null and text passes through untouched', () => {
  assert.equal(parseAgentMention('普通任务，没有 @ 任何人', AGENTS), null);
  assert.equal(parseAgentMention('', AGENTS), null);
  assert.equal(parseAgentMention('@codex 任务', []), null);
});

// 2026-12-06 user request: @mention must use short core keywords only.
const REAL_AGENTS = [
  { id: 'catty', name: 'Catty（内置）' },
  { id: 'discovered_codex', name: 'Codex CLI' },
  { id: 'discovered_claude', name: 'Claude Code' },
  { id: 'discovered_deepseek', name: 'DeepSeek Harness' },
];

test('short labels drop discovered_ prefixes and decorative words', () => {
  assert.deepEqual(
    REAL_AGENTS.map(getAgentMentionLabel),
    ['Catty', 'codex', 'claude', 'DeepSeek'],
  );
});

test('@codex / @claude / @DeepSeek resolve to real agent ids', () => {
  assert.equal(resolveAgentMentionToken('codex', REAL_AGENTS), 'discovered_codex');
  assert.equal(resolveAgentMentionToken('CLAUDE', REAL_AGENTS), 'discovered_claude');
  assert.equal(resolveAgentMentionToken('deepseek', REAL_AGENTS), 'discovered_deepseek');
  assert.equal(parseAgentMention('@codex 修复登录页', REAL_AGENTS)?.agentId, 'discovered_codex');
  assert.equal(parseAgentMention('@codex 修复登录页', REAL_AGENTS)?.cleanedText, '修复登录页');
  assert.equal(parseAgentMention('请让 @DeepSeek 总结', REAL_AGENTS)?.agentId, 'discovered_deepseek');
});

test('legacy raw ids still resolve (hand-typed @discovered_codex)', () => {
  assert.equal(parseAgentMention('@discovered_codex 检查磁盘', REAL_AGENTS)?.agentId, 'discovered_codex');
  assert.equal(resolveAgentMentionToken('unknown', REAL_AGENTS), null);
});

test('highlight segments mark only resolved @agent tokens', () => {
  const segs = splitAgentMentionSegments('请 @codex 检查 @unknown 和 @claude 的日志', REAL_AGENTS);
  const mentions = segs.filter((s) => s.mention).map((s) => s.text);
  assert.deepEqual(mentions, ['@codex', '@claude']);
  assert.equal(segs.filter((s) => s.mention).length, 2);
  assert.equal(segs.map((s) => s.text).join(''), '请 @codex 检查 @unknown 和 @claude 的日志');
  assert.deepEqual(splitAgentMentionSegments('普通文字，没有 @', REAL_AGENTS), [
    { text: '普通文字，没有 @', mention: false },
  ]);
});

// 2026-12-06 follow-up: legacy long tokens already sitting in the composer
// must be rewritten to short labels without breaking the caret.
test('normalize legacy @discovered_* tokens to short labels', () => {
  const r = normalizeAgentMentionText('@discovered_codex @', REAL_AGENTS, 18);
  assert.equal(r.text, '@codex @');
  assert.equal(r.caret, 7);
  assert.equal(
    normalizeAgentMentionText('@discovered_claude 和 @discovered_deepseek 一起查', REAL_AGENTS).text,
    '@claude 和 @DeepSeek 一起查',
  );
  // Already-short tokens and unknown tokens are untouched.
  assert.equal(normalizeAgentMentionText('@codex 检查 @unknown', REAL_AGENTS).text, '@codex 检查 @unknown');
  // Decorative trailing words are left alone (only the complete @token is fixed).
  assert.equal(normalizeAgentMentionText('@Codex CLI 请检查', REAL_AGENTS).text, '@codex CLI 请检查');
});

test('normalize keeps caret anchored when rewriting before the caret', () => {
  // caret sits right after "@discovered_codex" (index 17) in the raw text
  const raw = '@discovered_codex 检查磁盘';
  const r = normalizeAgentMentionText(raw, REAL_AGENTS, 17);
  assert.equal(r.text, '@codex 检查磁盘');
  assert.equal(r.caret, 6);
  assert.equal(r.text.slice(0, r.caret), '@codex');
});

// 2026-12-08 user request: deleting a picked @agent must remove it atomically.
test('findAgentMentionTokenAtCaret covers caret at end and inside the token', () => {
  const text = '帮我用 @DeepSeek 检查日志';
  // caret right after the trailing space inserted by insertMention
  for (const caret of [9, 10, 11, 14]) {
    const hit = findAgentMentionTokenAtCaret(text, REAL_AGENTS, caret);
    assert.ok(hit, `caret ${caret} should hit the mention`);
    assert.equal(hit.agentId, 'discovered_deepseek');
    assert.equal(hit.start, 4);
    assert.equal(hit.end, 14);
    assert.equal(text.slice(0, hit.start) + text.slice(hit.end), '帮我用 检查日志');
  }
  // caret before '@' or beyond the token is not part of the mention
  assert.equal(findAgentMentionTokenAtCaret(text, REAL_AGENTS, 4), null);
  assert.equal(findAgentMentionTokenAtCaret(text, REAL_AGENTS, 16), null);
});

test('findAgentMentionTokenAtCaret ignores unknown tokens and plain text', () => {
  assert.equal(findAgentMentionTokenAtCaret('@unknown 任务', REAL_AGENTS, 8), null);
  assert.equal(findAgentMentionTokenAtCaret('普通任务', REAL_AGENTS, 4), null);
  assert.equal(findAgentMentionTokenAtCaret('', REAL_AGENTS, 0), null);
});

// 2026-12-09 user request: @ menu also lists workspace files; a picked file
// shows inline as "@<basename>" and resolves back to a workspace path on send.
const MENTION_FILES = [
  { token: 'MBA-具身智能与商业-Agent架构.pptx', path: 'D:/work/MBA-具身智能与商业-Agent架构.pptx' },
  { token: 'report 2024.pdf', path: 'D:/work/report 2024.pdf' },
  { token: 'notes.txt', path: 'D:/work/notes.txt' },
];

test('splitMentionSegments marks both @agent and @file tokens with their kind', () => {
  const text = '请 @codex 看 @MBA-具身智能与商业-Agent架构.pptx 和 @report 2024.pdf';
  const segs = splitMentionSegments(text, REAL_AGENTS, MENTION_FILES);
  const mentions = segs.filter((s) => s.mention);
  assert.deepEqual(mentions.map((s) => [s.text, s.kind]), [
    ['@codex', 'agent'],
    ['@MBA-具身智能与商业-Agent架构.pptx', 'file'],
    ['@report 2024.pdf', 'file'],
  ]);
  assert.equal(segs.map((s) => s.text).join(''), text);
});

test('a longer file token wins over an agent token that is its prefix', () => {
  const files = [{ token: 'codex-notes.txt', path: 'D:/work/codex-notes.txt' }];
  const segs = splitMentionSegments('@codex-notes.txt', REAL_AGENTS, files);
  assert.deepEqual(segs.filter((s) => s.mention).map((s) => [s.text, s.kind]), [
    ['@codex-notes.txt', 'file'],
  ]);
});

test('an unknown @token stays plain, and no registry means no false highlight', () => {
  assert.equal(splitMentionSegments('@unknown 和普通文字', REAL_AGENTS, MENTION_FILES).filter((s) => s.mention).length, 0);
  assert.equal(splitMentionSegments('@notes.txt 请检查', REAL_AGENTS, []).filter((s) => s.mention).length, 0);
});

test('findFileMentionTokenAtCaret covers the token and its trailing space', () => {
  // '看 @notes.txt 这个文件': @ is at index 2, token ends at 12, trailing space at 12.
  const text = '看 @notes.txt 这个文件';
  for (const caret of [3, 9, 12, 13]) {
    const hit = findFileMentionTokenAtCaret(text, MENTION_FILES, caret);
    assert.ok(hit, `caret ${caret} should hit the @file token`);
    assert.equal(hit.path, 'D:/work/notes.txt');
  }
  assert.equal(findFileMentionTokenAtCaret(text, MENTION_FILES, 2), null);
  assert.equal(findFileMentionTokenAtCaret(text, MENTION_FILES, 14), null);
});

test('resolveFileMentionPaths returns known file paths in order, deduped', () => {
  const paths = resolveFileMentionPaths('@notes.txt 再 @report 2024.pdf 又 @notes.txt', MENTION_FILES);
  assert.deepEqual(paths, ['D:/work/notes.txt', 'D:/work/report 2024.pdf']);
});

test('moveCaretAcrossMention jumps past whole @tokens with Left/Right', () => {
  const agents = [
    { id: 'catty', name: 'Catty' },
    { id: 'discovered_codex', name: 'Codex CLI' },
    { id: 'discovered_kimi', name: 'Kimi' },
  ];
  const files = [{ token: 'build_ppt_v2.py', path: 'D:/work/build_ppt_v2.py' }];
  // "@Kimi @build_ppt_v2.py " — token offsets: @Kimi [0,5), space 5, @build_ppt_v2.py [6,22), space 22
  const text = '@Kimi @build_ppt_v2.py ';
  const move = (caret: number, direction: 'left' | 'right') => moveCaretAcrossMention({
    text, caret, direction, agents, files,
  });
  assert.equal(move(3, 'left'), 0);
  assert.equal(move(5, 'left'), 0);        // 从 token 尾部跳到 token 前
  assert.equal(move(6, 'left'), 0);        // 跨过尾随空格也整块跳过
  assert.equal(move(22, 'left'), 6);       // 跳到 @file 主体前
  assert.equal(move(15, 'right'), 22);     // 文件 token 内部 → 主体后
  assert.equal(move(5, 'right'), 22);      // 从前一个空格跨过整个 @file
  assert.equal(move(0, 'right'), 5);       // @Kimi 起点 → @Kimi 后
  assert.equal(move(3, 'right'), 5);
  assert.equal(move(23, 'right'), null);   // 普通文本走浏览器默认行为
  assert.equal(move(0, 'left'), null);
});
