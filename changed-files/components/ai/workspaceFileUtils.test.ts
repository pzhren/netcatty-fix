import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWorkspaceContextText,
  filterWorkspaceEntries,
  isWorkspaceDirectory,
  joinWorkspacePath,
  parentWorkspacePath,
  relativeWorkspacePath,
  selectAllWorkspaceFiles,
  sortWorkspaceEntries,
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
