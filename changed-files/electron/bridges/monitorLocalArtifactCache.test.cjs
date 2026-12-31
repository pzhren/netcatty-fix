"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const {
  isLoopbackHttpUrl,
  extractLoopbackUrls,
  extractBalancedSvg,
  createLocalArtifactCache,
} = require("./monitorLocalArtifactCache.cjs");

test("extractLoopbackUrls finds loopback URLs and strips trailing punctuation", () => {
  const urls = extractLoopbackUrls("主人，图片在 http://127.0.0.1:3425/a/kctcumsb3a3pqtemitbjgofi3e/ 这里，详见 [页面](http://localhost:8080/preview/x) 以及 https://example.com。");
  assert.deepEqual(urls, [
    "http://127.0.0.1:3425/a/kctcumsb3a3pqtemitbjgofi3e/",
    "http://127.0.0.1:8080/preview/x",
  ]);
  assert.equal(isLoopbackHttpUrl("https://127.0.0.1:3425/a/"), false);
  assert.equal(isLoopbackHttpUrl("http://192.168.1.5:8080/a/"), false);
  assert.equal(isLoopbackHttpUrl("javascript:alert(1)"), false);
});

test("extractBalancedSvg handles nested svg and adds xmlns", () => {
  const html = '<!doctype html><html><body><div><svg viewBox="0 0 100 50" width="100"><rect width="10"/><svg y="5"><circle r="2"/></svg></svg></div></body></html>';
  const svg = extractBalancedSvg(html);
  assert.ok(svg);
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.equal((svg.match(/<svg\b/g) || []).length, 2, "must keep balanced nested svg");
});

test("extractBalancedSvg ignores decoy <svg> strings inside <head> scripts (Magpie runtime)", () => {
  const html = [
    '<!doctype html><html><head><script>var s = \'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32"/></svg>\';</script>',
    '<style>.x { background: url(data:image/svg+xml,<svg></svg>); }</style></head>',
    '<body><!-- <svg id="comment-decoy"/> --><div><svg width="1080" height="720" viewBox="0 0 1080 720"><text>真实模型图标题</text></svg></div></body></html>',
  ].join('');
  const svg = extractBalancedSvg(html);
  assert.ok(svg.includes('width="1080"') && svg.includes('真实模型图标题'), `must pick body diagram, got: ${svg}`);
});

test("cache persists SVG and serves it from disk even after source server stops", async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end('<html><body><svg viewBox="0 0 20 20"><rect width="5" height="5"/></svg></body></html>');
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-cache-test-"));
  const cache = createLocalArtifactCache({ cacheDir: tmpDir });

  const res = await cache.ensureForDesktop(`http://127.0.0.1:${port}/a/abc/`);
  assert.equal(res.kind, "image");
  assert.ok(res.dataUrl.startsWith("data:image/svg+xml;base64,"));
  assert.ok(res.summary.imageRel && res.summary.htmlRel);
  assert.ok(cache.getMap()[`http://127.0.0.1:${port}/a/abc/`]);

  // Stop origin server — cached files must still be served from disk.
  await new Promise((r) => server.close(r));
  const again = await cache.ensureForDesktop(`http://127.0.0.1:${port}/a/abc/`);
  assert.equal(again.kind, "image");
  assert.equal(again.dataUrl, res.dataUrl, "must serve identical bytes from disk without refetch");

  // New cache instance (app restart) also reads index from disk.
  const cache2 = createLocalArtifactCache({ cacheDir: tmpDir });
  const again2 = await cache2.ensureForDesktop(`http://127.0.0.1:${port}/a/abc/`);
  assert.equal(again2.kind, "image");

  assert.equal(cache.readCachedFile("../../monitor-config.json"), null);
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
});
