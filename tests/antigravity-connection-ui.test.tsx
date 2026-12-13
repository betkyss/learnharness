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
const disabled = { settings: { antigravity: { enabled: false } } };
const enabled = { settings: { antigravity: { enabled: true } } };
const installation: AntigravityStatus = { state: "meets-minimum", version: "1.5.28", minimumVersion: "1.5.28" };
const connected = { ...installation, modelCount: 1 };
const signedOut = { ...installation, catalogError: "Sign in to discover models." };
function button(text: string) {
	const control = Array.from(host.querySelectorAll("button")).find(node => node.textContent === text);
	assert.ok(control, `expected button ${text}`);
	return control;
}
function server(initial: AntigravityStatus, on = false) {
	const fixture = { status: initial, on, commands: [] as AntigravityCommand[], calls: [] as string[] };
	globalThis.fetch = async (url, init) => {
		fixture.calls.push(`${init?.method ?? "GET"} ${url}`);
		if (url === "/api/models") return Response.json({ models: fixture.on && fixture.status.modelCount ? [{ provider: "antigravity", id: "gemini-fixture" }] : [] });
		if (url === "/api/settings") return Response.json(fixture.on ? enabled : disabled);
		if (url === "/api/settings/antigravity") {
			assert.equal(init?.method, "PUT");
			const body = JSON.parse(String(init.body));
			assert.deepEqual(Object.keys(body), ["enabled"]);
			fixture.on = body.enabled;
			return Response.json(fixture.on ? enabled : disabled);
		}
		assert.ok(fixture.on, "disabled provider cannot probe");
		assert.ok(url === "/api/antigravity" || url === "/api/antigravity?refresh=cached");
		assert.equal(init?.cache, "no-store");
		assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
		if (init?.method === "POST") {
			assert.equal(new Headers(init.headers).get("content-type"), "application/json");
			const command = JSON.parse(String(init.body)) as AntigravityCommand;
			fixture.commands.push(command);
			fixture.status = command.op === "login" ? { ...signedOut, login: "signing_in" } : signedOut;
			return Response.json({ login: fixture.status.login ?? null });
		}
		return Response.json(fixture.status);
	};
	return fixture;
}

test("one app-wide switch saves before discovery, updates the shared catalog, and never opens sign-in", async () => {
	const fixture = server(connected);
	await mount(<><AntigravityConnection /><Catalog /></>);
	assert.equal(host.querySelectorAll('[role="switch"]').length, 1);
	assert.match(host.textContent!, /including background tasks/);
	assert.doesNotMatch(host.textContent!, /Check again/);
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "gemini-fixture");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "true");
	assert.ok(fixture.calls.indexOf("PUT /api/settings/antigravity") < fixture.calls.indexOf("GET /api/antigravity?refresh=cached"));
	assert.match(host.textContent!, /Version 1.5.28 · 1 model discovered/);
	assert.match(host.textContent!, /Actions already allowed by the CLI/);
	assert.doesNotMatch(host.textContent!, /Sign in with Google/);
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.doesNotMatch(host.textContent!, /Check again/);
	assert.deepEqual(fixture.commands, []);
});

test("update-required keeps login hidden, and explicit recheck refreshes version and models", async () => {
	const fixture = server({ ...installation, state: "update-required", version: "1.5.28-rc.1" }, true);
	await mount(<AntigravityConnection />);
	assert.match(host.textContent!, /Version 1.5.28-rc.1 · update required/);
	assert.doesNotMatch(host.textContent!, /Sign in with Google/);
	fixture.status = connected;
	await click(button("Check again"));
	assert.ok(fixture.calls.includes("GET /api/antigravity"));
	assert.match(host.textContent!, /1 model discovered/);
	assert.deepEqual(fixture.commands, []);
});

test("explicit Google login, cancellation and another browser completing sign-in refresh the External CLI status", async () => {
	const fixture = server(signedOut, true);
	let notify!: (payload: string) => void;
	const connect = (): NotifySource => ({
		close() {}, onOpen() {}, onEvent(type, listener) { if (type === "subscriptions-changed") notify = listener; },
	});
	await mount(<ServerEventsProvider connect={connect}><AntigravityConnection /></ServerEventsProvider>);
	assert.deepEqual(fixture.commands, []);
	await click(button("Sign in with Google"));
	assert.match(host.textContent!, /Complete Google sign-in/);
	assert.equal(host.querySelectorAll('[role="switch"]').length, 1);
	await click(button("Cancel sign-in"));
	assert.deepEqual(fixture.commands, [{ op: "login" }, { op: "cancel" }]);
	assert.match(host.textContent!, /Sign in with Google/);
	fixture.status = connected;
	await act(async () => notify("{}"));
	assert.match(host.textContent!, /1 model discovered/);
});

test("Settings Providers and first-run setup both offer the CLI connection without an API key", async () => {
	globalThis.fetch = async url => Response.json(url === "/api/keys" ? { keys: [], providers: [] } : { settings: null });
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

function pendingResponse() {
	let resolve!: (response: Response) => void;
	const promise = new Promise<Response>(done => { resolve = done; });
	return { promise, resolve };
}

test("a disconnect on another browser during a connect wins over the older reply to this browser", async () => {
	const reply = pendingResponse();
	let saved = disabled;
	let notify!: (payload: string) => void;
	const connect = (): NotifySource => ({
		close() {}, onOpen() {}, onEvent(type, listener) { if (type === "subscriptions-changed") notify = listener; },
	});
	globalThis.fetch = async (_url, init) => init?.method === "PUT" ? reply.promise : Response.json(saved);
	await mount(<ServerEventsProvider connect={connect}><AntigravityConnection /></ServerEventsProvider>);
	await click(providerSwitch("Antigravity"));
	await act(async () => {
		saved = disabled;
		notify("{}");
		reply.resolve(Response.json(enabled));
	});
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.equal(host.querySelector('[role="switch"][aria-label="Allow Antigravity background use"]'), null);
});

test("an in-flight enable cannot be repeated and a rejected connect leaves Antigravity off", async () => {
	const reply = pendingResponse();
	let writes = 0;
	globalThis.fetch = async (_url, init) => {
		if (init?.method !== "PUT") return Response.json(disabled);
		writes++;
		return reply.promise;
	};
	await mount(<AntigravityConnection />);
	await click(providerSwitch("Antigravity"));
	assert.equal(providerSwitch("Antigravity").disabled, true);
	assert.doesNotMatch(host.textContent!, /Check again/);
	await act(async () => { reply.resolve(new Response(null, { status: 503 })); });
	assert.equal(writes, 1);
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.ok(host.querySelector('[role="alert"].sr-only'));
	assert.equal(host.querySelectorAll("button, a").length, 1);
	await act(async () => { window.dispatchEvent(new window.Event("online")); });
	assert.equal(writes, 1, "reconnect reads status without enabling or starting sign-in");
	assert.doesNotMatch(host.textContent!, /Check again/);
});
