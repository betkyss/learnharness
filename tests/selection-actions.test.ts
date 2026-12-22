import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { isSelectionRectVisible, observeSelectionActions, resolveSelectionActionPosition } from "../components/selection-actions.ts";

const bounds = { left: 100, top: 50, right: 700, bottom: 650 };
const viewport = { width: 1000, height: 800 };

describe("resolveSelectionActionPosition", () => {
	it("prefers the pointer", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: { x: 250, y: 110 }, viewport }), { x: 250, y: 110 });
	});
	it("falls back to the right end of the last line, 4px below", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: null, viewport }), { x: 300, y: 124 });
	});
	it("falls back to the top right of the bounds without a rect", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: null, viewport }), { x: 560, y: 62 });
	});
	it("clamps 8px inside the bounds and the window", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: { x: 5, y: 900 }, viewport }), { x: 108, y: 642 });
	});
	it("on phones centers the measured toolbar above the dock, independent of selection handles", () => {
		const phone = { bounds: { left: 0, top: 50, right: 390, bottom: 700 }, pointer: null,
			placement: "dock" as const, toolbarSize: { width: 112, height: 32 }, viewport: { width: 390, height: 844 } };
		for (const top of [52, 420, 660]) {
			assert.deepEqual(resolveSelectionActionPosition({ ...phone, selectionRect: { top, bottom: top + 20, left: 20, right: 100 } }), { x: 139, y: 660 });
		}
		assert.deepEqual(resolveSelectionActionPosition({ ...phone, selectionRect: null,
			viewport: { offsetLeft: 20, width: 300, height: 330, offsetTop: 70 } }), { x: 114, y: 360 });
	});
	it("on larger touch screens, places Cite/Ask below the last selected line with handle clearance and flips above only near the bottom edge", () => {
		const mobileBounds = { left: 0, top: 50, right: 393, bottom: 760 };
		const mobileViewport = { width: 393, height: 852 };
		const toolbarSize = { width: 140, height: 36 };
		// Normal selection in the middle of the screen → BELOW last line with >= 20px clearance.
		const below = resolveSelectionActionPosition({
			bounds: mobileBounds,
			selectionRect: { left: 80, top: 200, right: 280, bottom: 224 },
			firstLineRect: { left: 80, top: 176, right: 320, bottom: 200 },
			pointer: null,
			viewport: mobileViewport,
			placement: "touch",
			toolbarSize,
		});
		assert.ok(below.y >= 224 + 20, `expected below last line with handle clearance, got y=${below.y}`);
		assert.equal(below.x, 110, "horizontally centered under the last selected line (180 - 70)");

		// Selection near the bottom edge where toolbar doesn't fit below → FLIPS ABOVE first selected line.
		const above = resolveSelectionActionPosition({
			bounds: mobileBounds,
			selectionRect: { left: 80, top: 710, right: 280, bottom: 736 },
			firstLineRect: { left: 80, top: 684, right: 320, bottom: 708 },
			pointer: null,
			viewport: mobileViewport,
			placement: "touch",
			toolbarSize,
		});
		assert.ok(above.y + toolbarSize.height <= 684 - 12, `expected flipped above first line (top 684), got y=${above.y}`);
	});
});

describe("observeSelectionActions touch lifecycle", () => {
	function setupObserver(t: { mock: { timers: { enable: (opts: { apis: readonly ("setTimeout")[] }) => void; tick: (ms: number) => void } } }) {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const dom = parseHTML("<html><body><div id='vp'><p id='txt'>Hello tutor prose</p></div><div id='bar'><button id='ask'>Ask</button></div></body></html>");
		const win = dom.window as unknown as Window & Record<string, unknown>;
		const frames = new Map<number, FrameRequestCallback>();
		let frameNumber = 0;
		win.requestAnimationFrame = cb => { frames.set(++frameNumber, cb); return frameNumber; };
		win.cancelAnimationFrame = id => { frames.delete(id); };
		const flushFrames = () => {
			for (const [id, cb] of frames) { frames.delete(id); cb(0); }
		};
		const vp = dom.document.getElementById("vp") as HTMLElement;
		const bar = dom.document.getElementById("bar") as HTMLElement;
		const selections: Array<{ x: number; y: number } | null> = [];
		const dismissals: string[] = [];
		const observer = observeSelectionActions({
			element: vp,
			getActionElement: () => bar,
			restoreAfterScroll: true,
			onSelection: (pointer) => selections.push(pointer),
			onDismiss: (reason) => dismissals.push(reason),
		});
		return { dom, win, vp, bar, selections, dismissals, observer, flushFrames };
	}

	it("clears pointerDown on pointercancel (iOS long-press selection) so selectionchange shows the toolbar", (t) => {
		const { dom, win, vp, selections, observer, flushFrames } = setupObserver(t);
		try {
			const down = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			vp.querySelector("#txt")!.dispatchEvent(down);
			// iOS native selection cancels the pointer gesture instead of firing mouseup.
			win.dispatchEvent(new dom.window.Event("pointercancel", { bubbles: true }));
			observer.selectionChanged();
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(selections.length, 1, "toolbar must appear after pointercancel + selectionchange");
			assert.equal(selections[0], null, "touch selection positions from selection rect, not finger point");
		} finally {
			observer.dispose();
		}
	});

	it("clears pointerDown on pointerup/touchend without mouseup and recovers selectionchange that fired while finger was down", (t) => {
		const { dom, vp, selections, observer, flushFrames } = setupObserver(t);
		try {
			const down = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			vp.querySelector("#txt")!.dispatchEvent(down);
			// Selection created while finger is still down (iOS long press).
			observer.selectionChanged();
			assert.equal(selections.length, 0, "does not flash toolbar while finger is still down");
			// Finger lifts via pointerup / touchend (no mouseup).
			const up = Object.assign(new dom.window.Event("pointerup", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			dom.document.dispatchEvent(up);
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(selections.length, 1, "toolbar must appear after touch lifts");
		} finally {
			observer.dispose();
		}
	});

	it("debounces rapid touch selectionchange events while dragging handles", (t) => {
		const { dom, vp, selections, observer, flushFrames } = setupObserver(t);
		try {
			const down = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			vp.querySelector("#txt")!.dispatchEvent(down);
			dom.document.dispatchEvent(Object.assign(new dom.window.Event("pointercancel", { bubbles: true }), { pointerType: "touch" }));
			// Rapid handle drag events 80ms apart.
			observer.selectionChanged();
			t.mock.timers.tick(80);
			observer.selectionChanged();
			t.mock.timers.tick(80);
			observer.selectionChanged();
			assert.equal(selections.length, 0, "waits for handle drag to settle");
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(selections.length, 1, "shows once after handles settle");
		} finally {
			observer.dispose();
		}
	});

	it("does not dismiss the toolbar when a touch tap on an action button triggers selectionchange before click", (t) => {
		const { dom, bar, vp, selections, dismissals, observer, flushFrames } = setupObserver(t);
		try {
			const down = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			vp.querySelector("#txt")!.dispatchEvent(down);
			dom.document.dispatchEvent(Object.assign(new dom.window.Event("pointercancel", { bubbles: true }), { pointerType: "touch" }));
			observer.selectionChanged();
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(selections.length, 1);

			// User taps the Ask button inside toolbar: touchstart/pointerdown hits action bar.
			const tapDown = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			bar.querySelector("#ask")!.dispatchEvent(tapDown);
			// iOS fires selectionchange and/or pointercancel while lifting finger before touchend/click.
			bar.querySelector("#ask")!.dispatchEvent(Object.assign(new dom.window.Event("pointercancel", { bubbles: true }), { pointerType: "touch" }));
			observer.selectionChanged();
			assert.equal(dismissals.length, 0, "tapping an action button must not dismiss the toolbar before action executes");
		} finally {
			observer.dispose();
		}
	});

	it("preserves scheduled toolbar when selectionchange fires before a bubbling pointercancel on touch", (t) => {
		const { dom, vp, selections, dismissals, observer, flushFrames } = setupObserver(t);
		try {
			const txt = vp.querySelector("#txt")!;
			const down = Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { button: 0, pointerType: "touch" });
			txt.dispatchEvent(down);
			// iOS long-press fires selectionchange BEFORE pointercancel bubbles up to window.
			observer.selectionChanged();
			txt.dispatchEvent(Object.assign(new dom.window.Event("pointercancel", { bubbles: true }), { pointerType: "touch" }));
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(dismissals.length, 0, "bubbling pointercancel must not cancel its own scheduled settle timer");
			assert.equal(selections.length, 1, "toolbar must appear once touch selection settles");
		} finally {
			observer.dispose();
		}
	});
	for (const trailing of ["scroll", "contextmenu", "pointercancel", "press"]) {
		it(`refreshes a changed touch range after a trailing ${trailing}`, (t) => {
			const { dom, vp, selections, observer, flushFrames } = setupObserver(t);
			try {
				const dispatch = (type: string) => vp.querySelector("#txt")!.dispatchEvent(
					Object.assign(new dom.window.Event(type, { bubbles: true }), { button: 0, pointerType: "touch" }),
				);
				const settle = () => { t.mock.timers.tick(300); flushFrames(); };
				dispatch("pointerdown");
				observer.selectionChanged();
				dispatch("pointerup");
				settle();
				assert.deepEqual(selections, [null]);
				dispatch("pointerdown");
				observer.selectionChanged();
				dispatch("pointerup");
				if (trailing === "press") {
					dispatch("pointerdown");
					dispatch("pointerup");
				} else dispatch(trailing);
				settle();
				assert.deepEqual(selections, [null, null]);
			} finally { observer.dispose(); }
		});
	}

	it("stays dismissed if cancellation beats a pending scroll restore", (t) => {
		const { dom, vp, selections, observer, flushFrames } = setupObserver(t);
		try {
			observer.selectionChanged();
			t.mock.timers.tick(100);
			flushFrames();
			assert.equal(selections.length, 1);
			vp.dispatchEvent(new dom.window.Event("scroll"));
			t.mock.timers.tick(100);
			vp.dispatchEvent(new dom.window.Event("scroll"));
			t.mock.timers.tick(60);
			flushFrames();
			assert.equal(selections.length, 1, "restore waits for the last scroll event");
			observer.cancel();
			t.mock.timers.tick(300);
			flushFrames();
			assert.equal(selections.length, 1, "Escape/coverage cannot revive a toolbar from pre-dismissal scroll work");
		} finally {
			observer.dispose();
		}
	});

});

describe("isSelectionRectVisible", () => {
	it("needs a positive-area intersection with every clip", () => {
		const rect = { left: 10, top: 10, right: 50, bottom: 20 };
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }]), true);
		assert.equal(isSelectionRectVisible(rect, [{ left: 50, top: 0, right: 100, bottom: 100 }]), false);
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }, { left: 0, top: 20, right: 100, bottom: 30 }]), false);
	});
});
