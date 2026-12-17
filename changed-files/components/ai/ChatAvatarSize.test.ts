import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * 2026-12-09 用户反馈：助手头像（徽标）与用户头像（圆形）一大一小。
 * 纯布局约束，SSR 无法量测，因此直接对源码做断言，防止尺寸再次漂移。
 */
const avatars = readFileSync(new URL("./ChatAvatars.tsx", import.meta.url), "utf8");
const badge = readFileSync(new URL("./AgentIconBadge.tsx", import.meta.url), "utf8");

test("avatar size: assistant wrapper uses the same 24px box as the user avatar", () => {
  const wrapper = avatars.match(/className="([^"]+)"\s+data-chat-assistant-avatar="true"/)
    ?? avatars.match(/data-chat-assistant-avatar="true"[\s\S]{0,400}?className="([^"]+)"/);
  assert.ok(wrapper, "assistant avatar wrapper must exist");
  const cls = wrapper![1];
  assert.match(cls, /\bh-6\b/);
  assert.match(cls, /\bw-6\b/);
  assert.doesNotMatch(cls, /\bh-7\b|\bmt-0\.5\b/);
});

test("avatar size: AgentIconBadge sm renders a 24px box", () => {
  // 取出 badgeSize / transparentImageSize 两个三元表达式里 'sm' 分支的值
  const blocks = [
    badge.slice(badge.indexOf("const transparentImageSize"), badge.indexOf("const badgeSize")),
    badge.slice(badge.indexOf("const badgeSize"), badge.indexOf("const imageSize")),
  ];
  for (const block of blocks) {
    const hit = block.match(/size === 'sm'\s*\?\s*'([^']+)'/);
    assert.ok(hit, "each size map must have an sm branch");
    assert.match(hit![1], /\bh-6\b/, `sm branch "${hit![1]}" must be 24px`);
    assert.match(hit![1], /\bw-6\b/, `sm branch "${hit![1]}" must be 24px`);
  }
});
