import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyDockSpacerLockstep,
	isPinnedToBottom,
	pinnedBottomScrollTop,
	shouldKeepSideThreadPinned,
} from "../components/chat-scroll-lockstep.ts";

function makeScroller(initial: { scrollTop: number; contentHeight: number; spacerHeight: number; clientHeight: number }) {
	let spacerHeight = initial.spacerHeight;
	let scrollTop = initial.scrollTop;
	const spacer = {
		style: {
			get height() {
				return `${spacerHeight}px`;
			},
			set height(value: string) {
				const parsed = Number.parseFloat(value);
				if (Number.isFinite(parsed)) {
					spacerHeight = parsed;
					const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
					if (scrollTop > maxScroll) scrollTop = maxScroll;
				}
			},
		},
		getBoundingClientRect() {
			return { height: spacerHeight };
		},
	} as unknown as HTMLElement;

	const scroller = {
		clientHeight: initial.clientHeight,
		get scrollHeight() {
			return initial.contentHeight + spacerHeight;
		},
		get scrollTop() {
			return scrollTop;
		},
		set scrollTop(value: number) {
			const maxScroll = Math.max(0, initial.contentHeight + spacerHeight - initial.clientHeight);
			scrollTop = Math.max(0, Math.min(value, maxScroll));
		},
	} as unknown as HTMLElement;

	return {
		scroller,
		spacer,
		get spacerHeight() { return spacerHeight; },
		get gap() { return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop; },
	};
}

describe("chat scroll lockstep", () => {
	it("trusts live scroll geometry over stale isAtBottom when scrolled up", () => {
		assert.equal(
			isPinnedToBottom({ isAtBottom: true, scrollTop: 1100, scrollHeight: 2000, clientHeight: 600 }),
			false,
		);
		assert.equal(
			isPinnedToBottom({ isAtBottom: false, scrollTop: 1390, scrollHeight: 2000, clientHeight: 600 }),
			true,
		);
	});

	it("keeps scrollTop glued 1:1 when composer/dock grows while pinned to bottom", () => {
		const env = makeScroller({ scrollTop: 1399, contentHeight: 1880, spacerHeight: 120, clientHeight: 600 });
		assert.equal(env.gap, 1);

		const res = applyDockSpacerLockstep({
			scroller: env.scroller,
			spacer: env.spacer,
			height: 238,
			pinned: true,
		});
		assert.deepEqual(res, { changed: true, shrunk: false });
		assert.equal(env.spacerHeight, 238);
		assert.equal(env.scroller.scrollTop, pinnedBottomScrollTop(env.scroller.scrollHeight, env.scroller.clientHeight));
		assert.equal(env.gap, 1);
	});

	it("does not yank scrollTop when dock grows while learner is scrolled up", () => {
		const env = makeScroller({ scrollTop: 900, contentHeight: 1880, spacerHeight: 120, clientHeight: 600 });

		const res = applyDockSpacerLockstep({
			scroller: env.scroller,
			spacer: env.spacer,
			height: 238,
			pinned: false,
		});
		assert.deepEqual(res, { changed: true, shrunk: false });
		assert.equal(env.spacerHeight, 238);
		assert.equal(env.scroller.scrollTop, 900);
	});

	it("reports shrunk=true and stays pinned at bottom when dock collapses", () => {
		const env = makeScroller({ scrollTop: 1874, contentHeight: 2000, spacerHeight: 559, clientHeight: 685 });

		const res = applyDockSpacerLockstep({
			scroller: env.scroller,
			spacer: env.spacer,
			height: 128,
			pinned: true,
		});
		assert.deepEqual(res, { changed: true, shrunk: true });
		assert.equal(env.spacerHeight, 128);
		assert.equal(env.gap, 1);
	});

	it("keeps side thread pinned on composer height changes when at bottom, but not when reading up", () => {
		assert.equal(
			shouldKeepSideThreadPinned({ followAnswer: false, prevClientHeight: 400, scrollHeight: 1200, scrollTop: 796 }),
			true,
		);
		assert.equal(
			shouldKeepSideThreadPinned({ followAnswer: false, prevClientHeight: 400, scrollHeight: 1200, scrollTop: 500 }),
			false,
		);
		assert.equal(
			shouldKeepSideThreadPinned({ followAnswer: true, prevClientHeight: 400, scrollHeight: 1200, scrollTop: 500 }),
			true,
		);
	});
});
