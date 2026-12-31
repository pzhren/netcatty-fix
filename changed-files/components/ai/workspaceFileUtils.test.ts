import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWorkspaceContextText,
  buildWorkspaceContextTextWithContents,
  filterWorkspaceEntries,
  isWorkspaceDirectory,
  joinWorkspacePath,
  parentWorkspacePath,
  relativeWorkspacePath,
  selectAllWorkspaceFiles,
  sortWorkspaceEntries,
  splitWorkspaceContextText,
  toggleWorkspaceFile,
  type WorkspaceDirEntry,
} from './workspaceFileUtils.ts';

const entries: WorkspaceDirEntry[] = [
  { name: 'b.txt', type: 'file' },
  { name: 'src', type: 'directory' },
  { name: 'A.md', type: 'file' },
  { name: 'link', type: 'symlink' },
];

test('joinWorkspacePath keeps the parent separator style', () => {
  assert.equal(joinWorkspacePath('D:\\work\\proj', 'README.md'), 'D:\\work\\proj\\README.md');
  assert.equal(joinWorkspacePath('D:\\work\\proj\\', 'README.md'), 'D:\\work\\proj\\README.md');
  assert.equal(joinWorkspacePath('~', 'notes.md'), '~/notes.md');
  assert.equal(joinWorkspacePath('/home/u/proj/', 'a.ts'), '/home/u/proj/a.ts');
  assert.equal(joinWorkspacePath('', 'a.ts'), 'a.ts');
});

test('parentWorkspacePath never escapes the workspace root', () => {
  assert.equal(parentWorkspacePath('D:\\work\\proj\\src', 'D:\\work\\proj'), 'D:\\work\\proj');
  assert.equal(parentWorkspacePath('D:\\work\\proj', 'D:\\work\\proj'), null);
  assert.equal(parentWorkspacePath('/home/u/proj/src', '/home/u/proj'), '/home/u/proj');
  assert.equal(parentWorkspacePath('/home/u/proj/src/lib', '/home/u/proj'), '/home/u/proj/src');
  assert.equal(parentWorkspacePath('~/src', '~'), '~');
  assert.equal(parentWorkspacePath('/home', '/home/u'), null); // parent is above root
});

test('relativeWorkspacePath returns a path relative to the root', () => {
  assert.equal(relativeWorkspacePath('D:\\work\\proj', 'D:\\work\\proj'), '');
  assert.equal(relativeWorkspacePath('D:\\work\\proj', 'D:\\work\\proj\\src\\a.ts'), 'src/a.ts');
  assert.equal(relativeWorkspacePath('~', '~/src/a.ts'), 'src/a.ts');
  assert.equal(relativeWorkspacePath('~', '/tmp/out.txt'), '/tmp/out.txt');
});

test('sortWorkspaceEntries puts directories (and symlinks) first, then alphabetically', () => {
  assert.equal(isWorkspaceDirectory({ name: 'link', type: 'symlink' }), true);
  assert.deepEqual(sortWorkspaceEntries(entries).map((e) => e.name), ['link', 'src', 'A.md', 'b.txt']);
});

test('filterWorkspaceEntries keeps directories visible while filtering files', () => {
  assert.deepEqual(filterWorkspaceEntries(entries, 'md').map((e) => e.name), ['src', 'A.md', 'link']);
  assert.deepEqual(filterWorkspaceEntries(entries, '').map((e) => e.name), entries.map((e) => e.name));
});

test('toggleWorkspaceFile adds and removes without duplicates', () => {
  assert.deepEqual(toggleWorkspaceFile([], 'a.ts'), ['a.ts']);
  assert.deepEqual(toggleWorkspaceFile(['a.ts', 'b.ts'], 'a.ts'), ['b.ts']);
  assert.deepEqual(toggleWorkspaceFile(['a.ts'], 'a.ts'), []);
});

test('selectAllWorkspaceFiles adds every visible file once', () => {
  const files = entries.filter((e) => !isWorkspaceDirectory(e));
  assert.deepEqual(selectAllWorkspaceFiles([], files, '~/proj'), ['~/proj/b.txt', '~/proj/A.md']);
  assert.deepEqual(selectAllWorkspaceFiles(['~/proj/b.txt'], files, '~/proj'), ['~/proj/b.txt', '~/proj/A.md']);
});

test('buildWorkspaceContextText appends a deduplicated context block only when needed', () => {
  assert.equal(buildWorkspaceContextText('  fix it  ', [], 'Files'), 'fix it');
  assert.equal(buildWorkspaceContextText('fix it', ['src/a.ts', 'src/a.ts', ' README.md '], 'Files'),
    'fix it\n\n📎 Files\n- src/a.ts\n- README.md');
  assert.equal(buildWorkspaceContextText('', ['a.ts'], 'Files'), '');
});

test('buildWorkspaceContextText is idempotent on text with no attachments', () => {
  const text = 'explain the repo';
  assert.equal(buildWorkspaceContextText(text, []), text);
});

test('buildWorkspaceContextTextWithContents embeds file bodies with bounds markers', () => {
  const out = buildWorkspaceContextTextWithContents('总结 @多智能体协作方案.md', [
    { path: 'docs/plan.md', content: '第一行\n第二行' },
    { path: 'docs/plan.md', content: 'duplicate ignored' },
    { path: 'empty.txt' },
    { path: 'big.log', content: 'cut', truncated: true },
  ], '上下文文件');
  assert.equal(out,
    '总结 @多智能体协作方案.md\n\n📎 上下文文件\n'
    + '- docs/plan.md\n<<<FILE docs/plan.md>>>\n第一行\n第二行\n<<<END FILE docs/plan.md>>>\n'
    + '- empty.txt\n'
    + '- big.log\n<<<FILE big.log (truncated)>>>\ncut\n<<<END FILE big.log>>>');
  assert.equal(buildWorkspaceContextTextWithContents('only text', [], '上下文文件'), 'only text');
  assert.equal(buildWorkspaceContextTextWithContents('', [{ path: 'a.md', content: 'x' }]), '');
});

test('splitWorkspaceContextText separates the task from the embedded context block', () => {
  const payload = buildWorkspaceContextTextWithContents('看下这个文件 @codex', [
    { path: 'a.md', content: '正文里也有 @claude 这个词' },
  ], '上下文文件');
  const split = splitWorkspaceContextText(payload);
  assert.equal(split.task, '看下这个文件 @codex');
  assert.ok(split.context.startsWith('\n\n📎 上下文文件\n'));
  assert.ok(split.context.includes('正文里也有 @claude 这个词'));
  // Plain text without attachments round-trips untouched (whitespace trimmed).
  assert.deepEqual(splitWorkspaceContextText('  plain task  '), { task: 'plain task', context: '' });
});
