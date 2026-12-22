import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	attachOrientationScrollGuard,
	captureScrollReadingAnchor,
	computeRestoredScrollTop,
} from "../components/scroll-anchor.ts";
import { isSidebarOverlayViewport } from "../components/sidebar.tsx";

describe("orientation scroll stability (pure anchor math)", () => {
	it("preserves exact viewport offset when the anchor block's top is visible inside the scroller", () => {
		// Portrait: scrollTop=1200, scrollerTop=60, anchorTop=96 (offset +36 inside scroller).
		// Landscape: wrapping shrinks earlier rows so anchor jumps up to top=-240 (offset -300).
		const next = computeRestoredScrollTop({
			currentScrollTop: 1200,
			scrollerTopAfter: 60,
			anchorTopAfter: -240,
			anchorHeightAfter: 140,
			offsetBefore: 36,
			ratioBefore: null,
		});
		// Must move scrollTop back by 336px so anchor sits right at offset +36 again.
		assert.equal(next, 864);
	});

	it("preserves proportional intra-block reading progress when scrolled midway through a tall block", () => {
		// Portrait: reading halfway down a 1000px block (offsetBefore = -500, ratioBefore = 0.5).
		// Landscape: block rewraps to 500px tall; its top is currently at scrollerTop - 450 (offset -450).
		// Target offset after rotation is -(0.5 * 500) = -250 → shift scrollTop up by 200px.
		const next = computeRestoredScrollTop({
			currentScrollTop: 1800,
			scrollerTopAfter: 60,
			anchorTopAfter: -390,
			anchorHeightAfter: 500,
			offsetBefore: -500,
			ratioBefore: 0.5,
		});
		assert.equal(next, 1600);
	});

	it("clamps restored scrollTop at 0", () => {
		const next = computeRestoredScrollTop({
			currentScrollTop: 20,
			scrollerTopAfter: 60,
			anchorTopAfter: 20,
			anchorHeightAfter: 100,
			offsetBefore: 40,
			ratioBefore: null,
		});
		assert.equal(next, 0);
	});
});

describe("orientation scroll guard lifecycle", () => {
	function makeScrollDom() {
		const dom = parseHTML(`<html><body>
			<div id="scroller">
				<div data-transcript-row-id="m1"><p id="p1">Intro</p></div>
				<div data-transcript-row-id="m2"><p id="p2">Target paragraph</p></div>
				<div data-transcript-row-id="m3"><p id="p3">Tail</p></div>
			</div>
		</body></html>`);
		const scroller = dom.document.getElementById("scroller") as HTMLElement;
		const m1 = dom.document.querySelector<HTMLElement>('[data-transcript-row-id="m1"]')!;
		const m2 = dom.document.querySelector<HTMLElement>('[data-transcript-row-id="m2"]')!;
		const p2 = dom.document.getElementById("p2") as HTMLElement;
		const m3 = dom.document.querySelector<HTMLElement>('[data-transcript-row-id="m3"]')!;

		const layout = {
			width: 393,
			clientHeight: 700,
			scrollTop: 500,
			m1Height: 460,
			m2Height: 400,
			m3Height: 600,
		};

		const scrollHeight = () => layout.m1Height + layout.m2Height + layout.m3Height;
		Object.defineProperties(scroller, {
			clientWidth: { get: () => layout.width, configurable: true },
			clientHeight: { get: () => layout.clientHeight, configurable: true },
			scrollHeight: { get: () => scrollHeight(), configurable: true },
			scrollTop: {
				get: () => layout.scrollTop,
				set: (v: number) => { layout.scrollTop = Math.max(0, Math.min(v, Math.max(0, scrollHeight() - layout.clientHeight))); },
				configurable: true,
			},
		});
		const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: layout.width, width: layout.width, height });
		scroller.getBoundingClientRect = () => rect(0, layout.clientHeight) as DOMRect;
		m1.getBoundingClientRect = () => rect(-layout.scrollTop, layout.m1Height) as DOMRect;
		m2.getBoundingClientRect = () => rect(layout.m1Height - layout.scrollTop, layout.m2Height) as DOMRect;
		p2.getBoundingClientRect = () => rect(layout.m1Height - layout.scrollTop + 20, Math.round(layout.m2Height * 0.5)) as DOMRect;
		m3.getBoundingClientRect = () => rect(layout.m1Height + layout.m2Height - layout.scrollTop, layout.m3Height) as DOMRect;
		return { dom, scroller, layout, m2 };
	}

	it("restores anchored mid-conversation block after portrait→landscape width change even if phantom scroll fires first", async () => {
		const { dom, scroller, layout } = makeScrollDom();
		let stopCalls = 0;
		let bottomCalls = 0;
		let restoringStates: boolean[] = [];

		// Simulate reading with m1 scrolled above the top (m1.bottom = 0) and m2 starting at top=0, p2 at +20px.
		layout.scrollTop = 460;
		const anchorBefore = captureScrollReadingAnchor(scroller, { itemSelector: "[data-transcript-row-id]", itemIdAttr: "data-transcript-row-id", atBottom: false });
		assert.equal(anchorBefore.atBottom, false);
		assert.equal(anchorBefore.itemId, "m2");

		const rafQueue: FrameRequestCallback[] = [];
		const win = dom.window as unknown as Window;
		(win as unknown as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		(win as unknown as Record<string, unknown>).cancelAnimationFrame = () => {};

		const guard = attachOrientationScrollGuard(scroller, {
			itemSelector: "[data-transcript-row-id]",
			itemIdAttr: "data-transcript-row-id",
			isAtBottom: () => false,
			stopScroll: () => { stopCalls++; },
			scrollToBottomInstant: () => { bottomCalls++; scroller.scrollTop = scroller.scrollHeight; },
			onRestoringChange: (active) => restoringStates.push(active),
		});

		try {
			// User scrolls to scrollTop=460 (m2 top = 0px, p2 top = +20px).
			scroller.dispatchEvent(new dom.window.Event("scroll"));

			// Rotate portrait (393px) → landscape (852px): earlier block shrinks from 460→220, m2 shrinks 400→200.
			layout.width = 852;
			layout.clientHeight = 393;
			layout.m1Height = 220;
			layout.m2Height = 200;
			layout.m3Height = 320;
			// Browser emits phantom scroll BEFORE ResizeObserver/resize (width already changed!).
			scroller.dispatchEvent(new dom.window.Event("scroll"));
			win.dispatchEvent(new dom.window.Event("resize"));

			// Flush rAFs.
			while (rafQueue.length > 0) {
				const cb = rafQueue.shift()!;
				cb(0);
			}

			assert.equal(bottomCalls, 0, "mid-conversation rotation must never jump to bottom");
			assert.ok(stopCalls >= 1, "must cancel stick-to-bottom spring when restoring mid-conversation");
			// Target p2 was at +20px before rotation; after rotation m1=220 and p2 is at m1+20=240 → scrollTop should be 220!
			assert.ok(Math.abs(layout.scrollTop - 220) <= 2, `expected scrollTop near 220 to keep p2 at +20px, got ${layout.scrollTop}`);
			assert.equal(scroller.dataset.orientationRestoring, "true", "marks scroller restoring to mute DockOverlay");
			assert.ok(restoringStates.includes(true));
		} finally {
			guard.dispose();
		}
	});

	it("snaps immediately to bottom when the reader was pinned at bottom before rotation", () => {
		const { dom, scroller, layout } = makeScrollDom();
		layout.scrollTop = scroller.scrollHeight - layout.clientHeight;
		let bottomCalls = 0;
		const rafQueue: FrameRequestCallback[] = [];
		const win = dom.window as unknown as Window;
		(win as unknown as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		(win as unknown as Record<string, unknown>).cancelAnimationFrame = () => {};

		const guard = attachOrientationScrollGuard(scroller, {
			itemSelector: "[data-transcript-row-id]",
			itemIdAttr: "data-transcript-row-id",
			isAtBottom: () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 24,
			scrollToBottomInstant: () => { bottomCalls++; scroller.scrollTop = scroller.scrollHeight; },
		});

		try {
			scroller.dispatchEvent(new dom.window.Event("scroll"));
			// Rotate landscape → portrait: content grows dramatically.
			layout.width = 852;
			layout.clientHeight = 393;
			layout.m1Height = 700;
			layout.m2Height = 700;
			layout.m3Height = 900;
			win.dispatchEvent(new dom.window.Event("resize"));
			while (rafQueue.length > 0) rafQueue.shift()!(0);
			assert.ok(bottomCalls >= 1, "at-bottom reader must snap immediately to bottom");
			assert.equal(layout.scrollTop, scroller.scrollHeight - layout.clientHeight);
			assert.equal(scroller.dataset.orientationRestoring, "true");
			// A Plan or Find jump is initiated outside the scrolling element.
			scroller.dispatchEvent(new dom.window.Event("lh:reading-jump"));
			assert.equal(scroller.dataset.orientationRestoring, undefined);
			// A second jump can arrive outside a resize, before the next scroll event.
			// The next panel width change must restore the passage, not the old tail.
			const beforePanel = bottomCalls;
			layout.scrollTop = 700;
			scroller.dispatchEvent(new dom.window.Event("lh:reading-jump"));
			layout.width = 552;
			win.dispatchEvent(new dom.window.Event("resize"));
			while (rafQueue.length > 0) rafQueue.shift()!(0);
			assert.equal(bottomCalls, beforePanel);
			assert.equal(layout.scrollTop, 700);
		} finally {
			guard.dispose();
		}
	});
});

describe("sidebar mobile landscape overlay guard", () => {
	it("keeps touch phones in overlay-drawer mode even when landscape width >= SIDEBAR_AUTOCLOSE (928px)", () => {
		const mk = (w: number, h: number, coarse: boolean, electron = false) => ({
			innerWidth: w,
			innerHeight: h,
			navigator: { userAgent: electron ? "Electron/44" : "iPhone", maxTouchPoints: coarse ? 5 : 0 },
			document: { documentElement: { classList: { contains: (c: string) => c === "lh-electron" && electron } } },
			matchMedia: (q: string) => ({
				matches: q === "(pointer: coarse)" ? coarse : q === "(hover: none)" ? coarse : false,
			}),
		});
		// iPhone 16 Pro Max in landscape: 932×430 (>= 928px) → MUST stay overlay!
		assert.equal(isSidebarOverlayViewport(mk(932, 430, true), false), true);
		// Narrow browser window (< 928px) → overlay.
		assert.equal(isSidebarOverlayViewport(mk(844, 390, false), false), true);
		// Desktop wide browser (1280×800, mouse) → inline sidebar allowed.
		assert.equal(isSidebarOverlayViewport(mk(1280, 800, false), false), false);
		// Electron wide window → inline sidebar allowed.
		assert.equal(isSidebarOverlayViewport(mk(1024, 700, false, true), true), false);
	});
});
