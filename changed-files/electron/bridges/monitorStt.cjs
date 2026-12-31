"use strict";

/**
 * monitorStt — forwards phone audio recordings to the local Magpie OpenAI-compatible
 * transcription endpoint (127.0.0.1:3425/v1/audio/transcriptions).
 *
 * Verified on this PC: workbuddy/workbuddy-transcribe and codex/codex-transcribe
 * respond HTTP 200 quickly without extra API keys; pcl/whisper-1 can be slow so it
 * is placed last with a shorter timeout.
 */

const http = require("http");

const STT_MODELS = [
  { model: "workbuddy/workbuddy-transcribe", timeoutMs: 45000 },
  { model: "codex/codex-transcribe", timeoutMs: 45000 },
  { model: "pcl/whisper-1", timeoutMs: 15000 },
];

const ALLOWED_EXT = new Set(["webm", "m4a", "mp4", "wav", "ogg", "mp3", "aac"]);

function safeAudioExt(ext) {
  const e = String(ext || "webm").toLowerCase().replace(/[^a-z0-9]/g, "");
  return ALLOWED_EXT.has(e) ? e : "webm";
}

function buildMultipart(model, filename, mime, audioBuffer, boundary) {
  const parts = [];
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`, "utf8"));
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
    "utf8",
  ));
  parts.push(Buffer.from(audioBuffer));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));
  return Buffer.concat(parts);
}

function postOnce(url, body, boundary, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length,
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode || 0, raw });
      });
    });
    req.on("timeout", () => req.destroy(new Error("STT timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

async function transcribeAudio({ audioBuffer, ext = "webm", mimeType, sttUrl, models = STT_MODELS }) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) throw new Error("empty audio");
  if (audioBuffer.length > 15 * 1024 * 1024) throw new Error("audio too large (max 15MB)");
  const e = safeAudioExt(ext);
  const mime = mimeType && /^audio\/[a-z0-9.+-]+/i.test(mimeType) ? mimeType : `audio/${e}`;
  const url = sttUrl || `http://127.0.0.1:${process.env.MONITOR_STT_PORT || 3425}/v1/audio/transcriptions`;

  let lastErr = "all STT models failed";
  for (const candidate of models) {
    const boundary = `----NetcattyMonitorSTT${Date.now().toString(16)}`;
    const body = buildMultipart(candidate.model, `audio.${e}`, mime, audioBuffer, boundary);
    try {
      const resp = await postOnce(url, body, boundary, candidate.timeoutMs || 30000);
      if (resp.status === 200) {
        let json = null;
        try { json = JSON.parse(resp.raw); } catch { /* not json */ }
        if (json && typeof json.text === "string") {
          return { text: json.text.trim(), model: candidate.model };
        }
        lastErr = "invalid STT response";
        continue;
      }
      lastErr = `STT HTTP ${resp.status}: ${resp.raw.slice(0, 160)}`;
    } catch (err) {
      lastErr = String(err?.message || err);
    }
  }
  throw new Error(lastErr);
}

module.exports = { transcribeAudio, safeAudioExt, STT_MODELS };
