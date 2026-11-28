import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginStandardComposer } from "../components/plugin-composer.tsx";
import { PluginModelPicker, PluginThinkingPicker } from "../components/plugin-model-picker.tsx";
import { MobileSessionControl, MobileSessionSheetBody } from "../components/mobile-session-sheet.tsx";
import { ModelControl } from "../components/model-picker.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { _resetSwrCacheForTests } from "../components/client-swr.ts";
import { installModalDom } from "./modal-dom.ts";
import type { ChatSettings, ModelCatalogEntry } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	React, window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
});
const restoreDom = installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const originalFetch = globalThis.fetch;
let root: Root;
let host: HTMLElement;

function makeModel(provider: string, supportedLevels: ModelCatalogEntry["supportedLevels"]): ModelCatalogEntry {
	return { provider, id: "gemini-pro", name: "Gemini Pro", input: ["text", "image"], supportedLevels,
		reasoning: true, cost: null, maxTokens: null, contextWindow: null };
}
const google = makeModel("google", ["low", "high"]);
const antigravity = makeModel("antigravity", ["medium", "xhigh"]);
const initial: ChatSettings = { model: { provider: google.provider, id: google.id }, thinkingLevel: "low" };
const catalog = {
	models: [google, antigravity],
	providers: [{ id: "google", keyPresent: true }, { id: "antigravity", keyPresent: true }],
	slots: { strong: initial, cheap: null, vision: null },
};
function button(id: string) {
	const el = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
	assert.ok(el, `visible button ${id}`);
	return el;
}
async function click(id: string) { await act(async () => { button(id).click(); }); }
function request() {
	let resolve!: (body: Response) => void;
	const promise = new Promise<Response>(done => { resolve = done; });
	return { promise, resolve };
}
async function mount(element: React.ReactNode) {
	host = document.createElement("div"); document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root.render(<InteractionLayersProvider>{element}</InteractionLayersProvider>));
}
afterEach(async () => {
	await act(async () => root?.unmount());
	await new Promise<void>(done => setTimeout(done, 0)); // Flush the modal's deferred focus return before restoring the DOM.
	host?.remove();
	_resetSwrCacheForTests();
	globalThis.fetch = originalFetch;
});
after(restoreDom);

test("session model and thinking use the acknowledged provider even when an older settings read finishes late", async () => {
	const lateRead = request();
	const modelSave = request();
	const writes: ChatSettings[] = [];
	let reads = 0;
	globalThis.fetch = async (input, init) => {
		switch (input) {
			case "/api/models": return Response.json(catalog);
			case "/api/settings": return Response.json({ settings: { models: { strong: initial } } });
			case "/api/chats/ui?view=settings":
				return ++reads === 1 ? Response.json({ settings: initial }) : lateRead.promise;
			case "/api/chats/ui/settings": {
				const body = JSON.parse(String(init?.body)) as ChatSettings;
				writes.push(body);
				return writes.length === 1 ? modelSave.promise : Response.json({ settings: body });
			}
			default: throw new Error(`unexpected fixture URL ${input}`);
		}
	};
	await mount(<ModelControl chatId="ui" />);
	await act(async () => notifySettingsSaved("models"));
	await click("stats-model");
	await click("model-provider-antigravity");
	assert.equal(document.querySelector('[data-testid="thinking-option-low"]'), null);
	await click("model-option-gemini-pro");
	assert.deepEqual(writes[0]?.model, { provider: "antigravity", id: "gemini-pro" });
	assert.equal(button("model-option-gemini-pro").disabled, true);
	await act(async () => modelSave.resolve(Response.json({ settings: { model: writes[0]!.model, thinkingLevel: "medium" } })));
	await act(async () => lateRead.resolve(Response.json({ settings: initial })));
	assert.equal(button("thinking-option-medium").getAttribute("aria-pressed"), "true");
	assert.equal(document.querySelector('[data-testid="thinking-option-low"]'), null);
	await click("thinking-option-xhigh");
	assert.deepEqual(writes[1], { model: { provider: "antigravity", id: "gemini-pro" }, thinkingLevel: "xhigh" });
	assert.equal(button("stats-thinking").textContent, "xhigh▾");
});


async function openPluginModelMenu() {
	const trigger = document.querySelector<HTMLButtonElement>('[data-plugin-model-picker] button');
	assert.ok(trigger);
	await act(async () => trigger.click());
}

test("a standard plugin composer changes the controlled provider and offers its supported thinking levels in the model menu", async () => {
	globalThis.fetch = async input => input === "/api/models" ? Response.json(catalog) : Response.json({ keys: [], settings: {} });
	const choices: ChatSettings[] = [];
	function Plugin() {
		const [model, setModel] = React.useState(initial.model);
		const [level, setLevel] = React.useState(initial.thinkingLevel);
		return <PluginStandardComposer
			composer={{ value: "", onChange() {}, onSend() {}, autoFocus: false }}
			dictation={{ disabled: true, onTranscript() {} }}
			model={{ value: model, onChange: value => { choices.push({ model: value }); setModel(value); setLevel(undefined); } }}
			thinking={{ model, value: level, onChange: value => { choices.push({ model, thinkingLevel: value }); setLevel(value); } }}
		/>;
	}
	await mount(<Plugin />);
	await openPluginModelMenu();
	assert.equal(button("thinking-option-low").getAttribute("aria-pressed"), "true");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	await click("thinking-option-xhigh");
	assert.deepEqual(choices, [
		{ model: { provider: "antigravity", id: "gemini-pro" } },
		{ model: { provider: "antigravity", id: "gemini-pro" }, thinkingLevel: "xhigh" },
	]);
	assert.equal(document.querySelector('[data-testid="plugin-model-menu"]'), null);
	await openPluginModelMenu();
	assert.equal(button("model-provider-antigravity").getAttribute("aria-pressed"), "true");
	assert.equal(button("thinking-option-xhigh").getAttribute("aria-pressed"), "true");
});

test("a standalone plugin model picker keeps a rejected change editable and returns only the provider and id", async () => {
	const fakeCatalog = { ...catalog, providers: [...catalog.providers, { id: "offline", keyPresent: false }],
		models: [...catalog.models, makeModel("offline", ["off"])] };
	globalThis.fetch = async () => Response.json(fakeCatalog);
	let reject = true;
	const picks: ChatSettings["model"][] = [];
	await mount(<PluginModelPicker value={initial.model} onChange={async value => {
		if (reject) throw new Error("Plugin storage unavailable");
		picks.push(value);
	}} />);
	await openPluginModelMenu();
	assert.ok(!document.querySelector('[data-testid="model-provider-offline"]'), "offline catalog rows are not selectable");
	assert.ok(!document.querySelector('[aria-label="Thinking"]'), "standalone model callbacks accept only a model");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	assert.equal(document.querySelector('[role="alert"]')?.textContent, "Plugin storage unavailable");
	reject = false;
	await click("model-option-gemini-pro");
	assert.deepEqual(picks, [{ provider: "antigravity", id: "gemini-pro" }]);
	assert.equal(document.querySelector('[data-testid="plugin-model-menu"]'), null);
});


test("a new session draft retains the nearest supported thinking preference across providers", async () => {
	const strong = { ...initial, thinkingLevel: "high" } as const;
	globalThis.fetch = async input => input === "/api/models"
		? Response.json({ ...catalog, slots: { ...catalog.slots, strong } })
		: Response.json({ settings: { models: { strong } } });
	const changes: ChatSettings[] = [];
	function Draft() {
		const [settings, setSettings] = React.useState<ChatSettings>({});
		return <MobileSessionControl draft={{ settings, onChange: next => { changes.push(next); setSettings(next); } }} />;
	}
	await mount(<Draft />);
	await click("mobile-session-settings-trigger");
	assert.equal(button("model-inherit").getAttribute("aria-pressed"), "true");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	assert.equal(changes.at(-1)?.thinkingLevel, "xhigh");
	assert.equal(button("thinking-option-xhigh").getAttribute("aria-pressed"), "true");
	await click("model-inherit");
	assert.deepEqual(changes.at(-1), {});
});


test("swiping a scrolled model list on the phone keeps the sheet open until the list is back at its top", async () => {
	let closed = 0;
	await mount(<MobileSessionSheetBody
		modelMenu={{ models: [google], providers: catalog.providers, effectiveProvider: "google", effectiveId: "gemini-pro", onPick() {} }}
		pending={false} error={null} speedValue={undefined} inheritedSpeed={undefined} onPickSpeed={() => {}}
		contextTokens={null} cliContextWindow={null} turns={[]} onClose={() => closed++} />);
	await click("model-provider-google");
	const list = document.querySelector<HTMLElement>('[data-testid="model-list"]')!;
	async function swipe() {
		await act(async () => {
			for (const [type, y] of [["touchstart", 100], ["touchmove", 220], ["touchend", 220]] as const) {
				const event = new dom.window.Event(type, { bubbles: true });
				Object.assign(event, { touches: type === "touchend" ? [] : [{ clientX: 180, clientY: y }] });
				list.dispatchEvent(event);
			}
		});
	}
	list.scrollTop = 120;
	await swipe();
	assert.equal(closed, 0, "a swipe inside scrolled results belongs to the list");
	list.scrollTop = 0;
	await swipe();
	assert.equal(closed, 1, "the original sheet pull-to-dismiss still works at the top");
});


test("a standalone plugin keeps its stored thinking label when its connection is lost", async () => {
	globalThis.fetch = async () => Response.json({ ...catalog, providers: [{ id: "google", keyPresent: false }] });
	await mount(<PluginThinkingPicker model={initial.model} value={initial.thinkingLevel} onChange={() => assert.fail("disconnected model must not write")} />);
	const trigger = document.querySelector<HTMLButtonElement>('[data-plugin-thinking-picker] button')!;
	assert.match(trigger.textContent ?? "", /low/);
	await act(async () => trigger.click());
	assert.equal(document.querySelectorAll('[data-testid^="thinking-option-"]').length, 0);
});

test("a failed phone model override leaves the inherited model and provider step navigation intact", async () => {
	const previousWidth = window.innerWidth;
	Object.assign(window, { innerWidth: 390 });
	try {
		globalThis.fetch = async (input, init) => {
			if (input === "/api/models") return Response.json(catalog);
			if (input === "/api/settings") return Response.json({ settings: { models: { strong: initial } } });
			if (input === "/api/chats/inherited?view=settings") return Response.json({ settings: {} });
			assert.equal(init?.method, "PUT");
			return Response.json({ error: "Settings write rejected" }, { status: 409 });
		};
		await mount(<MobileSessionControl chatId="inherited" />);
		await click("mobile-session-settings-trigger");
		assert.equal(button("model-inherit").getAttribute("aria-pressed"), "true");
		await click("model-provider-google");
		await click("model-option-gemini-pro");
		assert.equal(document.querySelector('[role="alert"]')?.textContent, "Settings write rejected");
		assert.ok(document.querySelector('[data-testid="model-search"]'), "an unconfirmed override remains on the model step");
		assert.equal(document.querySelectorAll('[data-testid^="thinking-option-"]').length, 0);
	} finally {
		Object.assign(window, { innerWidth: previousWidth });
	}
});

test("a session retains its confirmed selection on a successful HTTP response missing the stored settings", async () => {
	globalThis.fetch = async input => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: { strong: initial } } });
		if (input === "/api/chats/ack?view=settings") return Response.json({ settings: initial });
		return Response.json({});
	};
	await mount(<ModelControl chatId="ack" />);
	await click("stats-model");
	await click("model-provider-antigravity");
	await click("model-option-gemini-pro");
	assert.match(document.querySelector('[data-testid="model-menu"]')?.textContent ?? "", /confirm/i);
	await click("stats-model"); await click("stats-model");
	assert.equal(button("model-provider-google").getAttribute("aria-pressed"), "true");
});

test("a plugin that enables thinking on its first accepted model continues to the level step", async () => {
	const previousWidth = window.innerWidth;
	Object.assign(window, { innerWidth: 390 });
	try {
		globalThis.fetch = async input => input === "/api/models" ? Response.json(catalog) : Response.json({ keys: [], settings: {} });
		function Plugin() {
			const [model, setModel] = React.useState<ChatSettings["model"]>();
			return <PluginStandardComposer composer={{ value: "", autoFocus: false, onChange() {}, onSend() {} }}
				model={{ value: model, onChange: setModel }} thinking={{ model, value: undefined, disabled: !model, onChange() {} }}
				dictation={{ disabled: true, onTranscript() {} }} />;
		}
		await mount(<Plugin />);
		await openPluginModelMenu();
		await click("model-provider-antigravity");
		await click("model-option-gemini-pro");
		assert.ok(document.querySelector('[data-testid="thinking-option-xhigh"]'), "the first confirmed model exposes its newly enabled levels");
	} finally {
		Object.assign(window, { innerWidth: previousWidth });
	}
});

for (const kind of ["model", "thinking"] as const) test(`a late plugin ${kind} save leaves the newly opened picker active`, async () => {
	globalThis.fetch = async () => Response.json(catalog);
	const pending = request();
	const save = async () => { await pending.promise; };
	await mount(kind === "model"
		? <PluginModelPicker value={initial.model} onChange={save} />
		: <PluginThinkingPicker model={initial.model} value="low" onChange={save} />);
	const trigger = document.querySelector<HTMLButtonElement>(`[data-plugin-${kind}-picker] button`)!;
	const toggle = () => act(async () => trigger.click());
	await toggle();
	await click(kind === "model" ? "model-option-gemini-pro" : "thinking-option-high");
	await toggle();
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	await toggle();
	await act(async () => pending.resolve(Response.json({})));
	assert.equal(trigger.getAttribute("aria-expanded"), "true");
});

test("phone provider and thinking buttons support wrapping Arrow keys and Home/End", async () => {
	await mount(<MobileSessionSheetBody
		modelMenu={{ models: catalog.models, providers: catalog.providers, effectiveProvider: "google", effectiveId: "gemini-pro",
			onPick() {}, reasoning: { effectiveLevel: "low", onPick() {} } }}
		pending={false} error={null} speedValue={undefined} inheritedSpeed={undefined} onPickSpeed={() => {}}
		contextTokens={null} cliContextWindow={null} turns={[]} onClose={() => {}} />);
	async function key(key: string) {
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key });
			document.activeElement!.dispatchEvent(event);
		});
	}
	button("mobile-session-sheet-close").focus();
	await key("ArrowDown");
	assert.equal(document.activeElement?.getAttribute("data-testid"), "model-provider-antigravity");
	await key("End");
	assert.equal(document.activeElement?.getAttribute("data-testid"), "model-provider-google");
	await key("ArrowDown");
	assert.equal(document.activeElement?.getAttribute("data-testid"), "model-provider-antigravity");
	await click("model-provider-google");
	await click("model-option-gemini-pro");
	await key("End");
	assert.equal(document.activeElement?.getAttribute("data-testid"), "thinking-option-high");
	await key("Home");
	assert.equal(document.activeElement?.getAttribute("data-testid"), "thinking-option-low");
});
