import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { KeysSection } from "../components/settings/keys-section.tsx";
import { SetupKeysBody } from "../components/setup-dialog.tsx";
import { useModelCatalog } from "../components/model-catalog.ts";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { AntigravityConnection } from "../components/settings/antigravity-connection.tsx";
import type { AntigravityCommand, AntigravityStatus } from "../src/core/contracts/antigravity.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
const originalFetch = globalThis.fetch;
let root: Root;
let host: HTMLDivElement;
async function mount(children: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(children));
}
afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	globalThis.fetch = originalFetch;
});
function providerSwitch(name: string) {
	const control = host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`);
	assert.ok(control, `expected a switch for ${name}`);
	return control;
}
const click = (element: HTMLElement) => act(async () => element.click());
function Catalog() {
	const { catalog } = useModelCatalog();
	return <output>{catalog?.models.map(model => model.id).join(",")}</output>;
}
const disabled: AntigravityStatus = { enabled: false, state: "disabled", modelCount: 0, allowBackgroundUse: false };
const connected: AntigravityStatus = { enabled: true, state: "connected", modelCount: 1, allowBackgroundUse: false };
function server(initial: AntigravityStatus, onCommand: (command: AntigravityCommand, current: AntigravityStatus) => AntigravityStatus) {
	let status = initial;
	const commands: AntigravityCommand[] = [];
	globalThis.fetch = async (url, init) => {
		if (url === "/api/models") return Response.json({ models: status.state === "connected" ? [{ provider: "antigravity", id: "gemini-fixture" }] : [] });
		assert.equal(url, "/api/antigravity");
		assert.equal(init?.cache, "no-store");
		assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
		if (init?.method === "POST") {
			assert.equal(new Headers(init.headers).get("content-type"), "application/json");
			const command = JSON.parse(String(init.body)) as AntigravityCommand;
			commands.push(command);
			status = onCommand(command, status);
		}
		return Response.json(status);
	};
	return commands;
}

test("switching access updates the catalog without granting background consent or opening sign-in", async () => {
	const commands = server(disabled, command => command.op === "connect" ? connected : disabled);
	await mount(<><AntigravityConnection /><Catalog /></>);
	assert.deepEqual(commands, []);
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "gemini-fixture");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "true");
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.deepEqual(commands, [{ op: "connect" }, { op: "disconnect" }]);
});

for (const state of ["connected", "cli_missing", "auth_required", "signing_in", "checking", "quota", "timeout", "unavailable", "incompatible", "acp_unsupported"] as const) test(`enabled ${state} row remains just the name and one switch`, async () => {
	const commands = server({ ...connected, state, allowBackgroundUse: true }, () => assert.fail("must not change account or consent on mount"));
	await mount(<AntigravityConnection />);
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "true");
	assert.equal(host.textContent, "Antigravity");
	assert.equal(host.querySelectorAll("button, a").length, 1);
	assert.deepEqual(commands, []);
});

test("Settings Providers and first-run setup both offer the CLI connection without an API key", async () => {
	globalThis.fetch = async url => url === "/api/antigravity" ? Response.json(disabled) :
		Response.json(url === "/api/keys" ? { keys: [], providers: [] } : { settings: null });
	await mount(<InteractionLayersProvider><KeysSection /></InteractionLayersProvider>);
	for (const name of ["Claude Code", "Antigravity"]) {
		assert.ok(providerSwitch(name).closest('[data-testid="group-external-cli"]'));
		assert.equal(providerSwitch(name).getAttribute("aria-checked"), "false");
	}
	const setup = renderToStaticMarkup(<SetupKeysBody providers={[]} provider={null} value="" saving={false} error={null}
		menuOpen={false} onToggleMenu={() => {}} onPick={() => {}} onValue={() => {}} onSave={() => {}} menuAnchor={{ current: null }} />);
	const section = parseHTML(setup).document;
	for (const name of ["Claude Code", "Antigravity"]) {
		assert.ok(section.querySelector(`[role="switch"][aria-label="${name}"]`));
	}
});

test("a disconnect on another browser during a connect wins over the older reply to this browser", async () => {
	const reply = Promise.withResolvers<Response>();
	let saved = disabled;
	let notify!: (payload: string) => void;
	const connect = (): NotifySource => ({
		close() {}, onOpen() {}, onEvent(type, listener) { if (type === "subscriptions-changed") notify = listener; },
	});
	globalThis.fetch = async (_url, init) => init?.method === "POST" ? reply.promise : Response.json(saved);
	await mount(<ServerEventsProvider connect={connect}><AntigravityConnection /></ServerEventsProvider>);
	await click(providerSwitch("Antigravity"));
	await act(async () => {
		saved = disabled;
		notify("{}");
		reply.resolve(Response.json(connected));
	});
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.equal(host.querySelector('[role="switch"][aria-label="Allow Antigravity background use"]'), null);
});

test("an in-flight enable cannot be repeated and a rejected connect leaves Antigravity off", async () => {
	const reply = Promise.withResolvers<Response>();
	let writes = 0;
	globalThis.fetch = async (_url, init) => {
		if (init?.method !== "POST") return Response.json(disabled);
		writes++;
		return reply.promise;
	};
	await mount(<AntigravityConnection />);
	await click(providerSwitch("Antigravity"));
	assert.equal(providerSwitch("Antigravity").disabled, true);
	assert.equal(host.textContent, "Antigravity");
	await act(async () => { reply.resolve(new Response(null, { status: 503 })); });
	assert.equal(writes, 1);
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.ok(host.querySelector('[role="alert"].sr-only'));
	assert.equal(host.querySelectorAll("button, a").length, 1);
	await act(async () => { window.dispatchEvent(new window.Event("online")); });
	assert.equal(writes, 1, "reconnect reads status without enabling or starting sign-in");
	assert.equal(host.textContent, "Antigravity");
});
