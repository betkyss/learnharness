import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import type { ModelCatalogEntry, ModelCatalogHttpResponse } from "../src/core/index.ts";

// #1041: a model newer than the bundled catalog (GLM-5.4 on 0.7.0) must be
// reachable from the picker's no-match state, not only from Agent settings.

const model = (id: string): ModelCatalogEntry => ({
	id, provider: "zai", name: id.toUpperCase(), contextWindow: 200_000, maxTokens: 32_000,
	cost: { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 },
	input: ["text"], reasoning: true, supportedLevels: ["off", "high"],
});
const provider = { id: "zai", envVar: "ZAI_API_KEY", keyPresent: true };
const catalog = (ids: string[]): ModelCatalogHttpResponse => ({
	models: ids.map(model), defaults: null,
	rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, pdfReader: null, sideQuestion: null },
	slots: { strong: null, cheap: null, vision: null }, providers: [provider],
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

async function fixture(post: () => Response | Promise<Response>, {
	steps = false, get = () => catalog(["glm-5.3"]),
}: { steps?: boolean; get?: () => ModelCatalogHttpResponse | Promise<ModelCatalogHttpResponse> } = {}) {
	const { window: win, document: doc } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	Object.assign(doc, { oninput: null });
	win.innerWidth = 1280;
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	const requests: string[] = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement, Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			requests.push(`${init?.method ?? "GET"} ${url}`);
			assert.equal(url, "/api/models");
			return init?.method === "POST" ? post() : Response.json(await get());
		},
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const { useModelCatalog } = await import("../components/model-catalog.ts");
	const { getSwrData, SWR_KEYS, _resetSwrCacheForTests } = await import("../components/client-swr.ts");
	const { notifySettingsSaved } = await import("../components/settings-signal.ts");
	const { ModelMenuList } = await import("../components/settings/model-menu.tsx");
	const picked: string[] = [];
	function Picker() {
		const { catalog: current } = useModelCatalog();
		return <ModelMenuList models={current?.models} providers={current?.providers} effectiveProvider="zai" effectiveId={undefined} steps={steps} onPick={(entry) => picked.push(entry.id)} />;
	}
	const root = createRoot(doc.getElementById("root")!);
	await act(async () => { root.render(<Picker />); });
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		_resetSwrCacheForTests();
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return {
		requests, picked, notifySettingsSaved,
		hide: () => act(async () => { root.render(null); }),
		cached: () => getSwrData<ModelCatalogHttpResponse>(SWR_KEYS.models),
	};
}

const q = <T extends Element>(selector: string) => document.querySelector<T>(selector);
const optionIds = () => [...document.querySelectorAll('[data-testid="model-list"] button')].map((b) => b.getAttribute("data-testid"));
async function search(value: string) {
	const input = q<HTMLInputElement>('[data-testid="model-search"]')!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

async function key(target: Element, value: string) {
	const event = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key: value });
	await act(async () => { target.dispatchEvent(event); });
}

test("a no-match search offers an explicit keyboard-accessible refresh that surfaces the newer model in place", async () => {
	let finish!: (response: Response) => void;
	const f = await fixture(() => new Promise<Response>((resolve) => { finish = resolve; }));
	assert.deepEqual(optionIds(), ["model-option-glm-5_3"]);
	assert.equal(q('[data-testid="model-catalog-refresh"]'), null, "no refresh offer while results exist");

	await search("glm-5.4");
	assert.equal(optionIds().length, 0);
	assert.match(document.body.textContent!, /No models match\./);
	const button = q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!;
	assert.equal(button.textContent!.trim(), "Refresh");
	assert.equal(button.getAttribute("aria-label"), "Refresh model catalog");
	assert.equal(button.getAttribute("title"), "Refresh model catalog");
	assert.equal(button.querySelector("svg")?.getAttribute("aria-hidden"), "true");

	const input = q<HTMLInputElement>('[data-testid="model-search"]')!;
	assert.equal(document.activeElement, input);
	await key(input, "Enter");
	await key(input, "ArrowDown");
	assert.equal(document.activeElement, button);
	await key(button, "ArrowUp");
	assert.equal(document.activeElement, input);
	assert.deepEqual(f.requests, ["GET /api/models"], "typing, Enter and focus movement never refresh remotely");

	await key(input, "ArrowDown");
	assert.equal(document.activeElement, button);
	// Linkedom does not perform native Enter activation. Click the focused
	// native button as the browser would, rather than synthesizing a POST.
	await act(async () => { button.click(); });
	assert.equal(document.activeElement, input);
	assert.deepEqual(f.requests, ["GET /api/models", "POST /api/models"]);
	assert.equal(button.disabled, true);
	assert.equal(button.getAttribute("aria-busy"), "true");
	assert.ok(button.querySelector("svg")?.classList.contains("animate-spin"));
	assert.match(q('[role="status"]')!.textContent!, /Refreshing/);
	await search("glm-5.3");
	assert.equal(q('[data-testid="model-catalog-refresh"]'), null);
	await search("glm-5.4");
	assert.equal(q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!.disabled, true, "editing the query cannot re-enable an in-flight refresh");
	await key(input, "ArrowDown");
	assert.equal(document.activeElement, input);
	assert.deepEqual(f.requests, ["GET /api/models", "POST /api/models"]);

	await act(async () => { finish(Response.json({ outcome: "updated", catalog: catalog(["glm-5.3", "glm-5.4"]) })); });
	// The shared catalog republished; the open search kept its query and now matches.
	assert.equal(input.value, "glm-5.4");
	assert.equal(document.activeElement, input);
	assert.deepEqual(optionIds(), ["model-option-glm-5_4"]);
	await key(input, "Enter");
	assert.deepEqual(f.picked, ["glm-5.4"]);
});

test("a failed refresh says so and keeps the current catalog", async () => {
	await fixture(() => Response.json({}, { status: 502 }));
	await search("glm-9");
	await act(async () => { q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!.click(); });
	assert.match(q('[role="status"]')!.textContent!, /Could not refresh\. Your current catalog is still available\./);
	await search("glm");
	assert.deepEqual(optionIds(), ["model-option-glm-5_3"]);
});

for (const [outcome, message] of [
	["updated", "Model catalog updated."],
	["unchanged", "No catalog changes found."],
	["no-providers", "No configured providers support catalog refresh."],
] as const) test(`refresh outcome ${outcome} reports the result and allows another manual check`, async () => {
	const f = await fixture(() => Response.json({ outcome, catalog: catalog(["glm-5.3"]) }));
	await search("glm-9");
	const button = q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!;
	await act(async () => { button.click(); });
	assert.equal(q('[role="status"]')!.textContent, message);
	assert.equal(button.disabled, false);
	assert.deepEqual(f.requests, ["GET /api/models", "POST /api/models"]);
});

test("refresh is scoped to the selected provider's empty results, never the provider step", async () => {
	const body = catalog(["glm-5.3"]);
	body.providers.push({ id: "google", keyPresent: true, envVar: "GOOGLE_API_KEY" });
	const f = await fixture(() => { throw new Error("unexpected refresh"); }, { steps: true, get: () => body });
	const refresh = '[data-testid="model-catalog-refresh"]';
	assert.equal(q(refresh), null, "provider step offers no refresh even when a connected provider has no models");
	assert.equal(q('[data-testid="model-search"]'), null);
	await act(async () => { q<HTMLButtonElement>('[data-testid="model-provider-google"]')!.click(); });
	assert.deepEqual(optionIds(), [], "other providers' models are not shown");
	assert.ok(q(refresh), "an empty connected provider gets the action with no query");
	await act(async () => { q<HTMLButtonElement>('[aria-label="Back to providers"]')!.click(); });
	assert.equal(q(refresh), null);
	await act(async () => { q<HTMLButtonElement>('[data-testid="model-provider-zai"]')!.click(); });
	assert.deepEqual(optionIds(), ["model-option-glm-5_3"]);
	assert.equal(q(refresh), null);
	assert.deepEqual(f.requests, ["GET /api/models"]);
});

test("an in-flight refresh cannot revive disconnected auth after all catalog readers unmount", async () => {
	let finish!: (response: Response) => void;
	let finishReread!: (body: ModelCatalogHttpResponse) => void;
	const disconnected = { ...catalog([]), providers: [{ ...provider, keyPresent: false }] };
	let reads = 0;
	const f = await fixture(() => new Promise<Response>(resolve => { finish = resolve; }), {
		get: () => {
			if (++reads === 1) return catalog(["glm-5.3"]);
			if (reads === 2) return disconnected;
			return new Promise(resolve => { finishReread = resolve; });
		},
	});
	await search("glm-5.4");
	await act(async () => { q<HTMLButtonElement>('[data-testid="model-catalog-refresh"]')!.click(); });
	await f.hide();
	await act(async () => f.notifySettingsSaved("keys"));
	assert.deepEqual(f.cached(), disconnected);
	await act(async () => { finish(Response.json({ outcome: "updated", catalog: catalog(["glm-5.3", "glm-5.4"]) })); });
	assert.deepEqual(f.cached(), disconnected, "late response cannot republish model or connection metadata while the reread is pending");
	assert.deepEqual(f.requests, ["GET /api/models", "POST /api/models", "GET /api/models", "GET /api/models"]);
	await act(async () => { finishReread(disconnected); });
});
