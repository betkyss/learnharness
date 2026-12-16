import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSideQuestionActions, SideThreadBody, sideThreadPlaceholder, type SideThreadHandlers } from "../components/side-thread.tsx";
import { isMobileSheetViewport, isMobileTouchViewport } from "../components/use-narrow-viewport.ts";
import type { SideThreadState } from "../components/use-side-thread.ts";
import { ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, ANTIGRAVITY_SIDE_UNSYNCHRONIZED } from "../src/core/contracts/antigravity.ts";

const state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [
	{ id: "question", role: "user", text: "Why?", quotes: ["Selected words"], at: "2026-11-05T00:00:01Z" },
	{ id: "answer", role: "assistant", text: "Because it is continuous.", at: "2026-11-05T00:00:02Z" },
], answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" } };
const handlers = { onAsk: async () => true, onStop() {}, onExpand() {}, onFloat() {}, onClose() {} };
const render = (s = state, dictation?: SideThreadHandlers["dictation"], onCurrentStep?: () => void, mobileSheet = false) =>
	parseHTML(`<html><body>${renderToStaticMarkup(<SideThreadBody state={s} dictation={dictation} onCurrentStep={onCurrentStep} mobileSheet={mobileSheet} {...handlers} />)}</body></html>`).document;

describe("floating/docked raw side conversation", () => {
	it("matches main chat message styling (full-width left-bordered You card + assistant MessageResponse) with no summary, tutor toggle, or delete action", () => {
		const doc = render();
		const learner = doc.querySelector('[data-testid="side-learner-message"]')!;
		const helper = doc.querySelector('[data-testid="side-helper-message"]')!;
		assert.match(learner.textContent!, /You/);
		assert.match(learner.textContent!, /Selected words/);
		assert.match(learner.textContent!, /Why\?/);
		assert.match(helper.textContent!, /Because it is continuous/);
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.ok(learner.classList.contains("w-full"), "learner card is full width like main chat");
		assert.ok(learner.classList.contains("bg-card"), "learner card uses bg-card like main chat");
		assert.ok(learner.classList.contains("border-muted-foreground/30"), "learner card carries main-chat left accent border");
		assert.equal(learner.classList.contains("max-w-[70%]"), false, "no narrow right-aligned chat bubble");
		assert.equal(learner.classList.contains("ml-auto"), false);
		assert.ok(learner.querySelector(".lh-prose"), "learner body uses main-chat prose typography");
		assert.ok(helper.classList.contains("is-assistant"), "helper uses Message from=assistant");
		assert.ok(helper.querySelector(".lh-prose"), "helper uses MessageResponse .lh-prose typography");
		assert.equal(helper.classList.contains("bg-muted"), false);
		// Unified main-chat composer pill with circular send button inside (no + attach or sparkles model button).
		const surface = doc.querySelector('[data-testid="side-composer-surface"]')!;
		assert.ok(surface.classList.contains("rounded-[24px]"), "composer uses unified 24px pill radius");
		const sendBtn = doc.querySelector('[aria-label="Send side question"]')!;
		assert.ok(surface.contains(sendBtn), "send button lives inside the unified composer pill");
		assert.ok(sendBtn.querySelector("svg.lucide-arrow-up"), "idle send button uses ArrowUpIcon");
		assert.equal(sendBtn.querySelector(".bg-destructive"), null, "idle send does not use stop styling");
		assert.equal(doc.querySelector('[data-testid="mobile-attach-button"]'), null, "no + attachment button in Side question");
		assert.equal(doc.querySelector('[data-testid="mobile-session-settings-trigger"]'), null, "no model sparkles trigger in Side question");
		assert.ok(doc.querySelector('[title="Pin to side"] svg.lucide-pin'));
		assert.ok(doc.querySelector('[aria-label="Close side conversation"]'));
		assert.ok(doc.querySelector('[aria-label="Dock side conversation"]'));
		assert.equal(doc.querySelector('[data-testid="side-note"]'), null);
		assert.doesNotMatch(doc.body.textContent!, /Tell tutor|Send to tutor|Delete/);
	});
	it("uses the exact main-chat PendingTurnIndicator (BrailleSpinner + THINKING… Shimmer) before streamText arrives", () => {
		const doc = render({ ...state, answering: true, streamText: "" });
		const pending = doc.querySelector('[data-testid="side-streaming-answer"]')!;
		assert.match(pending.textContent!, /THINKING…/);
		assert.ok(pending.querySelector('[aria-label="Thinking"]'), "BrailleSpinner uses Thinking label");
		assert.ok(pending.innerHTML.includes("uppercase"), "uses main-chat uppercase font-ui indicator");
	});
	it("keeps an old conversation editable without adding a context-status line", () => {
		const doc = render(state, undefined, () => {});
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
		assert.equal(doc.querySelector('[data-testid="side-current-step"]')!.textContent?.trim(), "Go to current step");
		assert.equal(render().querySelector('[data-testid="side-current-step"]'), null, "current conversations need no navigation row");
	});
	it("offers Stop inside the pill while streaming, never blocks the main answer, and preserves draft editing", () => {
		const doc = render({ ...state, answering: true, streamText: "Partial helper reply" });
		const stream = doc.querySelector('[data-testid="side-streaming-answer"]')!;
		assert.match(stream.textContent!, /Partial helper reply/);
		assert.ok(stream.querySelector(".lh-prose"), "streaming reply renders with MessageResponse .lh-prose");
		const stopBtn = doc.querySelector('[aria-label="Stop side answer"]')!;
		assert.ok(doc.querySelector('[data-testid="side-composer-surface"]')!.contains(stopBtn));
		assert.ok(stopBtn.querySelector(".bg-destructive.text-destructive-foreground svg.lucide-square"));
		assert.ok(!stopBtn.hasAttribute("disabled"));
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
	});
	it("repairs only the arriving helper reply, not finished or stopped history", () => {
		const text = "a **bold";
		const reply = { id: "partial", role: "assistant" as const, text, at: "" };
		const live = render({ ...state, messages: [...state.messages, reply], answering: true, streamText: text });
		assert.equal(live.querySelector('[data-testid="side-streaming-answer"] strong')?.textContent, "bold");
		assert.equal(live.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.equal([...live.querySelectorAll('[data-testid="side-helper-message"]')].at(-1)?.textContent, text);
		const stopped = render({ ...state, messages: [...state.messages, { ...reply, stopped: true }] });
		assert.equal(stopped.querySelector('[data-testid="side-streaming-answer"]'), null);
		assert.equal(stopped.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.ok(stopped.body.textContent?.includes(text));
	});
	it("can return a docked conversation to its floating window", () => {
		const doc = render({ ...state, mode: "panel" });
		assert.ok(doc.querySelector('[aria-label="Float side conversation"]'));
		assert.ok(doc.querySelector('[title="Unpin to float"] svg.lucide-pin-off'));
	});
	it("uses the unified pill dictation button and 10-bar InlineDictationIndicator while recording", () => {
		const dictation = { phase: "idle" as const, active: false, blocked: false, error: null, levelRef: { current: 0 }, toggle() {}, finish: async () => {}, clearError() {} };
		const idle = render(state, dictation);
		const surface = idle.querySelector('[data-testid="side-composer-surface"]')!;
		assert.ok(surface.querySelector('[data-testid="side-dictation-toggle"]'));
		assert.equal(idle.querySelector('[data-testid="side-dictation-indicator"]'), null);
		const active = render(state, { ...dictation, phase: "recording", active: true });
		const activeSurface = active.querySelector('[data-testid="side-composer-surface"]')!;
		assert.equal(activeSurface.getAttribute("data-recording"), "true");
		const indicator = active.querySelector('[data-testid="side-dictation-indicator"]')!;
		assert.ok(indicator, "uses InlineDictationIndicator inside the pill");
		assert.equal(indicator.querySelectorAll("span.rounded-full.bg-muted-foreground\\/70, span").length >= 11, true);
		assert.equal(active.querySelector('[data-testid="side-input-meter"]'), null, "legacy 3-bar meter is retired");
		assert.ok(active.querySelector("textarea")!.classList.contains("hidden"), "textarea hides while recording indicator owns the pill");
		const toggle = active.querySelector('[data-testid="side-dictation-toggle"]')!;
		assert.equal(toggle.getAttribute("aria-pressed"), "true");
		assert.ok(toggle.classList.contains("rounded-full"), "circular MobileDictationButton");
		assert.ok(toggle.classList.contains("text-destructive"));
	});
	it("renders fullscreen mobile sheet header matching MobileSessionSheetBody without check/pin/drag controls", () => {
		const doc = render(state, undefined, undefined, true);
		const header = doc.querySelector('[data-testid="side-thread-header"]')!;
		assert.equal(header.tagName.toLowerCase(), "header");
		assert.ok(header.classList.contains("lh-mobile-fs-header"));
		assert.ok(doc.querySelector('[data-testid="side-thread-sheet-grabber"]'));
		assert.ok(doc.querySelector('[data-testid="side-thread-sheet-close"]'));
		assert.equal(header.querySelector("h2")?.textContent, "Side question");
		assert.equal(doc.querySelector('[aria-label="Done"]'), null, "no checkmark button");
		assert.equal(doc.querySelector('[aria-label="Dock side conversation"]'), null, "no pin button on mobile sheet");
		assert.equal(doc.querySelector('[aria-label="Float side conversation"]'), null, "no unpin button on mobile sheet");
		assert.ok(doc.querySelector(".lh-mobile-sheet-footer"), "mobile sheet footer respects safe-area inset");
	});
	it("keeps failed partial replies and offers an explicit retry", () => {
		const doc = render({ ...state, messages: [...state.messages, { id: "failed", role: "assistant", text: "Partial…", error: "Request failed", at: "" }] });
		assert.match(doc.body.textContent!, /Partial…/);
		assert.match(doc.querySelector('[role="alert"]')!.textContent!, /Request failed/);
		assert.ok(Array.from(doc.querySelectorAll("button")).some((button) => button.textContent === "Retry answer"));
	});
	it("keeps a historical native failure visible without blocking Retry", () => {
		for (const error of [ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, ANTIGRAVITY_SIDE_UNSYNCHRONIZED]) {
			const unavailable = { id: "native-answer", role: "assistant" as const, text: "Completed native answer", model: "antigravity:fixture", error, at: "" };
			for (const extra of [[], [{ id: "local-question", role: "user" as const, text: "Pending local question", at: "" }]]) {
				const doc = render({ ...state, messages: [...state.messages, unavailable, ...extra] });
				assert.match(doc.body.textContent!, /Completed native answer/);
				assert.match(doc.querySelector('[role="alert"]')!.textContent!, /could not be linked to a reusable Antigravity session/);
				assert.doesNotMatch(doc.body.textContent!, /Refresh the model catalog|cannot be continued/);
				assert.ok(Array.from(doc.querySelectorAll("button")).some(button => button.textContent === "Retry answer"));
			}
		}
	});
	it("uses short contextual placeholders without a create-new-thread limit", () => {
		assert.equal(sideThreadPlaceholder({ ...state, messages: [] }), "Ask a side question…");
		assert.equal(sideThreadPlaceholder(state), "Ask a follow-up…");
		assert.equal(sideThreadPlaceholder({ ...state, pendingPassage: { text: "Quote", sourceMessageId: "lesson" } }), "Ask about this passage…");
	});
});

describe("mobile viewport detection (portrait + landscape phones vs desktop/Electron)", () => {
	const win = (opts: { w: number; h: number; coarse?: boolean; electron?: boolean; touchPoints?: number }) => ({
		innerWidth: opts.w,
		innerHeight: opts.h,
		navigator: { userAgent: opts.electron ? "Mozilla/5.0 Electron/44" : "Mozilla/5.0 iPhone", maxTouchPoints: opts.touchPoints ?? (opts.coarse ? 5 : 0) },
		document: { documentElement: { classList: { contains: (c: string) => c === "lh-electron" && Boolean(opts.electron) } } },
		matchMedia: (q: string) => ({
			matches:
				q === "(min-width: 768px)" ? opts.w >= 768
				: q === "(max-width: 767px)" ? opts.w <= 767
				: q === "(pointer: coarse)" ? Boolean(opts.coarse)
				: q === "(hover: none)" ? Boolean(opts.coarse)
				: false,
		}),
	});
	it("detects portrait and landscape phones (including 932x430 iPhone Pro Max) as mobile sheet viewports", () => {
		assert.equal(isMobileSheetViewport(win({ w: 393, h: 852, coarse: true })), true);
		assert.equal(isMobileSheetViewport(win({ w: 932, h: 430, coarse: true })), true);
		assert.equal(isMobileTouchViewport(win({ w: 932, h: 430, coarse: true })), true);
		assert.equal(isMobileSheetViewport(win({ w: 1280, h: 800, coarse: false })), false);
		assert.equal(isMobileTouchViewport(win({ w: 1280, h: 800, coarse: false })), false);
		assert.equal(isMobileSheetViewport(win({ w: 1024, h: 768, coarse: true })), false, "iPad landscape stays desktop");
		assert.equal(isMobileSheetViewport(win({ w: 680, h: 700, coarse: false, electron: true })), false, "Electron desktop never switches to mobile sheet");
	});
});

describe("side entry points", () => {
	it("has one quiet selection Ask action, independent of whether a companion is already open", () => {
		const actions = createSideQuestionActions({ open() {} });
		assert.deepEqual(actions.map((action) => action.name), ["Ask"]);
		const doc = render();
		assert.deepEqual(actions[0]!.availability({ viewport: doc.body, messageId: "lesson", range: doc.createRange(), selector: { text: "Words", start: 0, end: 5, prefix: "", suffix: "" } }), { disabledLabel: null, busy: false });
	});
	it("the shared action preserves Ask's exact live range anchor and canonical passage", () => {
		const range = {} as Range;
		const capture = { viewport: render().body, messageId: "lesson", range: { cloneRange: () => range } as Range, selector: { text: "Words", start: 3, end: 8, prefix: "A: ", suffix: "." } };
		const opened: unknown[] = [];
		const ask = createSideQuestionActions({ open: args => opened.push(args) })[0]!;
		assert.equal(ask.invoke(capture), true);
		assert.deepEqual(opened, [{ anchor: { kind: "range", range }, passage: { text: "Words", sourceMessageId: "lesson", selector: { start: 3, end: 8, prefix: "A: ", suffix: "." } } }]);
	});
});
