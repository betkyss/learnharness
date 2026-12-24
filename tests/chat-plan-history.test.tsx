import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import { newAnswerResult, type LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

function check(id: string): LhMessage[] {
	return [{
		id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
		stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "text", text: "Introduction." }, { type: "text", text: `${id} passage.` },
			{ type: "toolCall", id: `quiz-${id}`, name: "quiz", arguments: { type: "check", nodeId: "orbit", question: "What stays fixed?", options: [{ label: "The sum" }, { label: "Each distance" }], correctAnswer: "The sum", explanation: "The distances trade off." } }],
	}, newAnswerResult(`quiz-${id}`, "quiz", {
		kind: "quiz", questionType: "check", questionText: "What stays fixed?", dontKnow: true, answers: [], answeredAt: "2026-01-01T00:00:00Z",
	})];
}

async function mountHistory(tail: LhMessage[], messages: LhMessage[], initialPlanSteps?: [string, string][], mobile = false) {
	const full = Promise.withResolvers<Response>();
	let reads = 0;
	const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="lesson" title="Synthetic lesson" initialMessages={tail}
		initialTruncated initialPlanSteps={initialPlanSteps} initialTotalMessages={messages.length} initialPlanTree={{ nodes: [{ id: "orbit", title: "Orbit" }], edges: [], version: 1 }} />, {
		pathname: "/chat/lesson",
		prepareDom({ window }) {
			const proto = window.HTMLElement.prototype;
			const saved: (() => void)[] = [];
			function shim(object: object, key: string, value: unknown) {
				const prior = Object.getOwnPropertyDescriptor(object, key);
				Object.defineProperty(object, key, { configurable: true, value });
				saved.push(() => prior ? Object.defineProperty(object, key, prior) : Reflect.deleteProperty(object, key));
			}
			shim(globalThis, "ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
			shim(globalThis, "HashChangeEvent", window.Event);
			if (mobile) {
				shim(window, "innerWidth", 390);
				shim(window, "matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
			}
			shim(window, "location", new URL("http://fixture/chat/lesson"));
			const rect = proto.getBoundingClientRect;
			shim(proto, "getBoundingClientRect", function (this: HTMLElement) {
				const box = rect.call(this);
				if (this.classList.contains("lh-dock-block") && this.querySelector('[data-testid="question-dock"]')) box.height = 400;
				return box;
			});
			shim(proto, "offsetWidth", 900);
			shim(proto, "clientWidth", 900);
			shim(proto, "clientHeight", 600);
			shim(window.SVGElement.prototype, "getComputedTextLength", () => 80);
			shim(window.SVGElement.prototype, "getBBox", () => ({width: 80, height: 12}));
			shim(window.document, "createRange", () => ({ selectNodeContents() {}, getClientRects: () => [{ width: 80, top: 0 }] }));
			shim(proto, "getAnimations", () => []);
			shim(proto, "scrollTo", () => {});
			return () => saved.forEach(restore => restore());
		},
		fetch: async input => {
			const url = String(input);
			if (url === "/api/chats/lesson") { reads++; return full.promise; }
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url.includes("?view=meta")) return Response.json({ messageCount: messages.length, lastMessageId: tail.at(-1)?.id, turnInFlight: false });
			if (url.includes("?tail=")) return Response.json({ messages: tail, truncated: true, totalMessages: messages.length });
			return Response.json({ threads: [], jobs: [], turns: [] });
		},
	});
	return { ...fixture, reads: () => reads, finish: () => act(async () => { full.resolve(Response.json({ messages, truncated: false })); }) };
}

for (const trigger of ["plan", "hash"] as const) test(`${trigger} reveals the first passage on navigation, not a later check from the tail`, async () => {
	const tail: LhMessage[] = [...check("later"), { role: "user", id: "last", content: "Done.", timestamp: 2 }];
	const messages: LhMessage[] = [...check("first"), ...Array.from({ length: 14 }, (_, i) => ({ role: "user" as const, id: `u${i}`, content: `Entry ${i}`, timestamp: 1 })), ...tail];
	const fixture = await mountHistory(tail, messages, [["orbit", "plan:first-t1"]]);
	const href = "#message-plan%3Afirst-t1";
	try {
		const { document } = fixture;
		const link = () => document.querySelector('[data-testid="plan-popup"] a');
		assert.equal(fixture.reads(), 0);
		if (trigger === "plan") {
			await fixture.click(document.querySelector<HTMLElement>('[data-testid="plan-chip"]')!);
			assert.ok(document.querySelector('[data-testid="plan-popup"] [data-testid="plan-node-orbit"]'));
			assert.equal(link()?.getAttribute("href"), href);
			assert.equal(fixture.reads(), 0, "opening the plan does not fetch full history");
			assert.equal(document.getElementById("message-plan:first-t1"), null);
			window.location.hash = href;
			const click = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { button: 0 });
			await act(async () => { link()!.dispatchEvent(click); });
			assert.equal(document.querySelector('[data-testid="plan-popup"]'), null, "following a step closes the Plan cover");
		} else {
			window.location.hash = href;
			await act(async () => { window.dispatchEvent(new window.Event("hashchange")); });
		}
		assert.equal(fixture.reads(), 1);
		await fixture.finish();
		const target = document.getElementById("message-plan:first-t1");
		assert.equal(target?.textContent, "first passage.");
		assert.ok(target?.closest("[data-transcript-row]"));
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
		assert.ok(target?.hasAttribute("data-source-arrival"));
	} finally {
		// Clear the navigation highlight timer before removing the DOM.
		window.location.hash = "";
		window.dispatchEvent(new window.Event("hashchange"));
		await fixture.close();
	}
});

test("adopting an answered question releases the dock without pulling a reader to the bottom", async () => {
	const later = check("later");
	const fixture = await mountHistory(later.slice(0, 1), [...check("first"), ...later, { role: "user", id: "last", content: "Done.", timestamp: 2 }]);
	try {
		const { document } = fixture;
		const content = document.querySelector<HTMLElement>("[data-session-find-root]")!.parentElement!;
		const scroll = content.parentElement!;
		const spacer = content.querySelector<HTMLElement>('[data-testid="dock-spacer"]')!;
		await fixture.click(document.querySelector<HTMLElement>('[data-testid="plan-chip"]')!);
		assert.ok(parseFloat(spacer.style.height) >= 400);
		// Inside the normal lockstep tolerance (24px), but actually reading.
		Object.defineProperties(scroll, { clientHeight: { value: 600 }, scrollHeight: { value: 1200 } });
		scroll.scrollTop = 580;
		await fixture.finish();
		assert.ok(parseFloat(spacer.style.height) < 400);
		assert.equal(scroll.scrollTop, 580);
		assert.equal(content.style.minHeight, "max(100%, 1180px)");
		await act(async () => {
			scroll.scrollTop = 0;
			scroll.dispatchEvent(new window.Event("scroll"));
		});
		assert.ok(!content.style.minHeight, "the viewport no longer needs a floor");
	} finally { await fixture.close(); }
});

for (const mobile of [false, true]) test(`Structure loads missing history on demand and jumps from ${mobile ? "a phone sheet" : "a desktop tab"}`, async () => {
	const messages: LhMessage[] = Array.from({ length: 60 }, (_, i) => ({ role: "user", id: `u${i}`, content: `Entry ${i}`, timestamp: i }));
	const fixture = await mountHistory(messages.slice(-5), messages, undefined, mobile);
	try {
		const { document } = fixture;
		assert.equal(fixture.reads(), 0);
		await fixture.click(document.querySelector<HTMLElement>('[data-testid="session-structure-chip"]')!);
		assert.equal(fixture.reads(), 1);
		assert.equal(document.querySelector("[data-session-structure]"), null);
		await fixture.finish();
		const entry = document.querySelector<HTMLElement>('[data-session-structure] [aria-label="You: Entry 0"]');
		assert.ok(entry);
		assert.equal(Boolean(entry.closest('[role="dialog"]')), mobile);
		assert.equal(document.querySelector('[data-transcript-row-id="u0"]'), null);
		await fixture.click(entry);
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
		assert.ok(document.querySelector('[data-transcript-row-id="u0"]'));
		assert.ok(document.querySelector('[data-transcript-row-id="u0"] [data-source-arrival]'));
		assert.equal(Boolean(document.querySelector('[data-session-structure]')), !mobile);
		assert.equal(fixture.reads(), 1);
	} finally { await fixture.close(); }
});
