import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-iphone-appearance-"));
process.env.LH_DATA_DIR = data;
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { GET } = await import("../app/api/settings/route.ts");
const themes = await import("../app/api/themes/route.ts");
const { DELETE } = await import("../app/api/themes/[id]/route.ts");
const { readThemeBoot, readSettingsRecord } = await import("../src/server/index.ts");
const { BUILTIN_THEMES } = await import("../src/core/index.ts");
beforeEach(() => { fs.rmSync(data, { recursive: true, force: true }); fs.mkdirSync(data); });
after(() => fs.rmSync(data, { recursive: true, force: true }));

function request(phone: boolean, url: string, method = "GET", body?: unknown) {
	return new Request("http://localhost" + url, {
		method, headers: { "user-agent": phone ? "Mozilla/5.0 (iPhone; CPU iPhone OS like Mac OS X)" : "Macintosh",
			"content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
	});
}
const put = (phone: boolean, body: unknown, section = "appearance") =>
	PUT(request(phone, "/api/settings/" + section, "PUT", body), { params: Promise.resolve({ section }) });
const get = async (phone: boolean) => (await (await GET(request(phone, "/api/settings"))).json()).settings.appearance;

test("the phone inherits each untouched leaf, persists its own edits, and releases a cleared override", async () => {
	const base = { proseFontSize: 16, theme: "default", colors: { accent: "#abcdef", surface: "#222222" } };
	assert.equal((await put(false, base)).status, 200);
	const before = await get(true);
	// The desktop edits another color while the phone dialog is open.
	await put(false, { ...base, colors: { ...base.colors, surface: "#333333" } });
	assert.equal((await put(true, { previous: before, next: { ...before, proseFontSize: 12, colors: { ...before.colors, accent: "#123456" } } })).status, 200);
	assert.equal(readSettingsRecord()?.appearance?.proseFontSize, 16);
	const phone = await get(true);
	assert.equal(phone.proseFontSize, 12);
	assert.equal(phone.colors.surface, "#333333");
	assert.equal(phone.colors.accent, "#123456");
	await put(false, { ...base, proseFontSize: 20, theme: "catppuccin-latte" });
	assert.equal(readThemeBoot(true).appearance?.proseFontSize, 12);
	assert.equal(readThemeBoot(true).theme.id, "catppuccin-latte");
	const reply = await (await put(true, {}, "graph")).json();
	assert.equal(reply.settings.appearance.proseFontSize, 12);
	assert.equal(readSettingsRecord()?.appearance?.proseFontSize, 20);
	const current = await get(true);
	await put(true, { previous: current, next: { ...current, proseFontSize: undefined, colors: undefined } });
	assert.deepEqual(await get(true), await get(false));
	assert.equal((await put(true, { previous: {}, next: { proseFontSize: 100 } })).status, 400);
});

test("the phone inherits and overrides expandByDefault keys independently from the desktop", async () => {
	const base = { expandByDefault: { userThinking: true, why: false, agentThinking: false } };
	assert.equal((await put(false, base)).status, 200);
	const before = await get(true);
	assert.deepEqual(before.expandByDefault, { userThinking: true, why: false, agentThinking: false });
	// Desktop flips agentThinking while phone dialog is open; phone only flips why.
	await put(false, { expandByDefault: { userThinking: true, why: false, agentThinking: true } });
	assert.equal(
		(await put(true, { previous: before, next: { ...before, expandByDefault: { ...before.expandByDefault, why: true } } })).status,
		200,
	);
	assert.deepEqual(readSettingsRecord()?.appearance?.expandByDefault, { userThinking: true, why: false, agentThinking: true });
	assert.deepEqual((await get(true)).expandByDefault, { userThinking: true, why: true, agentThinking: true });
	// Desktop toggles userThinking off; phone inherits it while keeping its own why=true override.
	await put(false, { expandByDefault: { userThinking: false, why: false, agentThinking: true } });
	assert.deepEqual((await get(true)).expandByDefault, { userThinking: false, why: true, agentThinking: true });
	// Clearing the phone's expandByDefault override restores full desktop inheritance.
	const current = await get(true);
	await put(true, { previous: current, next: { ...current, expandByDefault: undefined } });
	assert.deepEqual(await get(true), await get(false));
});

test("iPhone theme imports, selections and removals are isolated from the desktop library", async () => {
	const preset = BUILTIN_THEMES[0]!;
	const create = async (phone: boolean, name: string) => (await (await themes.POST(request(phone, "/api/themes", "POST", { ...preset, name }))).json()).theme.id;
	const list = async (phone: boolean) => (await (await themes.GET(request(phone, "/api/themes"))).json()).themes.map((theme: { id: string }) => theme.id);
	const shared = await create(false, "Desktop palette");
	await put(false, { theme: shared });
	const local = await create(true, "Phone palette");
	assert((await list(true)).includes(shared));
	assert(!(await list(false)).includes(local));
	await put(true, { theme: local });
	assert.equal(readThemeBoot(true).theme.id, local);
	assert.equal(readThemeBoot().theme.id, shared);
	await DELETE(request(true, "/api/themes/" + shared, "DELETE"), { params: Promise.resolve({ id: shared }) });
	assert(!(await list(true)).includes(shared));
	assert((await list(false)).includes(shared));
	await DELETE(request(true, "/api/themes/" + local, "DELETE"), { params: Promise.resolve({ id: local }) });
	assert.equal(readThemeBoot(true).theme.id, "default");
	assert.equal(readThemeBoot().theme.id, shared);
});
