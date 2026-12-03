import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { SideThreadBody, SideThreadSheet } from "../components/side-thread.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { useEnterSubmits } from "../components/enter-submits.ts";
import type { SideThreadState } from "../components/use-side-thread.ts";

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

async function fixture(recording: boolean, mode: "popover" | "panel" = "popover") {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	// Linkedom has no native oninput property; advertise modern input
	// support so React does not select its legacy IE value-change polyfill.
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document,
		navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const sent: string[] = [];
	let saved = ""; let toggles = 0; let finishes = 0; let mainSubmits = 0;
	const levelRef = { current: 0 };
	const state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [], answering: false,
		streamText: "", mode, anchor: { kind: "composer" } };
	function Harness() {
		useEnterSubmits(() => { mainSubmits++; });
		const [draft, setDraft] = useState(saved);
		const [active, setActive] = useState(recording);
		return <SideThreadBody state={state} draft={draft} readDraft={() => saved}
			onDraftChange={(text) => { saved = text; }}
			dictation={{ active, phase: active ? "recording" : "idle", blocked: false, error: null, levelRef,
				toggle: () => { toggles++; }, finish: async () => {
					finishes++; saved = "Dictated clarification"; setDraft(saved); setActive(false);
				} }}
			onAsk={async (text) => { sent.push(text); return true; }} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} />;
	}
	dispose = async () => {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => root.render(<Harness />));
	return { dom, sent, saved: () => saved, finishes: () => finishes, toggles: () => toggles, levelRef, mainSubmits: () => mainSubmits };
}

test("side Send finishes speech before reading the authoritative draft, even before React commits", async () => {
	const f = await fixture(true);
	const send = document.querySelector<HTMLButtonElement>('[aria-label="Send side question"]')!;
	assert.equal(send.disabled, false, "a speech-only draft can be submitted");
	await act(async () => { send.click(); });
	assert.equal(f.finishes(), 1);
	assert.deepEqual(f.sent, ["Dictated clarification"]);
	assert.equal(f.saved(), "");
});

test("the dictate chord in the side composer is consumed locally, not also sent to the main recorder", async () => {
	const f = await fixture(false);
	let reachedWindow = 0;
	window.addEventListener("keydown", () => { reachedWindow++; });
	const chord = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "d", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
	});
	await act(async () => { document.querySelector("textarea")!.dispatchEvent(chord); });
	assert.equal(f.toggles(), 1);
	assert.equal(chord.defaultPrevented, true);
	assert.equal(reachedWindow, 0);
});

test("docked side-control Enter stays native and cannot submit the main question", async () => {
	const f = await fixture(false, "panel");
	const button = document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!;
	const enter = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" });
	await act(async () => { button.dispatchEvent(enter); });
	assert.equal(f.mainSubmits(), 0);
	assert.equal(enter.defaultPrevented, false, "the browser still owns native button activation");
	await act(async () => button.click());
	assert.equal(f.toggles(), 1);
});

test("side input waveform follows actual microphone level via InlineDictationIndicator, not a decorative animation", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const f = await fixture(true);
	const indicator = () => document.querySelector('[data-testid="side-dictation-indicator"]')!;
	const bars = () => indicator().querySelector("div")!.querySelectorAll<HTMLElement>("span");
	assert.equal(bars().length, 10, "10-bar InlineDictationIndicator");
	const quiet = bars()[9]!.getAttribute("style");
	f.levelRef.current = 0.5;
	await act(async () => t.mock.timers.tick(60));
	const loud = bars()[9]!.getAttribute("style");
	assert.notEqual(loud, quiet, "bar height responds to live RMS");
	f.levelRef.current = 0;
	await act(async () => t.mock.timers.tick(60));
	assert.notEqual(bars()[9]!.getAttribute("style"), loud);
	assert.equal(f.mainSubmits(), 0); assert.deepEqual(f.sent, []);
});

test("SideThreadSheet mounts fullscreen HostDialog with header swipe-down dismissal and close button", async () => {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	(dom.window as unknown as Record<string, unknown>).getSelection ??= () => null;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, ShadowRoot: class {},
		navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModal = installModalDom(dom);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let closed = 0;
	const state: SideThreadState = {
		threadId: "side_mobile", segmentId: "lesson", messages: [], answering: false,
		streamText: "", mode: "popover", anchor: { kind: "composer" },
	};
	dispose = async () => {
		await act(async () => root.unmount());
		await new Promise((r) => setTimeout(r, 0));
		restoreModal();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => root.render(
		<InteractionLayersProvider>
			<SideThreadSheet
				state={state}
				chatId="chat_1"
				onAsk={async () => true}
				onStop={() => {}}
				onExpand={() => {}}
				onFloat={() => {}}
				onClose={() => { closed++; }}
			/>
		</InteractionLayersProvider>,
	));
	assert.ok(document.querySelector('[data-testid="side-thread-sheet-backdrop"]'), "renders fullscreen HostDialog backdrop");
	const header = document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
	assert.ok(header.classList.contains("lh-mobile-fs-header"));
	assert.ok(document.querySelector('[data-testid="side-thread-sheet-grabber"]'));
	// Swipe down on the header past threshold dismisses the sheet.
	const touchEvent = (type: string, y: number) => Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), {
		touches: type === "touchend" ? [] : [{ clientX: 180, clientY: y }],
		changedTouches: [{ clientX: 180, clientY: y }],
	});
	await act(async () => {
		header.dispatchEvent(touchEvent("touchstart", 40));
		header.dispatchEvent(touchEvent("touchmove", 160));
		header.dispatchEvent(touchEvent("touchend", 160));
	});
	assert.equal(closed, 1, "header swipe down dismisses SideThreadSheet");
	// Explicit close button also closes.
	await act(async () => {
		document.querySelector<HTMLButtonElement>('[data-testid="side-thread-sheet-close"]')!.click();
	});
	assert.equal(closed, 2);
});
