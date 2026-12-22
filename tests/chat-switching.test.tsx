import assert from "node:assert/strict";
import { test } from "node:test";
import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import ChatLoading from "../app/chat/[id]/loading.tsx";
import { isRouteContentReadyForReveal } from "../components/chat-open-transition.ts";
import { cacheChatTail, getCachedChatTail, prefetchChatTail, getSwrData, retainImageSnapshot, setSwrData, SWR_KEYS } from "../components/client-swr.ts";
import { SessionPending } from "../components/session-pending.tsx";
import { SidebarChatPreviewIdContext } from "../components/sidebar.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("switching shows one target header, destination transcript rows and only the target session's controls", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, null);
	const route = (id: string) => <PathParamsContext.Provider value={{ id }}><ChatLoading /></PathParamsContext.Provider>;
	try {
		setSwrData(SWR_KEYS.chats, [
			{ id: "a", title: "Lesson A", phase: "teach", kind: "teach" },
			{ id: "b", title: "Practice B", phase: "probe", kind: "practice" },
			{ id: "c", title: "Lesson C", phase: "teach", kind: "teach", hasPlan: true },
		]);
		cacheChatTail("a", {
			id: "a", title: "Older lesson title", kind: "teach", initialPhase: "teach",
			tree: { nodes: [{ id: "s", title: "A plan" }], edges: [], version: 1 },
			messages: [{ role: "user", id: "a-message", content: "Only in lesson A", timestamp: 1 }],
		});
		await fixture.render(route("a"));
		const { document } = fixture;
		assert.equal(document.querySelectorAll('header [aria-label="Open sidebar"]').length, 1);
		assert.equal(document.querySelector("header [data-plugin-chrome-title]")?.textContent, "Lesson A");
		assert.ok(document.querySelector("header [data-testid=plan-chip]"));
		assert.equal(document.querySelector("header [data-testid=phase-chip]")?.textContent, "Teaching");
		assert.match(document.querySelector('[data-transcript-row-id="a-message"] [data-testid=user-message]')?.textContent ?? "", /Only in lesson A/);
		await fixture.render(route("b"));
		assert.equal(document.querySelector("header [data-plugin-chrome-title]")?.textContent, "Practice B");
		assert.ok(document.querySelector('header [role=status][aria-label="Loading session"]'));
		assert.equal(document.querySelector("header [data-testid=phase-chip]")?.textContent, "Practice");
		assert.equal(document.querySelector("[data-testid=plan-chip]"), null);
		assert.equal(document.querySelector("[data-transcript-row-id]"), null);
		await fixture.render(route("c"));
		assert.equal(document.querySelector("header [data-plugin-chrome-title]")?.textContent, "Lesson C");
		assert.ok(document.querySelector("header [data-testid=plan-chip]:disabled"));
		assert.equal(document.querySelector("header [data-testid=phase-chip]")?.textContent, "Teaching");
		assert.equal(document.querySelector("[data-transcript-row-id]"), null);
		await fixture.render(route("a"));
		assert.match(document.body.textContent ?? "", /Only in lesson A/);
		assert.doesNotMatch(document.querySelector("header")?.textContent ?? "", /Practice B/);
	} finally {
		await fixture.close();
	}
});

test("the route fallback doesn't mount a second transcript while the sidebar covers the same lesson", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, null);
	try {
		cacheChatTail("covered", {
			id: "covered", title: "Covered lesson", kind: "teach",
			messages: [{ role: "user", id: "covered-message", content: "Once only", timestamp: 1 }],
		});
		const render = (previewId: string | null) => fixture.render(<>
			{previewId === "covered" && <SessionPending id={previewId} />}
			<div id="route" inert={Boolean(previewId)}>
				<SidebarChatPreviewIdContext.Provider value={previewId}>
					<PathParamsContext.Provider value={{ id: "covered" }}><ChatLoading /></PathParamsContext.Provider>
				</SidebarChatPreviewIdContext.Provider>
			</div>
		</>);
		await render("covered");
		const { document } = fixture;
		const route = document.querySelector("#route")!;
		assert.equal(document.querySelectorAll("header").length, 1);
		assert.equal(document.querySelectorAll('[data-transcript-row-id="covered-message"]').length, 1);
		assert.ok(route.querySelector('[data-testid="chat-route-loading"][aria-hidden="true"]'));
		assert.equal(isRouteContentReadyForReveal(route, "covered"), false, "the marker must still block reveal");
		for (const previewId of ["another-lesson", null]) {
			await render(previewId);
			assert.equal(route.querySelector("header [data-plugin-chrome-title]")?.textContent, "Covered lesson");
			assert.ok(route.querySelector('[data-transcript-row-id="covered-message"]'));
		}
	} finally {
		await fixture.close();
	}
});

test("a cached lesson without a sidebar summary shows its final phase and inert plugin actions", async () => {
	let predicates = 0;
	let runs = 0;
	const fixture = await mountPluginChrome({ activate(ctx) {
		ctx.registerAction({ id: "inspect", name: "Inspect", disabled() { predicates++; return false; }, run() { runs++; } });
		ctx.placeAction({ id: "inspect", actionId: "inspect", location: "top-bar", sessions: ["teaching"] });
	} }, null);
	try {
		const call = (name: string, args: Record<string, string>) => ({
			role: "assistant" as const, id: name, content: [{ type: "toolCall" as const, id: name, name, arguments: args }],
			api: "openai-completions" as const, provider: "fixture", model: "synthetic",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse" as const, timestamp: 1,
		});
		cacheChatTail("phase-only", {
			id: "phase-only", title: "Transition to teaching", kind: "teach", initialPhase: "probe",
			messages: [
				call("probe_done", {}),
				{ role: "toolResult", id: "probe-result", toolCallId: "probe_done", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 },
				call("quiz", { type: "check", nodeId: "node", question: "Answer?", correctAnswer: "yes" }),
			],
		});
		await fixture.render(<PathParamsContext.Provider value={{ id: "phase-only" }}><ChatLoading /></PathParamsContext.Provider>);
		assert.equal(fixture.document.querySelector("header [data-testid=phase-chip]")?.textContent, "Teaching");
		await fixture.resize(1600);
		const button = fixture.document.querySelector<HTMLButtonElement>('header [aria-label="Inspect"]');
		assert.ok(button?.disabled);
		await fixture.click(button);
		assert.deepEqual([predicates, runs], [0, 0]);
	} finally {
		await fixture.close();
	}
});

test("displayed session images survive the route handoff while idle snapshots are bounded", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const keys = Array.from({ length: 7 }, (_, i) => `image:fixture-${i}`);
	const leave = keys.map(key => retainImageSnapshot(key));
	for (const key of keys) setSwrData(key, key, { persist: false });
	leave.forEach(release => release());
	const settle = keys.map(key => retainImageSnapshot(key));
	t.mock.timers.tick(10_000);
	assert.deepEqual(keys.map(key => getSwrData(key)), keys, "a live route can take over every displayed image");
	settle.forEach(release => release());
	t.mock.timers.tick(10_000);
	assert.equal(keys.filter(key => getSwrData(key)).length, 4, "idle image memory is bounded again");
});

test("a speculative tail response cannot replace the snapshot from the live route", async (t) => {
	const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
	t.after(() => Object.defineProperty(globalThis, "navigator", oldNavigator));
	let respond!: (response: Response) => void;
	const fetch = t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { respond = resolve; }));
	prefetchChatTail("prefetch-race");
	await Promise.resolve();
	assert.equal(fetch.mock.callCount(), 1);
	const live = { id: "prefetch-race", title: "Live", messages: [], turnInFlight: true };
	cacheChatTail(live.id, live);
	respond(Response.json({ title: "Speculative", messages: [], turnInFlight: false }));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(getCachedChatTail(live.id), live);
});
