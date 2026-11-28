import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { _resetSwrCacheForTests } from "../components/client-swr.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import type { AgentSettings, ModelCatalogEntry, ModelsSettings, UserSettings } from "../src/core/index.ts";
import { resolveSideQuestionSpec } from "../src/core/settings-resolution.ts";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
after(installModalDom(dom));
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLElement | undefined;

const gemini: ModelCatalogEntry = {
	id: "gemini-pro", name: "Gemini Pro", provider: "antigravity", reasoning: true,
	input: ["text", "image"], supportedLevels: ["low", "high"], cost: null, contextWindow: null, maxTokens: null,
};
const gpt: ModelCatalogEntry = { ...gemini, provider: "chatgpt", id: "gpt-6.2-astra", name: "GPT 6.2 Astra" };
const slots: ModelsSettings = {
	strong: { model: { provider: "google", id: "gemini-pro" }, thinkingLevel: "low" },
	cheap: { model: { provider: "chatgpt", id: "gpt-6.2-astra" }, thinkingLevel: "low", speed: "fast" },
	vision: { model: { provider: "google", id: "gemini-pro" }, thinkingLevel: "low", cacheRetention: "long" },
};

function element(id: string) {
	const button = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert.ok(button, id);
	return button;
}

async function click(id: string) {
	await act(async () => element(id).click());
}

function fixture(agent: AgentSettings) {
	const record: UserSettings = { version: 1, agent, models: slots };
	const catalog = {
		models: [gemini, { ...gemini, id: "text-only", input: ["text"] }, { ...gemini, provider: "google" }, gpt],
		providers: ["antigravity", "google", "chatgpt"].map(id => ({ id, envVar: "", keyPresent: true })),
		slots,
	};
	const writes: AgentSettings[] = [];
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings") return Response.json({ settings: record });
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings/agent") {
			assert.equal(init?.method, "PUT");
			const next: AgentSettings = JSON.parse(String(init.body));
			writes.push(next);
			record.agent = next;
			return Response.json({ settings: record });
		}
		if (input === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (input === "/api/settings/prompts") return Response.json({ teacher: [], prober: [], practice: [] });
		if (input === "/api/search") return Response.json({ available: false });
		throw new Error(`Unexpected request ${input}`);
	};
	return { record, writes };
}

async function mountSettings() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider><SettingsDialogBody initialSection="agent" onClose={() => {}} /></InteractionLayersProvider>));
}

async function closeSettings() {
	await act(async () => root?.unmount());
	root = undefined;
	host?.remove();
	_resetSwrCacheForTests();
}

afterEach(async () => {
	await closeSettings();
	globalThis.fetch = originalFetch;
});

test("every worker and side questions can save Gemini and its thinking level independently, then reopen that pair", async () => {
	const roles = ["researcher", "demoBuilder", "visualMaker", "extractor", "auditor", "pdfReader", "sideQuestion"] as const;
	const { record, writes } = fixture({ tools: { pdf: true }, workerRequestConcurrency: 2 });
	await mountSettings();
	assert.match(element("role-speed-researcher").textContent ?? "", /Fast.*Cheap/);
	await click("models-advanced");
	const selected = { model: { provider: "antigravity", id: "gemini-pro" }, thinkingLevel: "high" };
	for (const role of roles) {
		await click(`role-model-${role}`);
		await click("model-provider-antigravity");
		assert.equal(!!document.querySelector('[data-testid="model-option-text-only"]'), role !== "visualMaker" && role !== "pdfReader", role);
		await click("model-option-gemini-pro");
		assert.deepEqual(writes.at(-1)?.models?.[role]?.model, selected.model);
		assert.deepEqual([...document.querySelectorAll('[data-testid^="thinking-option-"]')].map(el => el.getAttribute("data-testid")), ["thinking-option-low", "thinking-option-high"]);
		await click("thinking-option-high");
		assert.deepEqual(record.agent?.models?.[role], selected);
		assert.equal(document.querySelector(`[data-testid="role-model-menu-${role}"]`), null);
	}
	assert.equal(writes.length, 2 * roles.length);
	assert.deepEqual(record.agent, { tools: { pdf: true }, workerRequestConcurrency: 2, models: Object.fromEntries(roles.map(role => [role, selected])) });
	assert.deepEqual(record.models, slots);
	await closeSettings();
	await mountSettings();
	await click("models-advanced");
	for (const role of roles) {
		await click(`role-model-${role}`);
		assert.equal(element("model-provider-antigravity").getAttribute("aria-pressed"), "true", role);
		assert.equal(element("thinking-option-high").getAttribute("aria-pressed"), "true", role);
		await click(`role-model-${role}`);
	}
});

test("returning to inheritance clears a role's model and level while keeping its compatible speed", async () => {
	const side = { model: { provider: "antigravity", id: "gemini-pro" }, thinkingLevel: "high" } as const;
	const { record } = fixture({ tools: { research: false }, models: {
		researcher: { model: { provider: "chatgpt", id: "gpt-6.2-astra" }, thinkingLevel: "high", speed: "ultrafast" },
		pdfReader: side, sideQuestion: side,
	} });
	await mountSettings();
	await click("models-advanced");
	await click("role-model-researcher");
	assert.match(element("model-inherit").textContent ?? "", /Use Cheap.*gpt-6.2-astra/);
	await click("model-inherit");
	assert.deepEqual(record.agent?.models?.researcher, { speed: "ultrafast" });
	assert.equal(document.querySelector('[data-testid="role-model-menu-researcher"]'), null);
	await click("role-model-researcher");
	assert.equal(element("model-inherit").getAttribute("aria-pressed"), "true");
	await click("thinking-option-high");
	assert.deepEqual(record.agent?.models?.researcher, { speed: "ultrafast", thinkingLevel: "high" }, "a level-only edit continues to follow the slot's model");
	await click("role-model-researcher");
	await click("model-inherit");
	await click("role-speed-researcher");
	await click("speed-option-inherit");
	assert.equal(record.agent?.models?.researcher, undefined);
	await click("role-model-pdfReader");
	assert.match(element("model-inherit").textContent ?? "", /Use Vision/);
	await click("model-inherit");
	await click("role-model-sideQuestion");
	assert.equal(element("model-inherit").textContent, "Use conversation model");
	await click("model-inherit");
	assert.equal(element("role-model-sideQuestion").textContent, "Use conversation model▾");
	const chat = { model: { provider: "fixture-chat", id: "session-pin" }, thinkingLevel: "low" } as const;
	assert.deepEqual(resolveSideQuestionSpec(chat, record), { ...chat.model, thinkingLevel: "low" });
	assert.equal(Object.keys(record.agent?.models ?? {}).length, 0);
	assert.deepEqual(record.agent?.tools, { research: false });
});

test("a tool edit made during a role save keeps both acknowledged changes", async () => {
	const { record, writes } = fixture({ tools: { research: false } });
	const fetchSettings = globalThis.fetch;
	let acknowledge!: () => void;
	const held = new Promise<void>(resolve => { acknowledge = resolve; });
	let calls = 0;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings/agent" && ++calls === 1) {
			const reply = await fetchSettings(input, init);
			await held;
			return reply;
		}
		return fetchSettings(input, init);
	};
	await mountSettings();
	await click("models-advanced");
	await click("role-model-researcher");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	await click("role-model-researcher");
	await click("toggle-graph-tools");
	await act(async () => acknowledge());
	assert.equal(writes.length, 2);
	assert.deepEqual(record.agent, { tools: { research: false }, graphTools: { enabled: false },
		models: { researcher: { model: { provider: "antigravity", id: "gemini-pro" } } } });
});

test("a tool edit queued behind a failed role save succeeds while the role keeps its model and reports the failure", async () => {
	const { record } = fixture({});
	const fetchSettings = globalThis.fetch;
	let rejectModel!: (response: Response) => void;
	const firstSave = new Promise<Response>(resolve => { rejectModel = resolve; });
	let calls = 0;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings/agent" && ++calls === 1) return firstSave;
		return fetchSettings(input, init);
	};
	await mountSettings();
	await click("models-advanced");
	await click("role-model-researcher");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	await click("role-model-researcher");
	await click("toggle-graph-tools");
	await act(async () => rejectModel(Response.json({ error: "Role model save failed" }, { status: 503 })));
	assert.deepEqual(record.agent, { graphTools: { enabled: false } });
	assert.equal(element("role-model-researcher").textContent, "Use Cheap▾");
	assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /save.*model|model.*save/i);
});

test("phone role picker advances to thinking after the model write succeeds and can retry a failed pick", async t => {
	const originalWidth = window.innerWidth;
	Object.assign(window, { innerWidth: 390 });
	t.after(() => { Object.assign(window, { innerWidth: originalWidth }); });
	const { record } = fixture({ models: { auditor: { thinkingLevel: "high" } } });
	const fetchSettings = globalThis.fetch;
	let respond!: (response: Response) => void;
	const firstSave = new Promise<Response>(resolve => { respond = resolve; });
	let attempts = 0;
	globalThis.fetch = async (input, init) => {
		if (input === "/api/settings/agent" && ++attempts === 1) return firstSave;
		return fetchSettings(input, init);
	};
	await mountSettings();
	await click("models-advanced");
	await click("role-model-pdfReader");
	const menu = element("role-model-menu-pdfReader");
	assert.equal(menu.querySelector('[data-testid="model-search"]'), null);
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	assert.equal(menu.querySelector('[data-testid="thinking-option-high"]'), null);
	assert.equal(element("model-option-gemini-pro").hasAttribute("disabled"), true);
	await act(async () => respond(Response.json({ error: "fixture connection failure" }, { status: 503 })));
	assert.equal(record.agent?.models?.pdfReader, undefined);
	assert.match(element("settings-dialog").textContent ?? "", /fixture connection failure/);
	await click("model-option-gemini-pro");
	assert.equal(menu.querySelector('[data-testid="model-search"]'), null);
	await click("thinking-option-high");
	assert.deepEqual(record.agent?.models, {
		auditor: { thinkingLevel: "high" },
		pdfReader: { model: { provider: "antigravity", id: "gemini-pro" }, thinkingLevel: "high" },
	});
	assert.equal(document.querySelector('[data-testid="role-model-menu-pdfReader"]'), null);
});

test("the phone thinking shortcut keeps the worker on its inherited model", async t => {
	const originalWidth = window.innerWidth;
	Object.assign(window, { innerWidth: 390 });
	t.after(() => { Object.assign(window, { innerWidth: originalWidth }); });
	const { record } = fixture({});
	await mountSettings();
	await click("models-advanced");
	await click("role-thinking-researcher");
	await click("thinking-option-high");
	assert.deepEqual(record.agent?.models?.researcher, { thinkingLevel: "high" });
});

test("side questions can return to a GPT conversation and retain their explicit speed when global Strong is Gemini", async () => {
	const { record } = fixture({ models: { sideQuestion: {
		model: { provider: "chatgpt", id: "gpt-6.2-astra" }, thinkingLevel: "high", speed: "ultrafast",
	} } });
	await mountSettings();
	await click("models-advanced");
	await click("role-model-sideQuestion");
	await click("model-inherit");
	assert.deepEqual(record.agent?.models?.sideQuestion, { speed: "ultrafast" });
	const chat = { model: { provider: "chatgpt", id: "gpt-6.2-astra" }, speed: "standard" } as const;
	assert.equal(resolveSideQuestionSpec(chat, record)?.speed, "ultrafast");
	await click("role-speed-sideQuestion");
	await click("speed-option-inherit");
	assert.equal(record.agent?.models?.sideQuestion, undefined);
	assert.equal(resolveSideQuestionSpec(chat, record)?.speed, "standard");
});
