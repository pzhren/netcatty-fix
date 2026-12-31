"use strict";

/**
 * Pure-Node self-signed TLS certificate generator for phone monitor HTTPS.
 *
 * Why HTTPS is needed: mobile browsers (iOS Safari in particular) refuse
 * getUserMedia / MediaRecorder microphone access on plain http://<IP> pages.
 * With an HTTPS listener the page becomes a secure context so voice input works.
 *
 * Certificate constraints for iOS Safari bypass:
 *  - Validity <= 398 days (use 365 days; longer certs trigger strict rejection);
 *  - SubjectAltName includes SAN for IP addresses (0x87) and DNS localhost;
 *  - Self-signed CA:TRUE so Safari's "visit anyway" flow works cleanly.
 * Cached on disk in userData so it is generated once, never via external openssl.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}
function seq(...items) { return tlv(0x30, Buffer.concat(items)); }
function setOf(...items) { return tlv(0x31, Buffer.concat(items)); }
function oid(str) {
  const parts = str.split(".").map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const b = [v & 0x7f];
    v >>>= 7;
    while (v > 0) { b.unshift(0x80 | (v & 0x7f)); v >>>= 7; }
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
function utf8(str) { return tlv(0x0c, Buffer.from(str, "utf8")); }
function ia5(str) { return tlv(0x16, Buffer.from(str, "ascii")); }
function intBuf(buf) {
  let b = Buffer.from(buf);
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
function intVal(n) { return intBuf(Buffer.from([n])); }
function boolVal(v) { return tlv(0x01, Buffer.from([v ? 0xff : 0x00])); }
function bitString(buf) { return tlv(0x03, Buffer.concat([Buffer.from([0]), buf])); }
function utctime(date) {
  const p = (n) => String(n).padStart(2, "0");
  const s = `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, "ascii"));
}

function generateSelfSignedCert({ commonName = "Netcatty Monitor", dnsNames = [], ips = [], days = 365 }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const algEcdsa = seq(oid("1.2.840.10045.4.3.2"));

  const name = seq(setOf(seq(oid("2.5.4.3"), utf8(String(commonName).slice(0, 64)))));
  const now = Date.now();
  const notBefore = new Date(now - 24 * 3600 * 1000);
  const notAfter = new Date(now + days * 24 * 3600 * 1000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;

  const sanParts = [];
  const allDns = Array.from(new Set(["localhost", ...dnsNames.filter(Boolean)]));
  const allIps = Array.from(new Set(["127.0.0.1", ...ips.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip))]));
  for (const d of allDns) sanParts.push(tlv(0x82, Buffer.from(d, "ascii")));
  for (const ip of allIps) sanParts.push(tlv(0x87, Buffer.from(ip.split(".").map(Number))));
  const sanExt = seq(oid("2.5.29.17"), tlv(0x04, seq(...sanParts)));
  const bcExt = seq(oid("2.5.29.19"), boolVal(true), tlv(0x04, seq(boolVal(true))));

  const extensions = tlv(0xa3, seq(bcExt, sanExt));

  const tbs = seq(
    tlv(0xa0, intVal(2)), // v3
    intBuf(serial),
    algEcdsa,
    name, // issuer
    seq(utctime(notBefore), utctime(notAfter)),
    name, // subject
    spki,
    extensions,
  );
  const sig = crypto.sign("sha256", tbs, privateKey);
  const certDer = seq(tbs, algEcdsa, bitString(sig));

  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const b64 = certDer.toString("base64").match(/.{1,64}/g).join("\n");
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  return { keyPem, certPem, notAfter };
}

function loadOrCreateMonitorCert(userDataDir, { hostnames = [], ips = [] } = {}) {
  const keyFile = path.join(userDataDir, "monitor-tls-key.pem");
  const certFile = path.join(userDataDir, "monitor-tls-cert.pem");
  try {
    const keyPem = fs.readFileSync(keyFile, "utf8");
    const certPem = fs.readFileSync(certFile, "utf8");
    const x509 = new crypto.X509Certificate(certPem);
    const validTo = new Date(x509.validTo).getTime();
    // Reuse if still valid for at least 30 more days.
    if (validTo - Date.now() > 30 * 24 * 3600 * 1000) {
      return { keyPem, certPem };
    }
  } catch { /* generate fresh below */ }

  const primaryHost = hostnames.find(Boolean) || "Netcatty Monitor";
  const created = generateSelfSignedCert({ commonName: primaryHost, dnsNames: hostnames, ips, days: 365 });
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(keyFile, created.keyPem, { mode: 0o600 });
    fs.writeFileSync(certFile, created.certPem, { mode: 0o644 });
  } catch (err) {
    console.warn("[Monitor] Failed to persist TLS cert:", err?.message || err);
  }
  return { keyPem: created.keyPem, certPem: created.certPem };
}

module.exports = { generateSelfSignedCert, loadOrCreateMonitorCert };
