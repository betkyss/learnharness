import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, type JsonObject } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { NATIVE_SIDE_PANEL } from "../components/right-panel-state.ts";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const explanation = { ...fauxAssistantMessage("A short synthetic lesson."), id: "explanation" };
const call = (name: string, args: JsonObject): LhMessage => ({ ...explanation, id: name, stopReason: "toolUse",
	content: [{ type: "toolCall", id: "call", name, arguments: args }] });
const quiz = call("quiz", { question: "Which number is even?", options: [{ label: "2", value: "two" }, { label: "3", value: "three" }], correctAnswer: "two", explanation: "Two is even." });
const problem = call("problem", { statement: "Find the next even number.", mode: "recall", modelSolution: "Four." });
const ack: LhMessage = { id: "ack", role: "toolResult", toolName: "problem", toolCallId: "call", isError: false, timestamp: 2,
	content: [{ type: "text", text: "Problem posed." }], details: null };

for (const [mode, selector, messages] of [
	["composer", '[data-testid="composer"]', [explanation]],
	["quiz", '[data-testid="question-dock"]', [explanation, quiz]],
	["practice", '[data-testid="practice-dock"]', [explanation, problem, ack]],
] as const) test(`Mod+J opens, focuses and reopens the Side Chat tab when ${mode} owns the dock`, async () => {
	const storage = new Map<string, string>([["lh:side-thread-mode:v2", "popover"]]);
	const f = await mountPluginChrome({ activate() {} }, <><KeyboardShortcuts /><Chat chatId="one" title="Synthetic lesson"
		kind={mode === "practice" ? "practice" : "teach"} initialMessages={[...messages]} initialConfigured={false} /></>, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const descriptors = new Map<string, PropertyDescriptor | undefined>();
			for (const [key, value] of Object.entries({ React, location: new URL("http://fixture/chat/one"),
				ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
				localStorage: { getItem: (key: string) => storage.get(key) ?? null,
					setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
			})) {
				descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
				Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			}
			const dimensions = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
			const animations = Object.getOwnPropertyDescriptor(proto, "getAnimations");
			Object.defineProperty(proto, "offsetWidth", { configurable: true, get(this: HTMLElement) { return this.clientWidth; } });
			Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
			return () => {
				if (dimensions) Object.defineProperty(proto, "offsetWidth", dimensions);
				else Reflect.deleteProperty(proto, "offsetWidth");
				if (animations) Object.defineProperty(proto, "getAnimations", animations);
				else Reflect.deleteProperty(proto, "getAnimations");
				for (const [key, descriptor] of descriptors) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else Reflect.deleteProperty(globalThis, key);
				}
			};
		},
		fetch: async (input, init) => {
			assert.ok(!init?.method || init.method === "GET", `Unexpected mutation: ${init?.method} ${input}`);
			switch (String(input)) {
				case "/api/chats/one": return Response.json({ id: "one", messages });
				case "/api/chats/one/side-chats": return Response.json({ threads: [], answering: {} });
				case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
				case "/api/models": return Response.json({ providers: [], models: [], slots: {} });
				default: return Response.json({});
			}
		},
	});
	try {
		const field = f.document.querySelector<HTMLElement>(`${selector} [data-file-path-input]`);
		assert.ok(field, `${mode} field mounted`);
		assert.equal(!!f.document.querySelector('[data-testid="composer"]'), mode === "composer");
		const tab = () => f.document.querySelector(`[role="tab"][data-right-panel-tab="${NATIVE_SIDE_PANEL}"]`);
		const panel = () => f.document.querySelector('[data-testid="side-thread-panel"]');
		const shortcut = async () => {
			field.focus();
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "j", code: "KeyJ", metaKey: true });
			await act(async () => { field.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, true);
		};
		const assertOpen = () => {
			const input = panel()?.querySelector('[data-testid="side-thread-input"]');
			assert.ok(input, "opens directly in the side panel");
			assert.equal(tab()?.getAttribute("aria-selected"), "true");
			assert.equal(tab()?.textContent, "Side Chat");
			assert.equal(f.document.activeElement, input);
			assert.equal(f.document.querySelector('[data-testid="side-thread-popover"]'), null);
			assert.equal(f.document.querySelector('[aria-label="Dock side conversation"], [aria-label="Float side conversation"]'), null);
		};
		const close = async () => {
			const buttons = f.document.querySelectorAll<HTMLElement>('[aria-label="Close side conversation"]');
			assert.equal(buttons.length, 1, "the tab strip owns the only desktop close control");
			assert.ok(buttons[0]!.closest('[data-right-panel-tab-strip]'));
			await f.click(buttons[0]!);
			assert.equal(tab(), null);
			assert.equal(panel(), null);
		};
		await shortcut();
		assertOpen();
		await close();
		await shortcut();
		assertOpen();
		if (mode === "composer") {
			const hide = f.document.querySelector<HTMLElement>('[aria-label="Hide right panel"]');
			assert.ok(hide);
			await f.click(hide);
			const retainedInput = panel()?.querySelector('[data-testid="side-thread-input"]');
			assert.ok(retainedInput, "hiding the panel retains the mounted editor");
			await shortcut();
			assertOpen();
			assert.equal(f.document.activeElement, retainedInput, "the shortcut reveals the same editor");

			await close();
			const entry = f.document.querySelector<HTMLElement>('[data-testid="side-conversation-button"]');
			assert.ok(entry);
			await f.click(entry);
			assertOpen();
		}
	} finally { await f.close(); }
});
