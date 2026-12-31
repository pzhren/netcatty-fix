import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLoopbackUrls } from './localArtifactLinks';

test('extractLoopbackUrls finds markdown and bare loopback URLs and ignores remote', () => {
  const text = '图在 http://127.0.0.1:3425/a/kctcumsb3a3pqtemitbjgofi3e/ ，或 [打开](http://localhost:8080/a/p2) ，外链 https://example.com 忽略';
  assert.deepEqual(extractLoopbackUrls(text), [
    'http://127.0.0.1:3425/a/kctcumsb3a3pqtemitbjgofi3e/',
    'http://127.0.0.1:8080/a/p2',
  ]);
});
