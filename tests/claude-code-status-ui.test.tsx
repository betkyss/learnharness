import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ClaudeCodeInstallationStatus } from "../components/settings/claude-code-status.tsx";
import { useModelCatalog } from "../components/model-catalog.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
function fixture(enabled = true, failSave = false) {
	const calls: string[] = [];
	let on = enabled;
	globalThis.fetch = (async (url, init) => {
		calls.push(`${init?.method ?? "GET"} ${url}`);
		if (url === "/api/settings") return Response.json({ settings: { version: 1, claudeCode: { enabled: on } } });
		if (url === "/api/settings/claudeCode") {
			assert.equal(init?.method, "PUT"); assert.equal(new Headers(init.headers).get("Content-Type"), "application/json");
			if (failSave) return new Response(null, { status: 500 });
			on = JSON.parse(String(init.body)).enabled;
			return Response.json({ settings: { version: 1, claudeCode: { enabled: on } } });
		}
		if (url === "/api/models") return Response.json({ models: on ? [{ provider: "claude-code", id: "sonnet" }] : [] });
		return assert.fail(`unexpected ${url}`);
	}) as typeof fetch;
	return calls;
}
async function mount(extra?: React.ReactNode) {
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<><ClaudeCodeInstallationStatus />{extra}</>));
}
afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("initial render is collapsed and off, with no setup prose or version probe action", () => {
	const html = renderToStaticMarkup(<ClaudeCodeInstallationStatus />);
	assert.match(html, /Claude Code/); assert.match(html, /aria-checked="false"/);
	assert.equal((html.match(/<button/g) ?? []).length, 1);
	assert(!html.includes("Check again")); assert(!html.includes("Authenticate")); assert(!html.includes("Setup ↗"));
});

test("persisting either switch position never expands the row or probes the CLI", async () => {
	const calls = fixture(false);
	await mount();
	for (const enabled of [false, true, false]) {
		if (toggle().getAttribute("aria-checked") !== String(enabled)) await act(async () => toggle().click());
		assert.equal(toggle().getAttribute("aria-checked"), String(enabled));
		assert.equal(toggle().getAttribute("aria-label"), "Claude Code");
		assert.equal(host!.textContent, "Claude Code");
		assert.equal(host!.querySelectorAll("button, a").length, 1);
	}
	assert.equal(calls.filter(call => call === "PUT /api/settings/claudeCode").length, 2);
	assert.ok(!calls.includes("GET /api/claude-code"));
});

test("failed save keeps the last persisted value and exposes no extra visible action", async () => {
	fixture(true, true);
	await mount(); await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.equal(toggle().disabled, false);
	assert.ok(host!.querySelector('[role="alert"].sr-only'));
	assert.equal(host!.querySelectorAll("button, a").length, 1);
});

test("failed initial read recovers on reconnect without writing settings", async () => {
	let reads = 0;
	globalThis.fetch = async (url, init) => {
		assert.equal(url, "/api/settings"); assert.equal(init?.method ?? "GET", "GET");
		return ++reads === 1 ? new Response(null, { status: 503 }) : Response.json({ settings: { claudeCode: { enabled: true } } });
	};
	await mount(); assert.ok(toggle().disabled);
	await act(async () => { window.dispatchEvent(new window.Event("online")); });
	assert.equal(toggle().disabled, false); assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.equal(host!.textContent, "Claude Code");
});

function CatalogReader() {
	const { catalog } = useModelCatalog();
	return <span data-testid="cli-catalog-models">{catalog?.models.map((m) => `${m.provider}:${m.id}`).join(",") ?? "loading"}</span>;
}
test("persisted toggle updates invalidate shared model availability in both directions", async () => {
	fixture(false);
	await mount(<CatalogReader />);
	const models = () => document.querySelector('[data-testid="cli-catalog-models"]')?.textContent;
	assert.equal(models(), "");
	await act(async () => toggle().click()); assert.equal(models(), "claude-code:sonnet");
	await act(async () => toggle().click()); assert.equal(models(), "");
});
