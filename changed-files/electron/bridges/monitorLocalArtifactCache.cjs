"use strict";

/**
 * monitorLocalArtifactCache — fetches loopback artifact/image URLs mentioned in
 * assistant replies (e.g. Magpie http://127.0.0.1:3425/a/<id>/) and stores a
 * durable copy on disk in userData/artifact-cache.
 *
 * Why not base64 inside message.content:
 *  - LLMs must never emit huge base64 blobs in text (token cost + latency);
 *  - phone snapshots cap content at MAX_PUSHED_CONTENT_CHARS (40k);
 *  - 127.0.0.1 links point at the phone itself and Magpie private artifacts can
 *    disappear (observed 404 after Magpie cleanup).
 *
 * Both desktop (via IPC) and phone dashboard (via monitor HTTP routes) read from
 * this single disk cache.
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MAX_FETCH_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const SAFE_FILENAME_RE = /^[A-Za-z0-9_-]+\.(?:svg|png|jpg|jpeg|webp|gif|html)$/;

const MIME_EXT = {
  "image/svg+xml": "svg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function isLoopbackHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:") return false;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost";
  } catch {
    return false;
  }
}

function normalizeLoopbackUrl(raw) {
  const u = new URL(raw);
  if (u.hostname === "localhost") u.hostname = "127.0.0.1";
  return u.toString();
}

/** Extract loopback http URLs from markdown links or bare URLs in text. */
function extractLoopbackUrls(text) {
  if (typeof text !== "string" || !text) return [];
  const out = [];
  const re = /https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}(?:\/[^\s<>"'`\]]*)?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    let raw = m[0];
    // Strip trailing prose punctuation (keep balanced parens inside URLs).
    raw = raw.replace(/[，。；、,;：:]+$/g, "");
    while (/[)\]]/.test(raw.slice(-1))) {
      const close = raw.slice(-1);
      const open = close === ")" ? "(" : "[";
      const openCount = raw.split(open).length - 1;
      const closeCount = raw.split(close).length - 1;
      if (closeCount > openCount) raw = raw.slice(0, -1);
      else break;
    }
    raw = raw.replace(/[。，,；;]+$/, "");
    if (!isLoopbackHttpUrl(raw)) continue;
    const norm = normalizeLoopbackUrl(raw);
    if (!out.includes(norm)) out.push(norm);
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * Extract outer balanced <svg>...</svg> from an HTML document.
 * IMPORTANT: Magpie's artifact server injects a ~330KB runtime <script> into <head>
 * that contains tiny <svg> strings (e.g. a 32x32 avatar). Scanning raw HTML grabbed
 * that script string instead of the real diagram. Strip scripts/styles/templates/
 * comments and prefer markup after <body>.
 */
function extractBalancedSvg(html) {
  if (typeof html !== "string") return null;
  let region = html;
  const bodyMatch = /<body\b[^>]*>/i.exec(html);
  if (bodyMatch) region = html.slice(bodyMatch.index + bodyMatch[0].length);
  region = region
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const startRe = /<svg\b[^>]*>/i;
  const m = startRe.exec(region);
  if (!m) return null;
  const startIdx = m.index;
  const tagRe = /<\/?svg\b[^>]*>/gi;
  tagRe.lastIndex = startIdx;
  let depth = 0;
  let t;
  while ((t = tagRe.exec(region)) !== null) {
    const tagText = t[0];
    const selfClosing = /\/>$/.test(tagText);
    if (/^<svg\b/i.test(tagText)) {
      if (!selfClosing) depth += 1;
    } else {
      depth -= 1;
      if (depth === 0) {
        let svg = region.slice(startIdx, t.index + tagText.length);
        // Ensure xmlns attributes for standalone SVG <img> decoding (strict XML on Safari/Chromium).
        const openTagEnd = svg.indexOf(">");
        if (openTagEnd !== -1) {
          let openTag = svg.slice(0, openTagEnd);
          if (!/\bxmlns\s*=/.test(openTag)) {
            openTag += ' xmlns="http://www.w3.org/2000/svg"';
          }
          if (/xlink:href/.test(svg) && !/\bxmlns:xlink\s*=/.test(openTag)) {
            openTag += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
          }
          svg = openTag + svg.slice(openTagEnd);
        }
        return svg;
      }
    }
  }
  return null;
}

function fetchLoopback(url, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    if (!isLoopbackHttpUrl(url)) return reject(new Error("only loopback http urls allowed"));
    const req = http.get(url, { headers: { Accept: "text/html,image/*,*/*;q=0.8" }, timeout: FETCH_TIMEOUT_MS }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error("too many redirects"));
        try {
          const next = new URL(res.headers.location, url).toString();
          if (!isLoopbackHttpUrl(next)) return reject(new Error("redirect to non-loopback blocked"));
          return resolve(fetchLoopback(next, redirectsLeft - 1));
        } catch (e) { return reject(e); }
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error("HTTP " + status));
      }
      const chunks = [];
      let total = 0;
      res.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_FETCH_BYTES) {
          res.destroy(new Error("artifact too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        const contentType = String(res.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        resolve({ body: Buffer.concat(chunks), contentType });
      });
    });
    req.on("timeout", () => req.destroy(new Error("fetch timeout")));
    req.on("error", reject);
  });
}

function createLocalArtifactCache({ cacheDir }) {
  const indexFile = path.join(cacheDir, "index.json");
  const cacheDirResolved = path.resolve(cacheDir);
  let index = {};
  const inflight = new Map();

  try {
    fs.mkdirSync(cacheDirResolved, { recursive: true });
    const parsed = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    if (parsed && typeof parsed === "object") index = parsed;
  } catch {
    index = {};
  }

  function saveIndex() {
    try {
      fs.mkdirSync(cacheDirResolved, { recursive: true });
      const tmp = indexFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(index), "utf8");
      fs.renameSync(tmp, indexFile);
    } catch (err) {
      console.warn("[ArtifactCache] save index failed:", err?.message || err);
    }
  }

  function fileExists(name) {
    if (!name || !SAFE_FILENAME_RE.test(name)) return false;
    try { return fs.existsSync(path.join(cacheDirResolved, name)); } catch { return false; }
  }

  function summaryFor(entry) {
    if (!entry) return null;
    return {
      htmlRel: entry.htmlFile ? `/api/artifact-cache/${entry.htmlFile}` : null,
      imageRel: entry.imageFile ? `/api/artifact-cache/${entry.imageFile}` : null,
      contentType: entry.imageMime || (entry.htmlFile ? "text/html" : "application/octet-stream"),
    };
  }

  function getMap() {
    const out = {};
    for (const [url, entry] of Object.entries(index)) {
      if (summaryFor(entry)) out[url] = summaryFor(entry);
    }
    return out;
  }

  function readCachedFile(filename) {
    if (!filename || !SAFE_FILENAME_RE.test(filename)) return null;
    const full = path.join(cacheDirResolved, filename);
    // Defense in depth against path traversal.
    if (path.resolve(full).indexOf(cacheDirResolved + path.sep) !== 0) return null;
    try {
      const ext = filename.split(".").pop().toLowerCase();
      const mime = ext === "html" ? "text/html; charset=utf-8"
        : ext === "svg" ? "image/svg+xml"
        : `image/${ext === "jpg" ? "jpeg" : ext}`;
      return { body: fs.readFileSync(full), contentType: mime };
    } catch {
      return null;
    }
  }

  const EXTRACTOR_VERSION = 2;

  async function ensureCached(sourceUrl) {
    if (!isLoopbackHttpUrl(sourceUrl)) throw new Error("only loopback http urls allowed");
    const norm = normalizeLoopbackUrl(sourceUrl);
    const existing = index[norm];
    if (
      existing &&
      existing.version === EXTRACTOR_VERSION &&
      (fileExists(existing.htmlFile) || fileExists(existing.imageFile))
    ) {
      return { sourceUrl: norm, summary: summaryFor(existing), entry: existing, fromCache: true };
    }
    if (inflight.has(norm)) return inflight.get(norm);

    const task = (async () => {
      let fetched;
      try {
        fetched = await fetchLoopback(norm);
      } catch (err) {
        // If re-extracting an old-version cache fails because origin died, keep old cache.
        if (existing && (fileExists(existing.htmlFile) || fileExists(existing.imageFile))) {
          return { sourceUrl: norm, summary: summaryFor(existing), entry: existing, fromCache: true };
        }
        throw err;
      }
      const { body, contentType } = fetched;
      const id = crypto.createHash("sha1").update(norm).digest("hex").slice(0, 20);
      fs.mkdirSync(cacheDirResolved, { recursive: true });

      let htmlFile = null;
      let imageFile = null;
      let imageMime = null;

      if (contentType.startsWith("image/") || contentType.includes("svg")) {
        const ext = MIME_EXT[contentType] || "png";
        imageFile = `${id}.${ext}`;
        fs.writeFileSync(path.join(cacheDirResolved, imageFile), body);
        imageMime = ext === "svg" ? "image/svg+xml" : contentType;
      } else {
        // HTML or unknown text — save as HTML page and extract inline SVG if present.
        const text = body.toString("utf8");
        htmlFile = `${id}.html`;
        fs.writeFileSync(path.join(cacheDirResolved, htmlFile), body);
        const svg = extractBalancedSvg(text);
        if (svg) {
          imageFile = `${id}.svg`;
          imageMime = "image/svg+xml";
          fs.writeFileSync(path.join(cacheDirResolved, imageFile), svg, "utf8");
        }
      }

      index[norm] = { id, htmlFile, imageFile, imageMime, savedAt: Date.now(), version: EXTRACTOR_VERSION };
      saveIndex();
      return { sourceUrl: norm, summary: summaryFor(index[norm]), entry: index[norm], fromCache: false };
    })();

    inflight.set(norm, task);
    try {
      return await task;
    } finally {
      inflight.delete(norm);
    }
  }

  /** For desktop inline cards: returns directly renderable payload from disk cache. */
  async function ensureForDesktop(sourceUrl) {
    if (!isLoopbackHttpUrl(sourceUrl)) return { error: "invalid url" };
    try {
      const { sourceUrl: norm, entry } = await ensureCached(sourceUrl);
      if (entry.imageFile) {
        const f = readCachedFile(entry.imageFile);
        if (f) {
          return {
            sourceUrl: norm,
            kind: "image",
            mimeType: f.contentType,
            dataUrl: `data:${f.contentType};base64,${f.body.toString("base64")}`,
            summary: summaryFor(entry),
          };
        }
      }
      if (entry.htmlFile) {
        const f = readCachedFile(entry.htmlFile);
        if (f) {
          return {
            sourceUrl: norm,
            kind: "html",
            html: f.body.toString("utf8"),
            summary: summaryFor(entry),
          };
        }
      }
      return { sourceUrl: norm, error: "cached file missing" };
    } catch (err) {
      return { sourceUrl: sourceUrl, error: String(err?.message || err) };
    }
  }

  return { ensureCached, ensureForDesktop, getMap, readCachedFile };
}

module.exports = {
  isLoopbackHttpUrl,
  normalizeLoopbackUrl,
  extractLoopbackUrls,
  extractBalancedSvg,
  createLocalArtifactCache,
};
