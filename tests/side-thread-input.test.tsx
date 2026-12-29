import React, { act, useState } from "react";
import { keyboardFocus } from "./helpers/keyboard-focus.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { SessionMermaidContext } from "../components/session-overlay.tsx";
import { SideThreadBody, SideThreadSheet } from "../components/side-thread.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { useEnterSubmits } from "../components/enter-submits.ts";
import type { SideThreadState } from "../components/use-side-thread.ts";

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

async function fixture(recording: boolean, restored = false) {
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
	const focusPrototype = dom.window.HTMLElement.prototype;
	const focusDescriptor = Object.getOwnPropertyDescriptor(focusPrototype, "focus");
	const originalFocus = focusPrototype.focus;
	const focused: HTMLElement[] = [];
	focusPrototype.focus = function () { focused.push(this); originalFocus.call(this); };
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const sent: string[] = [];
	let saved = ""; let toggles = 0; let finishes = 0; let mainSubmits = 0;
	const levelRef = { current: 0 };
	let state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [], answering: false,
		streamText: "", anchor: { kind: "composer" }, restored };
	let passageFocusReady = true;
	function Harness() {
		useEnterSubmits(() => { mainSubmits++; });
		const [draft, setDraft] = useState(saved);
		const [active, setActive] = useState(recording);
		return <SideThreadBody key={state.threadId} state={state} draft={draft} readDraft={() => saved} passageFocusReady={passageFocusReady}
			onDraftChange={(text) => { saved = text; }}
			dictation={{ active, phase: active ? "recording" : "idle", blocked: false, error: null, levelRef,
				toggle: () => { toggles++; }, finish: async () => {
					finishes++; saved = "Dictated clarification"; setDraft(saved); setActive(false);
				} }}
			onAsk={async (text) => { sent.push(text); saved = ""; setDraft(saved); return true; }} onStop={() => {}} onClose={() => {}} />;
	}
	dispose = async () => {
		await act(async () => root.unmount());
		if (focusDescriptor) Object.defineProperty(focusPrototype, "focus", focusDescriptor);
		else Reflect.deleteProperty(focusPrototype, "focus");
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => root.render(<Harness />));
	return { dom, sent, saved: () => saved, finishes: () => finishes, toggles: () => toggles, levelRef, mainSubmits: () => mainSubmits, focused,
		setPassageFocusReady: async (ready: boolean) => { passageFocusReady = ready; await act(async () => root.render(<Harness />)); },
		changeThread: async (change: Partial<SideThreadState>) => { state = { ...state, ...change }; await act(async () => root.render(<Harness />)); } };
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

test("a one-key dictate shortcut types into the side composer and works from the rest of the companion", async t => {
	const f = await fixture(false);
	Object.defineProperty(f.dom.window, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify({ "toggle-dictation": "m" }) } });
	// The linkedom window writes through to globals: don't leave the keymap behind.
	t.after(() => { Reflect.deleteProperty(f.dom.window, "localStorage"); });
	const press = async (target: Element) => {
		const event = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
			key: "m", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
		});
		await act(async () => { target.dispatchEvent(event); });
		return event;
	};
	assert.equal((await press(document.querySelector("textarea")!)).defaultPrevented, false);
	assert.equal(f.toggles(), 0);
	assert.equal((await press(document.querySelector('[data-testid="side-thread"]')!)).defaultPrevented, true);
	assert.equal(f.toggles(), 1);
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

test("side-control Enter stays native and cannot submit the main question", async () => {
	const f = await fixture(false);
	const button = document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!;
	const press = async () => {
		const enter = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" });
		await act(async () => { button.dispatchEvent(enter); });
		return enter;
	};
	assert.equal((await press()).defaultPrevented, true, "Enter never presses a mouse-focused control");
	keyboardFocus(button, f.dom.window);
	const enter = await press();
	assert.equal(f.mainSubmits(), 0);
	assert.equal(enter.defaultPrevented, false, "the browser still owns native button activation");
	await act(async () => button.click());
	assert.equal(f.toggles(), 1);
});

test("restored side tab never autofocuses until an explicit open", async () => {
	const f = await fixture(false, true);
	assert.deepEqual(f.focused, []);
	await f.changeThread({ answering: true, streamText: "Live answer" });
	assert.deepEqual(f.focused, [], "stream updates must not claim focus");
	await f.changeThread({ restored: undefined });
	assert.equal(f.focused.at(-1), document.querySelector("textarea"));
	await f.changeThread({ threadId: "side_next", segmentId: "next" });
	assert.equal(f.focused.length, 2, "explicit conversation switch still requests focus");
	assert.equal(f.focused.at(-1), document.querySelector("textarea"));
});

test("a repeated selection Ask focuses the editor without reacting to quote clearance or a covered scope", async () => {
	const f = await fixture(false);
	const input = document.querySelector("textarea")!;
	const passage = { text: "Selected tutor wording", sourceMessageId: "lesson" };
	await f.changeThread({ pendingPassage: passage });
	assert.equal(f.focused.length, 2);
	assert.equal(f.focused.at(-1), input);
	await f.changeThread({ pendingPassage: undefined });
	assert.equal(f.focused.length, 2, "accepting a question must not request focus again");
	document.getElementById("root")!.setAttribute("inert", "");
	await f.changeThread({ pendingPassage: { ...passage } });
	assert.equal(f.focused.length, 2, "covered editors cannot take focus");
});

test("a tabbed selection Ask waits for reveal and does not refocus on later tab switches", async () => {
	const f = await fixture(false, true);
	await f.setPassageFocusReady(false);
	await f.changeThread({ pendingPassage: { text: "Selected tutor wording", sourceMessageId: "lesson" } });
	assert.deepEqual(f.focused, []);
	await f.setPassageFocusReady(true);
	assert.deepEqual(f.focused, [document.querySelector("textarea")]);
	await f.setPassageFocusReady(false);
	await f.setPassageFocusReady(true);
	assert.equal(f.focused.length, 1);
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
		threadId: "side_mobile", segmentId: "lesson", messages: [{
			id: "chart", role: "assistant", text: "```mermaid\ngraph TD\nA --> B\n```", at: new Date().toISOString(),
		}], answering: false,
		streamText: "", anchor: { kind: "composer" },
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
			<SessionMermaidContext.Provider value={{ openMermaid: () => assert.fail("viewer behind the sheet"), openFigure() {} }}>
				<SideThreadSheet
					state={state}
					chatId="chat_1"
					onAsk={async () => true}
					onStop={() => {}}
					onClose={() => { closed++; }}
				/>
			</SessionMermaidContext.Provider>
		</InteractionLayersProvider>,
	));
	assert.ok(document.querySelector('[data-testid="side-thread-sheet-backdrop"]'), "renders fullscreen HostDialog backdrop");
	const header = document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
	assert.ok(header.classList.contains("lh-mobile-fs-header"));
	assert.ok(document.querySelector('[data-testid="side-thread-sheet-grabber"]'));
	const expand = document.querySelector<HTMLButtonElement>('[data-testid="md-mermaid-expand"]')!;
	await act(async () => expand.click());
	const viewer = document.querySelector('[data-testid="side-thread-sheet-backdrop"] [data-testid="mermaid-overlay"]');
	assert.ok(viewer, "the diagram belongs to the mobile dialog, not the underlying page");
	assert.ok(expand.closest("[inert]"));
	await act(async () => viewer.querySelector<HTMLButtonElement>('[data-testid="mermaid-overlay-close"]')!.click());
	assert.equal(closed, 0, "closing a chart does not close Side Chat");
	assert.ok(expand.isConnected && !expand.closest("[inert]"), "the original conversation remains interactive");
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
