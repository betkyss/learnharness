import assert from "node:assert/strict";
import { it } from "node:test";
import { scrollToLatest } from "../components/scroll-to-latest.ts";

function fixture(reduced = false) {
	let frame: FrameRequestCallback | undefined;
	let followed = 0;
	const view = Object.assign(new EventTarget(), {
		performance: { now: () => 0 },
		matchMedia: () => ({ matches: reduced }),
		requestAnimationFrame: (fn: FrameRequestCallback) => { frame = fn; return 1; },
		cancelAnimationFrame: () => { frame = undefined; },
	});
	const scroll = Object.assign(new EventTarget(), {
		ownerDocument: { defaultView: view }, isConnected: true,
		scrollTop: 500, scrollHeight: 9500, clientHeight: 500,
	});
	const cancel = scrollToLatest(scroll as unknown as HTMLElement, () => { followed++; });
	return { scroll, view, cancel, followed: () => followed, pending: () => !!frame, tick: (now: number) => {
		const fn = frame;
		frame = undefined;
		fn?.(now);
	} };
}

it("one press eases to the changing end despite anchor corrections and dropped frames", () => {
	const f = fixture();
	f.scroll.scrollTop -= 180;
	f.tick(16);
	const first = f.scroll.scrollTop;
	assert.ok(first > 500 && first < 9000);
	f.scroll.scrollHeight += 1700;
	f.tick(200);
	assert.ok(f.scroll.scrollTop > first && f.scroll.scrollTop < 10700);
	f.tick(400);
	assert.equal(f.scroll.scrollTop, 10700);
	f.scroll.clientHeight -= 100;
	f.tick(416);
	assert.equal(f.scroll.scrollTop, 10800);
	assert.equal(f.followed(), 1);
	assert.equal(f.pending(), false);
});

it("touch, wheel, keyboard, navigation and unmount release the scroll without restoring follow", () => {
	for (const name of ["touchstart", "pointerdown", "wheel", "keydown", "hashchange", "popstate", "lh:reading-jump", "unmount"]) {
		const f = fixture();
		f.tick(32);
		const top = f.scroll.scrollTop;
		if (name === "unmount") f.cancel();
		else (name === "lh:reading-jump" ? f.scroll : f.view).dispatchEvent(new Event(name));
		f.tick(500);
		assert.equal(f.scroll.scrollTop, top, name);
		assert.equal(f.followed(), 0);
		assert.equal(f.pending(), false);
	}
});

it("reduced motion goes straight to the end and hands off even when content keeps growing", () => {
	const f = fixture(true);
	f.tick(0);
	assert.equal(f.scroll.scrollTop, 9000);
	f.scroll.scrollHeight += 100;
	f.tick(16);
	assert.equal(f.scroll.scrollTop, 9100);
	assert.equal(f.followed(), 1);
	assert.equal(f.pending(), false);
});
