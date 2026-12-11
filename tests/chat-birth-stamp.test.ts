import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-birth-stamp-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function post(settings?: unknown): Promise<Response> {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "teach me the chain rule", settings }),
	}));
}

const glm = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
const { resolveConversationSpec, resolveSlot } = await import("../src/core/settings-resolution.ts");

describe("new chat model selection", () => {
	it("follows Strong across profile changes until the chat has its own selection", async () => {
		writeSettings({ version: 1, models: { strong: { model: glm, thinkingLevel: "low" } } });
		const inherited = (await (await post({})).json()).id;
		const manual = (await (await post({ model: glm, thinkingLevel: "low" })).json()).id;
		const changed = { model: { provider: "chatgpt", id: "gpt-6.2-astra" }, thinkingLevel: "high", speed: "ultrafast" } as const;
		writeSettings({ version: 1, models: { strong: changed } });
		const current = resolveSlot(readSettings()?.models?.strong);
		assert.deepEqual(resolveConversationSpec(chatStore.getChat(inherited)?.settings, current),
			{ ...changed.model, thinkingLevel: "high", speed: "ultrafast" });
		assert.deepEqual(resolveConversationSpec(chatStore.getChat(manual)?.settings, current),
			{ ...glm, thinkingLevel: "low", speed: undefined });
	});

	it("rejects invalid overrides before creating a chat", async () => {
		const count = chatStore.listChats().length;
		assert.equal((await post({ model: { provider: "unknown", id: "missing" } })).status, 400);
		assert.equal((await post({ speed: "slow" })).status, 400);
		assert.equal(chatStore.listChats().length, count);
	});

	it("supports starting with no overrides and no profile configured", async () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		const res = await post();
		assert.equal(res.status, 200);
		assert.equal(chatStore.getChat((await res.json()).id)?.settings, undefined);
	});
});

describe("POST /api/chats — request bodies", () => {
	const postRaw = (body: string): Promise<Response> =>
		POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body }));

	it("a JSON null body is a 400 and creates no chat", async () => {
		const before = chatStore.listChats().length;
		const res = await postRaw("null");
		assert.equal(res.status, 400);
		assert.equal(chatStore.listChats().length, before);
	});

	it("an unparseable body still creates an untitled session", async () => {
		const res = await postRaw("{");
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chatStore.getChat(id)?.title, "Untitled session");
	});
});
