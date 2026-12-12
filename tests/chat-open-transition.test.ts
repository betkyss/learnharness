import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	CHAT_REVEAL_FALLBACK_MS,
	CHAT_SETTLE_FALLBACK_MS,
	defaultCachedDockReserve,
	isRouteContentReadyForReveal,
	shouldRevealChatViewport,
} from "../components/chat-open-transition.ts";

function parseRoot(innerHtml: string): Element {
	const { document } = parseHTML(`<!doctype html><html><body><div id="root">${innerHtml}</div></body></html>`);
	return document.getElementById("root")!;
}

describe("chat-open-transition: zero-blink session open gating", () => {
	it("holds populated non-hash chats hidden until initial bottom scroll settles", () => {
		assert.equal(shouldRevealChatViewport({ hasMessages: true, hasHash: false, scrollSettled: false }), false);
		assert.equal(shouldRevealChatViewport({ hasMessages: true, hasHash: false, scrollSettled: true }), true);
		assert.equal(shouldRevealChatViewport({ hasMessages: false, hasHash: false, scrollSettled: false }), true);
		assert.equal(shouldRevealChatViewport({ hasMessages: true, hasHash: true, scrollSettled: false }), true);
	});

	it("keeps SidebarLayout overlay mounted across empty commits, loading.tsx, and unsettled Chat", () => {
		assert.equal(isRouteContentReadyForReveal(null, "chat-b"), false);
		assert.equal(isRouteContentReadyForReveal(parseRoot(""), "chat-b"), false);
		assert.equal(
			isRouteContentReadyForReveal(parseRoot('<script></script><div hidden>hidden</div>'), "chat-b"),
			false,
		);
		// Next.js loading.tsx must NOT dismiss SidebarLayout's single SessionPending overlay.
		assert.equal(
			isRouteContentReadyForReveal(
				parseRoot('<div data-session-surface="" data-testid="chat-route-loading">Loading</div>'),
				"chat-b",
			),
			false,
		);
		// Unsettled Chat (before scrollTop=scrollHeight & dock measurement) stays covered.
		assert.equal(
			isRouteContentReadyForReveal(
				parseRoot('<div data-session-surface=""><div data-chat-id="chat-b" data-chat-ready="false"></div></div>'),
				"chat-b",
			),
			false,
		);
		// Stale previous Chat must NOT prematurely reveal the new arrival.
		assert.equal(
			isRouteContentReadyForReveal(
				parseRoot('<div data-session-surface=""><div data-chat-id="chat-a" data-chat-ready="true"></div></div>'),
				"chat-b",
			),
			false,
		);
		// Destination Chat settled at bottom -> reveal immediately!
		assert.equal(
			isRouteContentReadyForReveal(
				parseRoot('<div data-session-surface=""><div data-chat-id="chat-b" data-chat-ready="true"></div></div>'),
				"chat-b",
			),
			true,
		);
		// Non-chat fallback route (e.g. not-found) reveals immediately.
		assert.equal(
			isRouteContentReadyForReveal(parseRoot('<main><h1>Not found</h1></main>'), "chat-b"),
			true,
		);
	});

	it("uses mobile-sized dock reserve default for cached previews and sane fail-open ceilings", () => {
		assert.equal(defaultCachedDockReserve(true), 76);
		assert.equal(defaultCachedDockReserve(false), 136);
		assert.ok(CHAT_SETTLE_FALLBACK_MS > 0 && CHAT_SETTLE_FALLBACK_MS <= 500);
		assert.ok(CHAT_REVEAL_FALLBACK_MS > CHAT_SETTLE_FALLBACK_MS);
	});

	it("wires pre-paint TranscriptElementReporter, scroll-button suppression, and reduced-motion reveal CSS", () => {
		const chatSrc = readFileSync(new URL("../components/chat.tsx", import.meta.url), "utf8");
		const sidebarSrc = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
		const pendingSrc = readFileSync(new URL("../components/session-pending.tsx", import.meta.url), "utf8");
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

		const reporterBlock = /function TranscriptElementReporter[\s\S]*?\n\}/.exec(chatSrc)?.[0] ?? "";
		assert.match(reporterBlock, /useIsoLayoutEffect/);
		assert.doesNotMatch(reporterBlock, /setInterval/);
		assert.match(chatSrc, /suppressScrollButton=\{!chatReady\}/);
		assert.match(chatSrc, /data-chat-ready=\{chatReady \? "true" : "false"\}/);
		assert.match(chatSrc, /<div ref=\{pageFrameRef\} data-page-frame="" data-session-surface="" className="flex h-dvh min-w-0">/);
		assert.match(chatSrc, /data-page-main-body=""\s+data-chat-id=\{chatId\}\s+data-chat-ready=/);

		assert.match(sidebarSrc, /isRouteContentReadyForReveal/);
		assert.match(sidebarSrc, /preloadCachedTranscript/);
		assert.match(sidebarSrc, /"data-chat-ready"/);

		assert.match(pendingSrc, /export function preloadCachedTranscript/);
		assert.match(pendingSrc, /lh-session-loading-body/);

		assert.match(css, /@keyframes lh-chat-reveal/);
		assert.match(css, /@keyframes lh-session-loading-in/);
		assert.match(css, /\.lh-chat-reveal\s*\{/);
		assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.lh-chat-reveal/);
	});
});
