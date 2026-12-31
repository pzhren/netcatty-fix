import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "../../application/i18n/I18nProvider.tsx";
import type { ChatMessage } from "../../infrastructure/ai/types.ts";
import ChatMessageList from "./ChatMessageList.tsx";
import { TooltipProvider } from "../ui/tooltip.tsx";
import {
  USER_AVATAR_CHOICES,
  isImageAvatar,
  readUserAvatar,
  writeUserAvatar,
} from "./ChatAvatars.tsx";

const messages: ChatMessage[] = [
  { id: "user-1", role: "user", content: "hello", timestamp: 1 },
  { id: "assistant-1", role: "assistant", content: "hi there", timestamp: 2 },
];

function render(agent?: { type: "builtin" | "external"; name: string; id?: string; command?: string }) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { locale: "en" },
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ChatMessageList, { messages, assistantAgent: agent }),
      ),
    ),
  );
}

test("chat avatars: both user and assistant rows carry avatars", () => {
  const markup = render({ type: "builtin", name: "Catty Agent" });
  assert.match(markup, /data-chat-avatar-row="user"/);
  assert.match(markup, /data-chat-avatar-row="assistant"/);
  assert.match(markup, /data-chat-user-avatar="true"/);
  assert.match(markup, /data-chat-assistant-avatar="true"/);
  // default emoji
  assert.match(markup, /🙂/);
  // built-in agent badge
  assert.match(markup, /data-agent-badge=""/);
});

test("chat avatars: assistant avatar has no bubble background", () => {
  const markup = render({ type: "builtin", name: "Catty Agent" });
  // 2026-12-08 user request: the assistant avatar is the bare brand icon.
  assert.match(markup, /data-agent-badge-transparent="true"/);
  const assistantBadge = markup.match(/data-agent-badge=""><img|data-agent-badge-transparent="true"[^>]*class="([^"]*)"/);
  assert.ok(assistantBadge, "assistant badge element must render");
  const classes = assistantBadge[1] ?? "";
  assert.match(classes, /bg-transparent/);
  assert.doesNotMatch(classes, /bg-white|bg-violet|bg-emerald|bg-orange|bg-sky/);
});

test("chat avatars: user avatar has no background or border (2026-12-22)", () => {
  const markup = render({ type: "builtin", name: "Catty Agent" });
  const hit = markup.match(/data-chat-user-avatar="true"[^>]*class="([^"]*)"/)
    ?? markup.match(/class="([^"]*)"[^>]*data-chat-user-avatar="true"/);
  assert.ok(hit, "user avatar element must render");
  const classes = hit[1] ?? "";
  assert.match(classes, /bg-transparent/);
  assert.doesNotMatch(classes, /bg-muted|bg-accent|border-border\/50/);
});

test("chat avatars: messages, ids and content survive the avatar row wrapper", () => {
  const markup = render();
  assert.match(markup, /hello/);
  assert.match(markup, /hi there/);
  // dom id used for chat jump nav stays on the row
  assert.match(markup, /id="[^"]*user-1/);
  assert.match(markup, /id="[^"]*assistant-1/);
  // no avatars on tool/system rows (none in this fixture, so counts are 1/1)
  assert.equal((markup.match(/data-chat-user-avatar="true"/g) ?? []).length, 1);
  assert.equal((markup.match(/data-chat-assistant-avatar="true"/g) ?? []).length, 1);
});

test("chat avatars: user and assistant avatars share the same 24px box", () => {
  const markup = render({ type: "builtin", name: "Catty Agent" });
  const right = (pattern: RegExp) => {
    const hit = markup.match(pattern);
    return hit ? hit[1] : null;
  };
  // 2026-12-09 user report: the two avatars looked different sizes.
  const userClasses = right(/data-chat-user-avatar="true"[^>]*class="([^"]*)"/)
    ?? right(/class="([^"]*)"[^>]*data-chat-user-avatar="true"/);
  const assistantClasses = right(/data-chat-assistant-avatar="true"[^>]*class="([^"]*)"/)
    ?? right(/class="([^"]*)"[^>]*data-chat-assistant-avatar="true"/);
  assert.ok(userClasses, "user avatar element must render");
  assert.ok(assistantClasses, "assistant avatar element must render");
  for (const cls of [userClasses!, assistantClasses!]) {
    assert.match(cls, /\bh-6\b/);
    assert.match(cls, /\bw-6\b/);
    assert.doesNotMatch(cls, /\bh-7\b|\bw-7\b/);
  }
  // 去掉此前多出来的 mt-0.5，两行头像顶部必须对齐
  assert.doesNotMatch(assistantClasses!, /\bmt-0\.5\b/);
});

test("chat avatars: external agent icon source reaches the badge", () => {
  const source = render({ type: "external", name: "Codex", id: "codex-1", command: "codex" });
  assert.match(source, /data-agent-badge=""/);
});

test("chat avatars: picker exposes a non-empty emoji choice set", () => {
  assert.ok(USER_AVATAR_CHOICES.length >= 8);
  assert.ok(USER_AVATAR_CHOICES.includes("🙂"));
});

test("chat avatars: avatar storage persists a valid choice and clears the default", () => {
	const globalWindow = globalThis as typeof globalThis & { window?: unknown };
	const previousWindow = globalWindow.window;
	globalWindow.window = globalThis;
	const localStorage = new Map<string, string>();
	const storage = {
		getItem: (key: string) => localStorage.get(key) ?? null,
		setItem: (key: string, value: string) => localStorage.set(key, value),
		removeItem: (key: string) => localStorage.delete(key),
	};
	Reflect.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: storage,
	});
	Reflect.defineProperty(globalWindow.window!, "localStorage", {
		configurable: true,
		value: storage,
	});

	try {
		writeUserAvatar("😎");
		assert.equal(readUserAvatar(), "😎");

		writeUserAvatar("🙂");
		assert.equal(readUserAvatar(), "🙂");

		writeUserAvatar("😎");
	} finally {
		if (previousWindow === undefined) {
			delete globalWindow.window;
		} else {
			globalWindow.window = previousWindow;
		}
	}
});

test("chat avatars: image dataURL avatars persist and validate", () => {
	const globalWindow = globalThis as typeof globalThis & { window?: unknown };
		const previousWindow = globalWindow.window;
		globalWindow.window = globalThis;
		const localStorage = new Map<string, string>();
		const storage = {
			getItem: (key: string) => localStorage.get(key) ?? null,
			setItem: (key: string, value: string) => localStorage.set(key, value),
			removeItem: (key: string) => localStorage.delete(key),
		};
		Reflect.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: storage,
		});
		Reflect.defineProperty(globalWindow.window!, "localStorage", {
			configurable: true,
			value: storage,
		});

		const smallImage = "data:image/png;base64,iVBORw0KGgo=";
		const oversized = "data:image/png;base64," + "A".repeat(300_000);

		try {
			assert.ok(isImageAvatar(smallImage));
			assert.ok(!isImageAvatar("😎"));
			assert.ok(!isImageAvatar(oversized));
			assert.ok(!isImageAvatar("data:text/html;base64,xxx"));

			writeUserAvatar(smallImage);
			assert.equal(readUserAvatar(), smallImage);

			// oversized/invalid stored values fall back to the default emoji
			storage.getItem = () => oversized;
			assert.equal(readUserAvatar(), "🙂");
			storage.getItem = (key: string) => localStorage.get(key) ?? null;

			// non-image dataURL is also rejected
			storage.getItem = () => "data:text/html;base64,xxx";
			assert.equal(readUserAvatar(), "🙂");
		} finally {
			if (previousWindow === undefined) {
				delete globalWindow.window;
			} else {
				globalWindow.window = previousWindow;
			}
		}
});
