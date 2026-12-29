import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { resolveOverviewTarget } from "../components/session-navigation.tsx";
import { kbdEventForAction } from "../src/core/index.ts";
import { planBlocksFor } from "../src/core/plan-blocks.ts";
import { buildProbeHandoffSteer } from "../src/core/contracts/jobs.ts";
import type { PluginSelectedQuestionSnapshot } from "../src/core/plugin-questions.ts";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { rightPanelLayouts, type PanelLayout } from "../components/right-panel-layout.ts";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY } from "../components/right-panel-state.ts";
import { NATIVE_PLAN_IDENTITY } from "../components/session-plan-opening.ts";
import type { ChatKind, LhMessage, PlanTree, SideChatThread, PluginInfo, PluginSessionShape, PluginSidePanelRegistration } from "../src/core/index.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

const KEY = "lh:right-panel-layout";
const sessionKey = ["session", "one"] as const;
const pluginIdentity = ["plugin", "fixture", "notes"] as const;
const earlier = { ...fauxAssistantMessage("Earlier synthetic explanation."), id: "earlier" };
const current = { ...fauxAssistantMessage("Current synthetic explanation."), id: "current" };
const messages: LhMessage[] = [earlier, { role: "user", id: "answer", timestamp: 2, content: "Understood." }, current];
const thread: SideChatThread = { id: "legacy-earlier", anchor: { messageId: "earlier", partId: "earlier-t0", blockIndex: 0, blockText: "Earlier synthetic explanation." },
	open: true, createdAt: "2026-11-06T00:00:00Z", messages: [
		{ id: "ask", role: "user", text: "Why this earlier step?", at: "2026-11-06T00:00:01Z" },
		{ id: "answer", role: "assistant", text: "Saved earlier answer.", at: "2026-11-06T00:00:02Z" },
	] };
const nativeIntent = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId: thread.id, segmentId: "earlier" } };
const blankIntent = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId: "side_current", segmentId: "current" } };
const stored = (layout: PanelLayout, version = 1) => new Map([[KEY, JSON.stringify({ version, views: [{ key: sessionKey, layout }] })]]);
const remembered = (visible: boolean): PanelLayout => ({ entries: [nativeIntent], recent: [NATIVE_SIDE_PANEL_IDENTITY], active: NATIVE_SIDE_PANEL_IDENTITY, visible });
const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
};
const settled = () => new Response(`${JSON.stringify({ type: "thread", thread })}\n${JSON.stringify({ type: "done", thread })}\n`);
const listed = (threads = [thread], answering: Record<string, string> = {}) => Response.json({ threads, answering });

/** Real Chat, page boundary, right split, storage and plugin registration;
 * only the browser APIs and same-origin record reads are synthetic. */
async function fixture(storage = new Map<string, string>(), { list = () => listed(), tail = false, recordMessages = messages, kind, initialShape, initialKindAppearance, catalogFetch }: {
	tail?: boolean; list?: () => Response | Promise<Response>; recordMessages?: LhMessage[]; kind?: ChatKind; initialShape?: PluginSessionShape;
	initialKindAppearance?: React.ComponentProps<typeof Chat>["initialKindAppearance"]; catalogFetch?: typeof fetch;
} = {}) {
	let listRead = list, attachRead = settled as () => Response | Promise<Response>;
	let registration!: PluginSidePanelRegistration;
	const pluginMounts: AbortSignal[] = [], pluginCleanups: AbortSignal[] = [];
	const pluginSessions: { kind: PluginSessionShape; sessionKindId: ChatKind }[] = [];
	const requests: { url: string; init?: RequestInit }[] = [];
	let status: { available: boolean; shape: PluginSessionShape; reason?: string } | undefined;
	let signalKind = (_data: string) => {};
	const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { if (name === "plugins-changed") signalKind = fn; } });
	const chat = <Chat chatId="one" title="Native restoration fixture" initialMessages={tail ? [current] : recordMessages} initialTruncated={tail} initialTotalMessages={recordMessages.length} initialOmittedViewGroups={tail ? 2 : 0} initialConfigured={false}
		kind={kind} initialShape={initialShape} initialKindAppearance={initialKindAppearance} />;
	const view = (hidden = false) => <PathnameContext.Provider value={hidden ? "/" : "/chat/one"}>
		<ServerEventsProvider connect={connect}><React.Activity mode={hidden ? "hidden" : "visible"}>{chat}</React.Activity></ServerEventsProvider>
	</PathnameContext.Provider>;
	const f = await mountPluginChrome({ activate(ctx) {
		registration = ctx.registerSidePanel({ id: "notes", title: "Notes", mount(root, context) {
			pluginMounts.push(context.signal);
			if (context.surface === "session") pluginSessions.push({ kind: context.kind, sessionKindId: context.sessionKindId });
			const input = root.ownerDocument.createElement("input"); input.dataset.notesInput = ""; root.append(input);
			return () => { pluginCleanups.push(context.signal); };
		} });
	} }, view(), {
		pathname: "/chat/one", catalogFetch,
		prepareDom(dom) {
			const previous: { object: object; key: string; descriptor?: PropertyDescriptor }[] = [];
			const define = (object: object, key: string, descriptor: PropertyDescriptor) => {
				previous.push({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) });
				Object.defineProperty(object, key, { configurable: true, ...descriptor });
			};
			define(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
			define(dom.window, "location", { value: new URL("http://fixture/chat/one") });
			define(dom.window, "localStorage", { value: { getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
			define(dom.window.HTMLElement.prototype, "getAnimations", { value: () => [] });
			define(dom.window.HTMLElement.prototype, "animate", { value: () => ({ cancel() {}, finished: Promise.resolve() }) });
			define(dom.window.SVGElement.prototype, "getComputedTextLength", { value: () => 80 });
			define(dom.window.SVGElement.prototype, "getBBox", { value: () => ({width: 80, height: 12}) });
			define(dom.document, "createRange", { value: () => ({ selectNodeContents() {}, getClientRects: () => [{ width: 80, top: 0 }] }) });
			for (const key of ["clientWidth", "clientHeight"]) {
				const proto = dom.window.HTMLElement.prototype;
				const original = Object.getOwnPropertyDescriptor(proto, key)?.get;
				define(proto, key, { get(this: HTMLElement) { return this.hasAttribute("data-plan-viewport") ? 600 : original?.call(this) ?? 0; } });
			}
			define(dom.window.HTMLElement.prototype, "offsetWidth", { get(this: HTMLElement) { return this.clientWidth; } });
			return () => { for (const { object, key, descriptor } of previous.reverse()) {
				if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key);
			} };
		},
		fetch: async (input, init) => {
			const url = String(input);
			requests.push({ url, init });
			if (init?.method && init.method !== "GET") throw new Error(`Unexpected record mutation: ${init.method} ${url}`);
			if (url === "/api/chats/one/side-chats") return listRead();
			if (url === `/api/chats/one/side-chats/${thread.id}`) return attachRead();
			if (url === "/api/chats/one") return Response.json({ id: "one", messages: recordMessages, sessionKind: status });
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats") return Response.json({ chats: [] });
			if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: [] });
			if (url === "/api/graph/costs") return Response.json(null);
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	return { ...f, requests, pluginMounts, pluginCleanups, pluginSessions,
		panel() { const panel = findCurrentSurfaceBoundary(document)?.rightPanel; assert.ok(panel); return panel; },
		layout: () => rightPanelLayouts(document).get(sessionKey),
		async enter(hidden = false) { await f.render(view(hidden)); },
		async openPlugin() { await act(async () => { registration.open(); }); },
		setList(read: typeof listRead) { listRead = read; },
		setAttach(read: typeof attachRead) { attachRead = read; },
		async kindStatus(next: NonNullable<typeof status>) { status = next; await act(async () => { signalKind("{}"); }); },
		async clickSelector(selector: string) { const node = document.querySelector<HTMLElement>(selector); assert.ok(node, selector); await f.click(node); },
		assertReadOnly() { assert.deepEqual(requests.filter(({ init }) => init?.method && init.method !== "GET").map(({ url, init }) => `${init!.method} ${url}`), []); },
	};
}
const sideInput = () => document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]');
const nativeRoot = () => findCurrentSurfaceBoundary(document)?.rightPanel?.getSnapshot().entries.find(entry => entry.id === NATIVE_SIDE_PANEL)?.root;
const mainInput = () => document.querySelector<HTMLElement>('[data-file-path-input]')!;

test("a panel in a practice-shaped plugin session receives its exact kind, not the native practice ID", async () => {
	const f = await fixture(undefined, { kind: "fixture:review", initialShape: "practice" });
	try {
		await f.openPlugin();
		assert.deepEqual(f.pluginSessions, [{ kind: "practice", sessionKindId: "fixture:review" }]);
	} finally { await f.close(); }
});

const kindTag = () => document.querySelector('[data-testid="session-kind-tag"]');
const catalogListing = (...plugins: PluginInfo[]) => Response.json({ plugins, directory: "/in-memory-plugins" });
const kindIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="4" /></svg>';
const reviewPlugin = (shape: PluginSessionShape, icon?: string): PluginInfo => ({ ...pluginInfo(),
	sessionKinds: [{ id: "fixture:review", label: "Notebook review", shape, icon }] });

for (const kind of ["teach", "practice"] as const) test(`native ${kind} uses the right session-kind and Structure spots`, async () => {
	const f = await fixture(undefined, { kind });
	try {
		assert.equal(kindTag()?.textContent, kind === "practice" ? "Practice" : undefined);
		assert.equal(!!kindTag()?.querySelector("svg.lucide-dumbbell"), kind === "practice");
		assert.equal(!!document.querySelector('[data-testid="session-structure-chip"]'), kind === "teach");
	} finally { await f.close(); }
});

for (const initialShape of ["practice", "teaching", "free"] as const) test(`plugin ${initialShape} shows the declared kind, while only teaching gets Structure`, async () => {
	const f = await fixture(undefined, { kind: "fixture:review", initialShape, catalogFetch: async () => catalogListing(reviewPlugin(initialShape, kindIcon)) });
	try {
		assert.equal(kindTag()?.textContent, "Notebook review");
		assert.ok(kindTag()?.querySelector("svg circle"), "the plugin's own icon");
		assert.equal(!!document.querySelector('[data-testid="session-structure-chip"]'), initialShape === "teaching");
	} finally { await f.close(); }
});

for (const available of [true, false]) test(`the loaded kind spot shows ${available ? "the active kind then follows live changes" : "only the unavailable icon"}`, async () => {
	const initial = deferred<Response>();
	const active = reviewPlugin("free");
	const f = await fixture(undefined, { kind: "fixture:review", initialShape: "free", catalogFetch: () => initial.promise });
	const unavailable = () => {
		assert.equal(kindTag()?.textContent, "");
		assert.ok(kindTag()?.querySelector('svg.lucide-puzzle[aria-label="Plugin session (plugin unavailable)"]'));
	};
	try {
		assert.equal(kindTag(), null, "loading is not unavailable");
		await act(async () => initial.resolve(available ? catalogListing(active) : catalogListing()));
		if (!available) { unavailable(); return; }
		assert.equal(kindTag()?.textContent, "Notebook review");
		assert.ok(kindTag()?.querySelector("svg.lucide-puzzle[aria-hidden=true]"), "an active iconless kind keeps its name and gets the puzzle");
		await act(async () => { f.owner.manager.reconcile([{ ...active, enabled: false, status: "disabled" }]); });
		unavailable();
		await act(async () => { f.owner.manager.reconcile([reviewPlugin("free", kindIcon)]); });
		assert.equal(kindTag()?.textContent, "Notebook review");
		assert.ok(kindTag()?.querySelector("svg circle"));
	} finally { await f.close(); }
});

test("the server's first-paint kind appearance yields to a ready catalog", async () => {
	const initial = deferred<Response>();
	const f = await fixture(undefined, { kind: "fixture:review", initialShape: "free", catalogFetch: () => initial.promise,
		initialKindAppearance: { label: "Initial notebook", icon: kindIcon } });
	try {
		assert.equal(kindTag()?.textContent, "Initial notebook");
		assert.ok(kindTag()?.querySelector("svg circle"));
		await act(async () => initial.resolve(catalogListing(reviewPlugin("free"))));
		assert.equal(kindTag()?.textContent, "Notebook review");
		assert.ok(kindTag()?.querySelector("svg.lucide-puzzle"));
		await act(async () => { f.owner.manager.reconcile([]); });
		assert.equal(kindTag()?.textContent, "", "stale first-paint metadata does not return");
		assert.ok(kindTag()?.querySelector('[aria-label="Plugin session (plugin unavailable)"]'));
	} finally { await f.close(); }
});

for (const shape of ["practice", "free"] as const) test(`a live ${shape} shape releases Structure but remembers it for teaching`, async () => {
	const f = await fixture(undefined, { kind: "fixture:review", initialShape: "teaching" });
	try {
		const structure = () => f.panel().getSnapshot().entries.find(entry => entry.identity?.[0] === "native-structure");
		await f.openPlugin();
		await f.clickSelector('[data-testid="session-structure-chip"]');
		const before = structure();
		assert.ok(before?.root.isConnected);
		assert.equal(f.panel().getSnapshot().active, before.id);
		await f.kindStatus({ available: true, shape });
		assert.equal(document.querySelector('[data-testid="session-structure-chip"]'), null);
		const shortcut = new window.Event(kbdEventForAction("open-session-structure"), { cancelable: true });
		await act(async () => { window.dispatchEvent(shortcut); });
		assert.equal(shortcut.defaultPrevented, false, "the shape-ineligible command does not open a tab");
		assert.equal(structure(), undefined);
		assert.equal(before.root.isConnected, false);
		assert.deepEqual(f.panel().getSnapshot().entries.map(entry => entry.title), ["Notes"]);
		assert.ok(f.layout().entries.some(entry => entry.id[0] === "native-structure"));
		assert.match(document.querySelector('[data-page-main-body]')?.textContent ?? "", /Current synthetic explanation/);
		await f.kindStatus({ available: true, shape: "teaching" });
		assert.ok(document.querySelector('[data-testid="session-structure-chip"]'));
		const restored = structure();
		assert.ok(restored?.root.isConnected);
		assert.notEqual(restored.root, before.root, "teaching restores a fresh Structure mount");
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("a free session exposes its exact shape in panels and action reads and still has Side Question", async () => {
	const f = await fixture(undefined, { kind: "fixture:review", initialShape: "free" });
	try {
		await f.openPlugin();
		assert.deepEqual(f.pluginSessions, [{ kind: "free", sessionKindId: "fixture:review" }]);
		const context = f.owner.manager.shortcutPageContext();
		assert.ok(context?.surface === "session");
		assert.equal(context.kind, "free");
		assert.equal(context.view.phase, "free");
		assert.equal(context.view.input.type, "text");
		assert.equal(document.querySelector('[data-testid="session-structure-chip"]'), null);
		await f.clickSelector('[data-side-segment-id="earlier"]');
		assert.ok(sideInput());
		assert.match(document.querySelector('[data-testid="side-thread"]')?.textContent ?? "", /Saved earlier answer/);
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("actual Chat restores a hidden older native dock beside a registered tab across retained Activity", async () => {
	// The abandoned fork-wide mode preference must not migrate as a pin.
	const storage = new Map([["lh:side-thread-mode", "panel"]]);
	const f = await fixture(storage);
	try {
		await f.openPlugin();
		await f.clickSelector('[data-side-segment-id="earlier"]');
		assert.equal(document.querySelector('[data-testid="side-thread-popover"]'), null);
		assert.match(document.querySelector('[data-testid="side-thread"]')!.textContent!, /Saved earlier answer/);
		const panel = f.panel();
		assert.ok(nativeRoot());
		assert.deepEqual(f.layout().entries, [{ id: pluginIdentity }, nativeIntent]);
		assert.equal(f.layout().floating?.length ?? 0, 0, "pinning removes the floating layout atomically");
		assert.equal(panel.getSnapshot().active, NATIVE_SIDE_PANEL);
		await act(async () => panel.setPreferredWidth(445));
		await f.clickSelector('[aria-label="Hide right panel"]');
		const layout = { ...f.layout() }, serialized = storage.get(KEY);
		assert.deepEqual(layout, { entries: [{ id: pluginIdentity }, nativeIntent], recent: [pluginIdentity, NATIVE_SIDE_PANEL_IDENTITY], active: NATIVE_SIDE_PANEL_IDENTITY, visible: false, width: 445 });
		assert.ok(serialized && !serialized.includes("Saved earlier answer") && !serialized.includes("Earlier synthetic explanation"));
		const oldBoundary = findCurrentSurfaceBoundary(document)!;
		const oldNative = nativeRoot();
		await f.enter(true);
		assert.equal(oldBoundary.signal.aborted, true);
		assert.equal(panel.getSnapshot().entries.length, 0, "departed registry contains no old native or plugin root");
		assert.ok(f.pluginMounts.every(signal => signal.aborted));
		assert.equal(storage.get(KEY), serialized, "departing is not an explicit close");

		const pendingList = deferred<Response>();
		f.setList(() => pendingList.promise.then(response => response.clone()));
		let writer!: ReadableStreamDefaultController<Uint8Array>;
		const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
		f.setAttach(() => new Response(stream));
		await f.enter();
		const newBoundary = findCurrentSurfaceBoundary(document)!;
		assert.notEqual(newBoundary.target, oldBoundary.target);
		assert.equal(newBoundary.rightPanel, panel, "Activity retained the registry's DOM instance");
		assert.equal(nativeRoot(), undefined, "no ghost native tab before fresh validation");
		assert.equal(sideInput(), null, "old React dock body was logically detached");
		assert.deepEqual(panel.getSnapshot().entries.map(entry => entry.identity), [pluginIdentity]);
		assert.equal(panel.getSnapshot().visible, false);
		mainInput().focus();
		const focused = document.activeElement;
		assert.equal(focused, mainInput());
		f.setList(() => listed([thread], { [thread.id]: "Fresh answer tail" }));
		await act(async () => pendingList.resolve(listed([thread], { [thread.id]: "Fresh answer tail" })));
		assert.ok(nativeRoot());
		assert.notEqual(nativeRoot(), oldNative);
		assert.deepEqual(panel.getSnapshot().entries.map(entry => entry.identity), [pluginIdentity, NATIVE_SIDE_PANEL_IDENTITY]);
		assert.equal(panel.getSnapshot().active, NATIVE_SIDE_PANEL);
		assert.equal(panel.getSnapshot().visible, false);
		assert.deepEqual(f.layout(), layout);
		assert.equal(document.activeElement, focused, "passive restoration must not steal main focus");
		assert.match(nativeRoot()!.textContent!, /Why this earlier step/);
		assert.match(nativeRoot()!.textContent!, /Fresh answer tail/);
		assert.ok(nativeRoot()!.querySelector('[data-testid="side-current-step"]'), "restored conversation stays on the older teaching segment");
		await act(async () => writer.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "text", text: "Live restored stream" })}\n`)));
		assert.match(nativeRoot()!.textContent!, /Live restored stream/);
		const earlierEntry = '[data-side-segment-id="earlier"]';
		assert.equal(document.querySelector(earlierEntry)?.getAttribute("aria-expanded"), "false");
		await f.clickSelector(earlierEntry);
		assert.equal(panel.getSnapshot().visible, true);
		assert.equal(nativeRoot()?.querySelector("textarea"), document.activeElement, "a direct Side request focuses the revealed editor");
		assert.equal(document.querySelector(earlierEntry)?.getAttribute("aria-expanded"), "true");
		assert.equal(f.layout().visible, true);
		await f.clickSelector('[data-testid="side-current-step"]');
		assert.deepEqual(f.layout().entries, [{ id: pluginIdentity }, blankIntent], "switch replaces only the exact native thread identity");
		assert.equal(panel.getSnapshot().active, NATIVE_SIDE_PANEL);
		assert.equal(sideInput()?.placeholder, "Ask a side question…");
		assert.equal(nativeRoot()!.querySelector('[data-testid="side-current-step"]'), null);
		await act(async () => { writer.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "text", text: "STALE OLD STREAM" })}\n`)); writer.close(); });
		assert.doesNotMatch(nativeRoot()!.textContent!, /STALE OLD STREAM/);
		await f.clickSelector('[aria-label="Close side conversation"]');
		assert.equal(sideInput(), null);
		assert.deepEqual(f.layout().entries, [{ id: pluginIdentity }]);
		assert.equal(panel.getSnapshot().entries.length, 1);
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("actual Chat restores a visible exact dock without autofocus, and explicit open supersedes another pending restore", async () => {
	const storage = stored(remembered(true));
	const first = deferred<Response>();
	const f = await fixture(storage, { list: () => first.promise.then(response => response.clone()) });
	try {
		assert.equal(nativeRoot(), undefined);
		assert.equal(sideInput(), null);
		mainInput().focus();
		assert.equal(document.activeElement, mainInput());
		f.setList(() => listed());
		await act(async () => first.resolve(listed()));
		assert.ok(nativeRoot());
		assert.equal(f.panel().getSnapshot().visible, true);
		assert.equal(document.activeElement, mainInput(), "restored visible composer must not autofocus");
		assert.match(nativeRoot()!.textContent!, /Saved earlier answer/);
		await f.enter(true);
		const pending = deferred<Response>();
		f.setList(() => pending.promise.then(response => response.clone()));
		await f.enter();
		assert.equal(nativeRoot(), undefined);
		const restoreRead = f.requests.filter(request => request.url.endsWith("/side-chats") && request.init?.signal).at(-1);
		assert.ok(restoreRead && !restoreRead.init!.signal!.aborted);
		await f.clickSelector('[data-side-segment-id="current"]');
		assert.equal(restoreRead.init!.signal!.aborted, true);
		assert.equal(document.querySelector('[data-testid="side-thread-popover"]'), null);
		assert.deepEqual(f.layout().entries, [blankIntent]);
		f.setList(() => listed());
		await act(async () => pending.resolve(listed()));
		assert.ok(nativeRoot());
		assert.equal(f.panel().getSnapshot().entries.length, 1);
		assert.ok(sideInput());
		assert.equal(document.querySelector('[data-testid="side-current-step"]'), null, "explicitly opened current segment wins over late old intent");
		assert.deepEqual(f.layout().entries, [blankIntent]);
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("a blank pin from before the SSR tail uses full canonical validation without expanding the transcript", async () => {
	const oldBlank = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread: { threadId: "side_earlier", segmentId: "earlier" } };
	const layout = { ...remembered(true), entries: [oldBlank] };
	const f = await fixture(stored(layout), { list: () => listed([]), tail: true });
	try {
		assert.ok(nativeRoot());
		assert.equal(sideInput()?.placeholder, "Ask a side question…");
		assert.ok(nativeRoot()!.querySelector('[data-testid="side-current-step"]'));
		assert.deepEqual(f.layout(), layout);
		assert.equal(f.requests.filter(request => request.url === "/api/chats/one" && request.init?.signal).length, 1);
		assert.ok(document.querySelector('[data-testid="load-earlier-messages"]'));
		assert.equal(document.querySelector('[data-source-message-id="earlier"]'), null, "validation does not adopt old rows or move the main scroll");
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("a saved pin is passive on mobile; an explicit Side request uses one fullscreen sheet", async () => {
	const storage = stored(remembered(false));
	const f = await fixture(storage);
	try {
		assert.ok(nativeRoot());
		await f.resize(600);
		assert.equal(nativeRoot(), undefined, "native editor is not mounted twice");
		assert.equal(document.querySelector('[data-testid="side-thread-sheet-backdrop"]'), null, "a hidden pin does not open a modal on resize");
		await f.enter(true);
		await f.enter();
		assert.equal(document.querySelector('[data-testid="side-thread-sheet-backdrop"]'), null, "restoration stays passive on a narrow entry");
		assert.deepEqual(f.layout(), remembered(false));
		await f.clickSelector('[data-side-segment-id="earlier"]');
		const sheet = document.querySelector('[data-testid="side-thread-sheet-backdrop"]')!;
		assert.ok(sheet);
		assert.equal(document.querySelectorAll('[data-testid="side-thread-input"]').length, 1);
		assert.match(sheet.textContent!, /Saved earlier answer/);
		await f.clickSelector('[data-testid="side-current-step"]');
		assert.deepEqual(f.layout().entries, [blankIntent], "a mobile retarget updates the saved identity, not visibility");
		assert.equal(f.layout().visible, false);
		await f.resize(900);
		assert.equal(document.querySelector('[data-testid="side-thread-sheet-backdrop"]'), null);
		assert.ok(nativeRoot());
		assert.equal(f.panel().getSnapshot().visible, false, "returning to desktop preserves the hidden intent");
		assert.equal(sideInput()?.placeholder, "Ask a side question…");
		f.assertReadOnly();
	} finally { await f.close(); }
});

const planTree = { version: 1, nodes: [{ id: "intro", title: "Synthetic plan node" }], edges: [] } satisfies PlanTree;
const planMessages: LhMessage[] = [
	{ ...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: "graph TD\n  intro[Synthetic plan node]" }, { id: "plan_call" })], { stopReason: "toolUse" }), id: "plan_message" },
	{ id: "plan_result", role: "toolResult", toolName: "plan_init", toolCallId: "plan_call", isError: false, timestamp: 1,
		content: [{ type: "text", text: "Plan saved" }], details: { ok: true, tree: planTree } },
	...messages,
];
for (const presentation of ["open", "reveal"] as const) for (const status of ["pending", "answered", "dismissed"] as const) test(`Structure links the ${presentation} ${status} selected quiz to the exact pose and node`, async () => {
	const occurrence = { messageId: "selected-pose", contentIndex: 1, toolCallId: "quiz-call", toolName: "selected_teach" };
	const input = { nodeId: "intro", question: "Public quiz stem", payload: { reference: "PRIVATE QUIZ PAYLOAD" } };
	const snapshot: PluginSelectedQuestionSnapshot = { protocolVersion: 3, occurrence, input,
		questionId: "selected-q", pluginId: "fixture", typeId: "selected", label: "Selected quiz", variant: "teach", teachPresentation: presentation,
		contractVersion: 1, questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false };
	const plan = planMessages.slice(0, 2);
	const history: LhMessage[] = [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "finish-probe" })], { stopReason: "toolUse" }), id: "probe" },
		{ id: "probe-result", role: "toolResult", toolName: "probe_done", toolCallId: "finish-probe", content: [], details: { ok: true }, isError: false, timestamp: 0 },
		buildProbeHandoffSteer("one"), ...plan, ...planBlocksFor([], plan, planTree, plan),
		{ ...fauxAssistantMessage([{ type: "text", text: "## Teaching passage" }, fauxToolCall(occurrence.toolName, input, { id: occurrence.toolCallId })], { stopReason: "toolUse" }),
			id: occurrence.messageId, lhQuestions: { [occurrence.contentIndex]: snapshot } },
	];
	if (status !== "pending") history.push({ role: "toolResult", id: "settlement", toolCallId: occurrence.toolCallId, toolName: occurrence.toolName,
		timestamp: 6, content: [], isError: false, lhQuestionOccurrence: occurrence, details: status === "answered"
			? { kind: "plugin-question", questionId: snapshot.questionId, pluginId: snapshot.pluginId, typeId: snapshot.typeId, contractVersion: 1, answer: "Learner answer", answeredAt: "2026-01-01T00:00:00Z" }
			: { kind: "plugin-question-cancelled", questionId: snapshot.questionId, reason: "dismissed", occurrence } });
	const f = await fixture(undefined, { kind: "fixture:lesson", initialShape: "teaching", recordMessages: history });
	try {
		await f.clickSelector('[data-testid="session-structure-chip"]');
		const outline = document.querySelector('[data-session-structure]');
		assert.ok(outline);
		const row = outline.querySelector(`[data-overview-question="${status}"]`);
		assert.ok(row, outline.textContent);
		assert.match(row.getAttribute("aria-label")!, /Public quiz stem/);
		assert.equal(row.closest('[data-overview-plan-node]')?.getAttribute("data-overview-plan-node"), "intro");
		assert.doesNotMatch(outline.textContent!, /PRIVATE QUIZ PAYLOAD/);
		const id = JSON.stringify(["entry", occurrence.messageId, occurrence.contentIndex, "overview"]);
		const transcript = document.querySelector<HTMLElement>('[data-page-main-body]')!;
		const target = resolveOverviewTarget(transcript, { id });
		assert.ok(target);
		assert.equal(target.hasAttribute("data-transcript-anchor"), status === "pending");
	} finally { await f.close(); }
});

const planLayout: PanelLayout = { entries: [{ id: NATIVE_PLAN_IDENTITY }, { id: pluginIdentity }],
	recent: [NATIVE_PLAN_IDENTITY, pluginIdentity], active: pluginIdentity, visible: true };
const planPopup = () => document.querySelector<HTMLElement>('[data-testid="plan-popup"]');

test("actual Chat retires a saved Plan tab and opens a cover without disturbing the other tabs", async () => {
	const f = await fixture(stored(planLayout, 2), { recordMessages: planMessages });
	try {
		const remaining = { entries: [{ id: pluginIdentity }], recent: [pluginIdentity], active: pluginIdentity, visible: true };
		assert.equal(planPopup(), null);
		assert.deepEqual(f.layout(), remaining);
		await f.clickSelector('[data-testid="plan-chip"]');
		const popup = planPopup();
		assert.ok(popup?.closest("[data-session-surface-mounts]"));
		assert.match(popup!.textContent!, /Synthetic plan node/);
		assert.deepEqual(f.panel().getSnapshot().entries.map(entry => entry.identity), [pluginIdentity]);
		assert.deepEqual(f.layout(), remaining);
		await f.clickSelector('[data-testid="plan-popup-close"]');
		assert.equal(planPopup(), null);
		assert.deepEqual(f.layout(), remaining);
		await f.enter(true);
		await f.enter();
		assert.equal(planPopup(), null, "the cover never reopens on re-entry");
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("actual Chat does not restore a saved Plan pin without a session plan", async () => {
	const f = await fixture(stored(planLayout, 2));
	try {
		assert.equal(planPopup(), null);
		assert.deepEqual(f.panel().getSnapshot().entries.map(entry => entry.identity), [pluginIdentity]);
		assert.deepEqual(f.layout(), { entries: [{ id: pluginIdentity }], recent: [pluginIdentity], active: pluginIdentity, visible: true });
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("legacy floating chat becomes an inactive tab and the top button reopens the last visited segment", async () => {
	const intent = { ...nativeIntent, frame: { x: 100, y: 120, width: 400, height: 300 } };
	const storage = stored({ entries: [{ id: pluginIdentity }], recent: [pluginIdentity], active: pluginIdentity, visible: false, floating: [intent] }, 2);
	storage.set("lh:side-thread-mode:v2", "popover");
	const f = await fixture(storage);
	try {
		assert.ok(nativeRoot());
		assert.equal(f.layout().visible, false);
		assert.deepEqual(f.layout().active, pluginIdentity);
		assert.equal(f.layout().floating?.length ?? 0, 0);
		await f.clickSelector('[aria-label="Open Side Chat"]');
		assert.equal(f.panel().getSnapshot().active, NATIVE_SIDE_PANEL);
		assert.equal(f.layout().visible, true);
		await f.clickSelector('[aria-label="Close side conversation"]');
		assert.equal(nativeRoot(), undefined);
		await f.clickSelector('[aria-label="Open Side Chat"]');
		assert.match(nativeRoot()!.textContent!, /Saved earlier answer/);
		assert.ok(document.querySelector('[data-testid="side-current-step"]'));
		assert.equal(document.querySelector('[data-testid="side-thread-popover"]'), null);
		f.assertReadOnly();
	} finally { await f.close(); }
});

for (const interaction of ["untouched", "synthetic input", "typed", "typed then blurred", "typed then hidden", "selected", "opened"] as const) test(`late native restore respects fallback state: ${interaction}`, async () => {
	const saved: PanelLayout = { ...remembered(true), entries: [{ id: pluginIdentity }, nativeIntent], recent: [pluginIdentity, NATIVE_SIDE_PANEL_IDENTITY] };
	const pending = deferred<Response>();
	const f = await fixture(stored(saved), { list: () => pending.promise.then(response => response.clone()) });
	try {
		const panel = f.panel();
		const fallback = panel.getSnapshot().entries.find(entry => entry.identity?.[0] === "plugin");
		assert.ok(fallback);
		assert.equal(panel.getSnapshot().active, fallback.id);
		assert.equal(nativeRoot(), undefined);
		const input = fallback.root.querySelector<HTMLInputElement>("[data-notes-input]")!;
		mainInput().focus();
		if (interaction === "selected") await f.clickSelector('[role="tab"][aria-selected="true"]');
		if (interaction === "opened") await f.openPlugin();
		if (interaction === "synthetic input") {
			await act(async () => {
				input.value = "Plugin hydrated value";
				input.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
		}
		if (interaction.startsWith("typed")) {
			await act(async () => {
				input.focus();
				input.value = "A draft in progress";
				// Linkedom has no trusted input source. The Chrome smoke
				// separately exercises real typing and native event trust.
				const event = new window.Event("input", { bubbles: true });
				Object.defineProperty(event, "isTrusted", { value: true });
				input.dispatchEvent(event);
				if (interaction === "typed then blurred") mainInput().focus();
			});
		}
		if (interaction === "typed then hidden") await f.clickSelector('[aria-label="Hide right panel"]');
		const focused = document.activeElement;
		assert.equal(focused, interaction === "typed" ? input : interaction === "typed then hidden"
			? document.querySelector('[aria-label="Show right panel"]') : mainInput());
		f.setList(() => listed());
		await act(async () => pending.resolve(listed()));
		const native = nativeRoot();
		assert.ok(native, "the exact dock attaches even when activation is suppressed");
		assert.match(native.textContent!, /Saved earlier answer/);
		assert.deepEqual(panel.getSnapshot().entries.map(entry => entry.identity), [pluginIdentity, NATIVE_SIDE_PANEL_IDENTITY]);
		const promote = interaction === "untouched" || interaction === "synthetic input";
		assert.equal(panel.getSnapshot().active, promote ? NATIVE_SIDE_PANEL : fallback.id);
		assert.equal(native.hidden, !promote);
		assert.equal(document.activeElement, focused, "passive restore never takes focus away from the learner");
		assert.equal(input.value, interaction.startsWith("typed") ? "A draft in progress" : interaction === "synthetic input" ? "Plugin hydrated value" : "");
		if (interaction === "typed then hidden") {
			assert.equal(panel.getSnapshot().visible, false);
			await f.clickSelector('[aria-label="Show right panel"]');
			assert.equal(panel.getSnapshot().visible, true);
			assert.equal(panel.getSnapshot().active, fallback.id);
			assert.equal(native.hidden, true);
			assert.equal(input.value, "A draft in progress");
		}
		const explicit = interaction === "selected" || interaction === "opened";
		assert.deepEqual(f.layout().active, explicit ? pluginIdentity : NATIVE_SIDE_PANEL_IDENTITY,
			"only explicit selection or open changes the remembered active tab");
		assert.deepEqual(f.layout().recent, explicit ? [NATIVE_SIDE_PANEL_IDENTITY, pluginIdentity] : saved.recent);
		if (interaction === "opened") {
			await f.clickSelector('[data-side-segment-id="earlier"]');
			assert.equal(panel.getSnapshot().active, NATIVE_SIDE_PANEL);
			assert.deepEqual(f.layout().active, NATIVE_SIDE_PANEL_IDENTITY, "explicitly opening a docked Side Question selects it");
			assert.deepEqual(f.layout().recent, saved.recent);
		}
		if (interaction === "typed then blurred" || interaction === "typed then hidden") {
			await act(async () => rightPanelLayouts(document).update(["home"], layout => ({ ...layout, width: 430 })));
			assert.equal(panel.getSnapshot().active, fallback.id, "an unrelated preference publish can't undo the fallback use");
		}
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("a late missing verdict from a departed Activity lifetime cannot prune another entry's restored native dock", async () => {
	const storage = stored(remembered(true));
	const pending = deferred<Response>();
	const f = await fixture(storage, { list: () => pending.promise.then(response => response.clone()) });
	try {
		const first = findCurrentSurfaceBoundary(document)!;
		const oldRead = f.requests.filter(request => request.url.endsWith("/side-chats") && request.init?.signal).at(-1);
		assert.ok(oldRead && !oldRead.init!.signal!.aborted);
		await f.enter(true);
		assert.equal(first.signal.aborted, true);
		assert.equal(oldRead.init!.signal!.aborted, true);
		f.setList(() => listed());
		await f.enter();
		assert.ok(nativeRoot());
		assert.notEqual(findCurrentSurfaceBoundary(document)?.target, first.target);
		assert.deepEqual(f.layout(), remembered(true));
		await act(async () => pending.resolve(listed([])));
		assert.ok(nativeRoot());
		assert.match(nativeRoot()!.textContent!, /Saved earlier answer/);
		assert.deepEqual(f.layout(), remembered(true));
		assert.equal(f.panel().getSnapshot().entries.length, 1);
		f.assertReadOnly();
	} finally { await f.close(); }
});

test("actual Chat prunes only definitive missing native identity, retaining transient failures without ghost tabs", async () => {
	for (const failed of [false, true]) {
		const storage = stored(remembered(true));
		const f = await fixture(storage, { list: () => failed ? new Response("unavailable", { status: 503 }) : listed([]) });
		try {
			assert.equal(nativeRoot(), undefined);
			assert.equal(sideInput(), null);
			assert.equal(f.panel().getSnapshot().entries.length, 0);
			assert.equal(f.panel().getSnapshot().visible, false);
			assert.deepEqual(f.layout().entries, failed ? [nativeIntent] : []);
			assert.ok(f.requests.every(request => request.url !== `/api/chats/one/side-chats/${thread.id}`), "non-admitted intent never attaches");
			f.assertReadOnly();
		} finally { await f.close(); }
	}
});
