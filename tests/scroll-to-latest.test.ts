import assert from "node:assert/strict";
import { it } from "node:test";
import { bindLatestTap, scrollToLatest } from "../components/scroll-to-latest.ts";

function fixture(reduced = false, lastWheel = -Infinity) {
	let frame: FrameRequestCallback | undefined;
	let followed = 0;
	let time = 0;
	const view = Object.assign(new EventTarget(), {
		performance: { now: () => time },
		setTimeout, clearTimeout,
		matchMedia: () => ({ matches: reduced }),
		requestAnimationFrame: (fn: FrameRequestCallback) => { frame = fn; return 1; },
		cancelAnimationFrame: () => { frame = undefined; },
	});
	const scroll = Object.assign(new EventTarget(), {
		ownerDocument: { defaultView: view }, isConnected: true,
		scrollTop: 500, scrollHeight: 9500, clientHeight: 500,
	});
	const cancel = scrollToLatest(scroll as unknown as HTMLElement, () => { followed++; }, lastWheel);
	return { scroll, view, cancel, followed: () => followed, pending: () => !!frame, tick: (now: number) => {
		time = now;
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

it("touch, keyboard, navigation and unmount release the scroll without restoring follow", () => {
	for (const name of ["touchstart", "pointerdown", "keydown", "hashchange", "popstate", "lh:reading-jump", "unmount"]) {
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

function wheel(f: ReturnType<typeof fixture>, timeStamp: number) {
	const event = Object.assign(new Event("wheel", { cancelable: true }), { deltaY: -30 });
	Object.defineProperty(event, "timeStamp", { value: timeStamp });
	f.scroll.dispatchEvent(event);
	return event.defaultPrevented;
}

it("the prior wheel burst cannot interrupt ↓ or pull away just after reaching the end", () => {
	const f = fixture(false, -15);
	for (let time = 20; time <= 360; time += 20) {
		assert.equal(wheel(f, time), true);
		f.tick(time);
	}
	f.tick(380);
	assert.equal(f.scroll.scrollTop, 9000);
	assert.equal(f.followed(), 1);
	assert.equal(wheel(f, 401), true);
	assert.equal(wheel(f, 520), false);
});

it("a fresh wheel gesture, a pause, or a new finger immediately returns control", () => {
	for (const previous of [-Infinity, -180, -10]) {
		const f = fixture(false, previous);
		f.tick(20);
		if (previous === -10) assert.equal(wheel(f, 30), true);
		assert.equal(wheel(f, previous === -10 ? 151 : 31), false);
		assert.equal(f.pending(), false);
	}
	const f = fixture(false, -10);
	f.view.dispatchEvent(new Event("touchstart"));
	assert.equal(wheel(f, 5), false);
	assert.equal(f.pending(), false);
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

function tapFixture() {
	const button = new EventTarget();
	const stops: ScrollToOptions[] = [];
	const scroll = { scrollTop: 742, scrollTo: (options: ScrollToOptions) => stops.push(options) };
	let activations = 0;
	const detach = bindLatestTap(button as HTMLButtonElement, () => scroll as unknown as HTMLElement, () => activations++);
	const touch = (type: string, y = 100, count = 1) => {
		const points = Array.from({ length: count }, (_, identifier) => ({ identifier, clientX: 50, clientY: y }));
		const event = Object.assign(new Event(type, { cancelable: true }), {
			touches: type === "touchend" ? [] : points, changedTouches: points,
		});
		button.dispatchEvent(event);
		return event.defaultPrevented;
	};
	return { touch, stops, detach, activations: () => activations };
}

it("a tap takes over inertia at the current offset without waiting for a click", () => {
	const f = tapFixture();
	assert.equal(f.touch("touchstart"), true, "suppress the synthetic click");
	assert.deepEqual(f.stops, [{ top: 742, behavior: "instant" }]);
	assert.equal(f.activations(), 0);
	f.touch("touchmove", 104);
	assert.equal(f.touch("touchend", 106), true);
	f.touch("touchend");
	assert.equal(f.activations(), 1);
	f.detach();
	f.touch("touchstart");
	f.touch("touchend");
	assert.equal(f.activations(), 1);
});

it("a swipe crossing back over the disc, a cancelled tap and multitouch never activate it", () => {
	const f = tapFixture();
	f.touch("touchstart");
	f.touch("touchmove", 130);
	f.touch("touchend");
	f.touch("touchstart");
	f.touch("touchcancel");
	f.touch("touchend");
	f.touch("touchstart", 100, 2);
	f.touch("touchend");
	f.touch("touchstart");
	f.touch("touchend", 135);
	assert.equal(f.activations(), 0);
});
