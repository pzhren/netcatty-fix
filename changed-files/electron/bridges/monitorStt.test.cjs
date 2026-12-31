"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { transcribeAudio } = require("./monitorStt.cjs");

test("transcribeAudio builds valid multipart and falls back to next model on HTTP error", async (t) => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ ct: req.headers["content-type"], body });
      if (body.includes('name="model"\r\n\r\nbad-model')) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end('{"error":"model down"}');
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "  放款上游限制，允许同构多台机器人  " }));
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/v1/audio/transcriptions`;
  const models = [
    { model: "bad-model", timeoutMs: 5000 },
    { model: "good-model", timeoutMs: 5000 },
  ];
  try {
    const res = await transcribeAudio({ audioBuffer: Buffer.from("fake-audio-bytes"), ext: "../../evil", sttUrl: url, models });
    assert.equal(res.text, "放款上游限制，允许同构多台机器人");
    assert.equal(res.model, "good-model");
    assert.equal(seen.length, 2);
    assert.ok(seen[1].body.includes('filename="audio.webm"'), "unsafe ext falls back to webm");
    assert.ok(String(seen[1].ct).startsWith("multipart/form-data; boundary="));
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
