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
function button(text: string) {
	const found = Array.from(host.querySelectorAll("button")).find(button => button.textContent === text);
	assert.ok(found, `expected an action labelled ${text}`);
	return found;
}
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

test("Providers connects from a browser, refreshes the model menu, and requires a separate action for background use", async () => {
	const commands = server(disabled, (command, current) => {
		switch (command.op) {
			case "connect": return connected;
			case "consent": return { ...current, allowBackgroundUse: command.enabled };
			case "disconnect": return disabled;
			default: return assert.fail("unexpected browser command");
		}
	});
	await mount(<><AntigravityConnection /><Catalog /></>);
	assert.deepEqual(commands, []);
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "gemini-fixture");
	assert.match(host.querySelector('[role="status"]')?.textContent ?? "", /1 Gemini model$/);
	const toggle = providerSwitch("Allow Antigravity background use");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "true");
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	await click(toggle);
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	await click(providerSwitch("Antigravity"));
	assert.equal(host.querySelector("output")?.textContent, "");
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.deepEqual(commands, [{ op: "connect" }, { op: "consent", enabled: true }, { op: "disconnect" }]);
});

test("Providers offers installation, then prompts for sign-in on the machine that runs LearnHarness and allows cancellation", async () => {
	const missing: AntigravityStatus = { ...disabled, enabled: true, state: "cli_missing" };
	const authRequired: AntigravityStatus = { ...missing, state: "auth_required" };
	const commands = server(missing, (command, current) => {
		if (command.op === "refresh" || command.op === "cancel") return authRequired;
		if (command.op === "login") return { ...current, state: "signing_in" };
		return assert.fail("unexpected browser command");
	});
	await mount(<AntigravityConnection />);
	assert.match(host.querySelector("a")?.href ?? "", /^https:\/\/antigravity\.google\/docs\//);
	await click(button("Check again"));
	assert.match(host.textContent!, /machine running LearnHarness/);
	assert.equal(host.querySelector("code")?.textContent, "agy");
	await click(button("Sign in with Google"));
	assert.match(host.textContent!, /browser on the machine running LearnHarness/);
	await click(button("Cancel sign-in"));
	assert.ok(button("Sign in with Google"));
	assert.deepEqual(commands, [{ op: "refresh" }, { op: "login" }, { op: "cancel" }]);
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

test("a disconnect on another browser during a consent write wins over the older reply to this browser", async () => {
	const reply = Promise.withResolvers<Response>();
	let saved = connected;
	let notify!: (payload: string) => void;
	const connect = (): NotifySource => ({
		close() {}, onOpen() {}, onEvent(type, listener) { if (type === "subscriptions-changed") notify = listener; },
	});
	globalThis.fetch = async (_url, init) => init?.method === "POST" ? reply.promise : Response.json(saved);
	await mount(<ServerEventsProvider connect={connect}><AntigravityConnection /></ServerEventsProvider>);
	await click(providerSwitch("Allow Antigravity background use"));
	await act(async () => {
		saved = disabled;
		notify("{}");
		reply.resolve(Response.json({ ...connected, allowBackgroundUse: true }));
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
	assert.equal(host.querySelector('[role="status"]')?.textContent, "Enabling…");
	await act(async () => { reply.resolve(new Response(null, { status: 503 })); });
	assert.equal(writes, 1);
	assert.equal(providerSwitch("Antigravity").getAttribute("aria-checked"), "false");
	assert.ok(host.querySelector('[role="alert"]'));
	await click(button("Retry"));
	assert.equal(writes, 1, "retry reads status without enabling or starting sign-in");
	assert.equal(host.querySelector('[role="alert"]'), null);
});
