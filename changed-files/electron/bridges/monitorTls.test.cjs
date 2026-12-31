"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const https = require("https");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadOrCreateMonitorCert } = require("./monitorTls.cjs");

test("monitor TLS cert is iOS-friendly (<=398 days, SAN IPs) and handshakes over HTTPS", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-tls-test-"));
  const { keyPem, certPem } = loadOrCreateMonitorCert(dir, { ips: ["100.91.229.27", "192.168.1.20"], hostnames: ["my-mac"] });
  const x = new crypto.X509Certificate(certPem);
  const days = (new Date(x.validTo).getTime() - new Date(x.validFrom).getTime()) / (24 * 3600 * 1000);
  assert.ok(days <= 398, "validity must be <= 398 days for iOS");
  assert.ok(x.subjectAltName.includes("IP Address:100.91.229.27"), `SAN must include IP, got ${x.subjectAltName}`);
  assert.ok(x.subjectAltName.includes("DNS:localhost"));

  // Persists and reuses existing cert on second call.
  const second = loadOrCreateMonitorCert(dir, { ips: ["10.0.0.5"] });
  assert.equal(second.certPem, certPem);

  // Verify TLS handshake succeeds.
  await new Promise((resolve, reject) => {
    const srv = https.createServer({ key: keyPem, cert: certPem }, (_req, res) => res.end("ok"));
    srv.listen(0, "127.0.0.1", () => {
      https.get({ hostname: "127.0.0.1", port: srv.address().port, rejectUnauthorized: false }, (res) => {
        res.resume();
        res.on("end", () => srv.close(() => resolve()));
      }).on("error", reject);
    });
    srv.on("error", reject);
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
});
