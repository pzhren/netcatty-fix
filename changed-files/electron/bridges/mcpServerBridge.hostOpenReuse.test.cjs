"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

function loadFreshBridge() {
  const bridgePath = require.resolve("./mcpServerBridge.cjs");
  delete require.cache[bridgePath];
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${require("node:path").sep}mcpServerBridge${require("node:path").sep}`)) {
      delete require.cache[key];
    }
  }
  return require("./mcpServerBridge.cjs");
}

test("reused session enters chat scope but is NOT AI-owned (cannot be closed by AI)", async (t) => {
  const bridge = loadFreshBridge();
  t.after(() => bridge.cleanup());
  bridge.init({ sessions: new Map(), electronModule: null });
  bridge.setPermissionMode("auto");

  // Existing connected session already synced into global scope metadata
  bridge.updateSessionMetadata([
    { sessionId: "sess-existing", hostname: "10.0.0.9", label: "21196", connected: true, hostId: "host-a", protocol: "ssh" },
  ], "chat-other");

  bridge.setVaultAgentInvoker(async () => ({
    ok: true,
    sessionId: "sess-existing",
    hostId: "host-a",
    status: "connected",
    reused: true,
  }));

  const res = await bridge.dispatchBuiltinRpc("public/vault/hosts/open", {
    chatSessionId: "chat-1",
    hostId: "host-a",
  });
  assert.equal(res.ok, true);
  assert.equal(res.reused, true);
  assert.equal(res.sessionId, "sess-existing");

  // 1) 复用会话已纳入当前对话 scope，AI 能访问它
  assert.ok(bridge.getScopedSessionIds("chat-1").includes("sess-existing"));

  // 2) 复用会话不属于 AI 所有权：AI 调 close 应被拒绝（不可关闭用户会话）
  const closeRes = await bridge.dispatchBuiltinRpc("public/session/close", {
    chatSessionId: "chat-1",
    sessionId: "sess-existing",
  });
  assert.equal(closeRes.ok, false, `reused session must NOT be closable by AI, got ${JSON.stringify(closeRes)}`);
});

test("freshly opened session (reused omitted) passes ownership check on close (regression guard)", async (t) => {
  const bridge = loadFreshBridge();
  t.after(() => bridge.cleanup());
  bridge.init({ sessions: new Map(), electronModule: null });
  bridge.setPermissionMode("auto");
  bridge.setVaultAgentInvoker(async (op) => {
    if (op === "host.open") {
      return { ok: true, sessionId: "sess-new", hostId: "host-b", status: "connecting" };
    }
    return { ok: true };
  });
  bridge.updateSessionMetadata([
    { sessionId: "sess-new", hostname: "10.0.0.10", label: "new", connected: false, hostId: "host-b", protocol: "ssh" },
  ], "chat-1");

  await bridge.dispatchBuiltinRpc("public/vault/hosts/open", {
    chatSessionId: "chat-1",
    hostId: "host-b",
  });

  // 新建会话拥有 AI ownership，close 前置校验应当通过（不返回 "was not opened by the current AI scope"）
  const closeRes = await bridge.dispatchBuiltinRpc("public/session/close", {
    chatSessionId: "chat-1",
    sessionId: "sess-new",
  });
  assert.ok(
    !String(closeRes.error || "").includes("was not opened by the current AI scope"),
    `freshly opened session should pass ownership check, got ${JSON.stringify(closeRes)}`,
  );
});
