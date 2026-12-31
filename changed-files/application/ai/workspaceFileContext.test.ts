import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listWorkspaceFilesForMention,
  buildWorkspaceFileContextMessage,
  mentionTarget,
} from './workspaceFileContext';

test('listWorkspaceFilesForMention lists root files only (local)', async () => {
  const bridge = {
    listAutocompleteLocalDir: async () => ({
      success: true,
      entries: [
        { name: 'a.md', type: 'file' },
        { name: 'src', type: 'directory' },
        { name: 'b.txt', type: 'file' },
      ],
    }),
  };
  const files = await listWorkspaceFilesForMention(bridge as any, {
    rootPath: 'D:/proj', isRemote: false,
  });
  assert.deepEqual(files, [
    { token: 'a.md', path: 'D:/proj/a.md' },
    { token: 'b.txt', path: 'D:/proj/b.txt' },
  ]);
});

test('listWorkspaceFilesForMention returns empty on missing bridge / folder', async () => {
  assert.deepEqual(await listWorkspaceFilesForMention(undefined, undefined), []);
  assert.deepEqual(await listWorkspaceFilesForMention({} as any, { rootPath: '', isRemote: false }), []);
});

test('buildWorkspaceFileContextMessage embeds file bodies with bounds markers', async () => {
  const bridge = {
    readLocalFile: async (path: string) => new TextEncoder().encode(`BODY of ${path}`).buffer,
  };
  const out = await buildWorkspaceFileContextMessage({
    text: '总结 @a.md',
    fileMentions: [{ token: 'a.md', path: 'D:/proj/a.md' }],
    bridge: bridge as any,
    target: { rootPath: 'D:/proj', isRemote: false },
    header: '上下文文件',
  });
  assert.match(out, /总结 @a\.md/);
  assert.match(out, /📎 上下文文件/);
  assert.match(out, /<<<FILE a\.md>>>/);
  assert.match(out, /BODY of D:\/proj\/a\.md/);
  assert.match(out, /<<<END FILE a\.md>>>/);
});

test('buildWorkspaceFileContextMessage keeps path-only for unreadable files', async () => {
  const out = await buildWorkspaceFileContextMessage({
    text: '总结 @x.md',
    fileMentions: [{ token: 'x.md', path: 'D:/proj/x.md' }],
    bridge: undefined,
    target: { rootPath: 'D:/proj', isRemote: false },
    header: '上下文文件',
  });
  assert.match(out, /- x\.md/);
  assert.doesNotMatch(out, /<<<FILE/);
});

test('buildWorkspaceFileContextMessage is a no-op without file mentions', async () => {
  const out = await buildWorkspaceFileContextMessage({
    text: 'plain task', fileMentions: [], bridge: undefined,
    target: { rootPath: 'D:/proj', isRemote: false }, header: '上下文文件',
  });
  assert.equal(out, 'plain task');
});

test('mentionTarget keeps an explicit target outside the panel workspace', () => {
  const target = { rootPath: 'D:/other/docs', isRemote: false };
  const workspace = { rootPath: 'D:/proj', isRemote: false };
  assert.deepEqual(mentionTarget({ token: 'a.md', path: 'D:/other/docs/a.md', target }, workspace), target);
  assert.deepEqual(mentionTarget({ token: 'a.md', path: 'D:/proj/a.md' }, workspace), workspace);
});

test('a file outside the AI workspace still has its body embedded via its own target', async () => {
  const bridge = {
    readLocalFile: async (path: string) => new TextEncoder().encode(`BODY of ${path}`).buffer,
    openSftpForSession: async (sessionId: string) => `sftp:${sessionId}`,
    readSftp: async (sftpId: string, path: string) => `REMOTE ${sftpId} ${path}`,
    closeSftp: async () => {},
  };
  const workspace = { rootPath: 'D:/proj', isRemote: false };
  const out = await buildWorkspaceFileContextMessage({
    text: '对比 @a.md @实验方案.md',
    fileMentions: [
      {
        token: 'a.md', path: 'D:/other/docs/a.md',
        target: { rootPath: 'D:/other/docs', isRemote: false },
      },
      {
        token: '实验方案.md', path: '/home/renpengzhen/doc/实验方案.md',
        target: { rootPath: '/home/renpengzhen/doc', isRemote: true, sessionId: 'ssh-42' },
      },
    ],
    bridge: bridge as any,
    target: workspace,
    header: '上下文文件',
  });
  assert.match(out, /<<<FILE a\.md>>>/);
  assert.match(out, /BODY of D:\/other\/docs\/a\.md/);
  assert.match(out, /<<<FILE 实验方案\.md>>>/);
  assert.match(out, /REMOTE sftp:ssh-42 \/home\/renpengzhen\/doc\/实验方案\.md/);
});
