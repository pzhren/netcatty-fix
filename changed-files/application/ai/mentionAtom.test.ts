import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMentionAtCaret,
  findMentionAtOffset,
} from './taskRouter';

const AGENTS = [{ id: 'catty', name: 'Catty' }];
const FILES = [{ token: 'squadProposal.test.ts', path: '/app/squadProposal.test.ts' }];
const EXTRAS = {
  hosts: [{ label: 'prod-1', hostname: '10.0.0.1' }],
  notes: [{ title: '会议纪要' }],
  models: [{ token: 'GPT' }, { token: 'DeepSeek' }],
};

function find(text: string, caret: number, inclusive = false) {
  return findMentionAtCaret({ text, caret, agents: AGENTS, files: FILES, extras: EXTRAS, inclusive });
}

test('a picked @file token is deleted as one block by Backspace (including trailing space)', () => {
  const text = '@squadProposal.test.ts ';
  const hit = find(text, text.length); // caret after the trailing space
  assert.ok(hit, 'must resolve at caret after the trailing space');
  assert.equal(hit.start, 0);
  assert.equal(hit.tokenEnd, '@squadProposal.test.ts'.length);
  assert.equal(hit.end, text.length);
  assert.equal(hit.kind, 'file');
  assert.equal(text.slice(0, hit.start) + text.slice(hit.end), '');
});

test('Backspace right after the token (before its space) also removes the whole block', () => {
  const text = '@squadProposal.test.ts 再改一下';
  const hit = find(text, '@squadProposal.test.ts'.length);
  assert.ok(hit);
  assert.equal(text.slice(0, hit.start) + text.slice(hit.end), '再改一下');
});

test('Delete before the token removes the whole block', () => {
  const text = '先看 @prod-1 主机';
  const start = text.indexOf('@prod-1');
  const hit = find(text, start);
  assert.ok(hit);
  assert.equal(hit.kind, 'host');
  assert.equal(text.slice(0, hit.start) + text.slice(hit.end), '先看 主机');
});

test('every mention kind (agent/file/host/note/model) resolves as one unit', () => {
  const cases: Array<[string, string]> = [
    ['@Catty 检查一下', 'agent'],
    ['@squadProposal.test.ts ', 'file'],
    ['@prod-1 登录', 'host'],
    ['@会议纪要 总结', 'note'],
    ['@GPT 检查bug', 'model'],
  ];
  for (const [text, kind] of cases) {
    const idx = text.indexOf('@');
    const token = text.slice(idx).split(' ')[0];
    const hit = find(text, idx + token.length);
    assert.ok(hit, `missing hit for ${text}`);
    assert.equal(hit.kind, kind, `kind mismatch for ${text}`);
    assert.equal(hit.token, token);
  }
});

test('double-click anywhere inside an @token selects the whole token (not a word fragment)', () => {
  const text = '交给@squadProposal.test.ts修改';
  const start = text.indexOf('@squadProposal.test.ts');
  const tokenEnd = start + '@squadProposal.test.ts'.length;
  for (const offset of [start + 2, start + 8, start + 15, tokenEnd - 1]) {
    const hit = findMentionAtOffset({ text, offset, agents: AGENTS, files: FILES, extras: EXTRAS });
    assert.ok(hit, `no hit at offset ${offset}`);
    assert.equal(hit.start, start);
    assert.equal(hit.tokenEnd, tokenEnd);
  }
});

test('plain text without a resolved mention is never eaten by Backspace/Delete', () => {
  const text = '你好世界';
  assert.equal(find(text, text.length), null);
  assert.equal(find(text, 0), null);
  // An unresolved @token (not in any registry) must stay character-wise editable.
  assert.equal(find('@unknownToken ', '@unknownToken '.length), null);
});
