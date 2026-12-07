/**
 * Pure scroll-lockstep math for chat dock and side-thread height changes.
 *
 * When a bottom overlay dock grows or shrinks (composer multiline typing,
 * mobile pill expand/collapse, question options opening/hiding), keeping the
 * transcript's bottom spacer and scrollTop synchronized 1:1 in the same layout
 * or animation frame prevents:
 *  - the rising dock covering the newest message while a spring lags behind,
 *  - spring overshoot/bounce on every keystroke or morph, and
 *  - shrink-clamp false "scroll up" detection that flashes the scroll-down button.
 */

export const PINNED_BOTTOM_TOLERANCE_PX = 24;

export function isPinnedToBottom(input: {
	isAtBottom?: boolean;
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
	tolerance?: number;
}): boolean {
	// Always trust live scroll geometry over any potentially-stale React flag so
	// scrolling up and immediately typing never yanks the learner back down.
	const gap = input.scrollHeight - input.clientHeight - input.scrollTop;
	return gap <= (input.tolerance ?? PINNED_BOTTOM_TOLERANCE_PX);
}

/** Exact scrollTop matching use-stick-to-bottom's targetScrollTop (scrollHeight - 1 - clientHeight)
 *  so lockstep updates leave scrollDifference === 0 and never trigger a trailing spring bounce. */
export function pinnedBottomScrollTop(scrollHeight: number, clientHeight: number): number {
	return Math.max(0, scrollHeight - 1 - clientHeight);
}

/** Synchronously apply a dock spacer height and, when pinned to the bottom,
 *  keep scrollTop glued 1:1 to the new bottom before paint. */
export function applyDockSpacerLockstep(params: {
	scroller: HTMLElement | null | undefined;
	spacer: HTMLElement | null | undefined;
	height: number;
	pinned: boolean;
}): { changed: boolean; shrunk: boolean } {
	const { scroller, spacer, height, pinned } = params;
	if (!spacer) return { changed: false, shrunk: false };
	const prev = Number.parseFloat(spacer.style.height) || spacer.getBoundingClientRect().height || 0;
	const next = Math.max(0, Math.round(height));
	if (Math.abs(next - prev) < 0.5) return { changed: false, shrunk: false };
	const shrunk = next < prev;
	spacer.style.height = `${next}px`;
	if (pinned && scroller) {
		const target = pinnedBottomScrollTop(scroller.scrollHeight, scroller.clientHeight);
		if (shrunk || target > scroller.scrollTop) {
			scroller.scrollTop = target;
		}
	}
	return { changed: true, shrunk };
}

/** Side-thread height-only resize compensation (both desktop & mobile):
 *  when the composer at the bottom of a side thread grows or shrinks, keep the
 *  newest reply pinned at the bottom instead of letting the composer cover it. */
export function shouldKeepSideThreadPinned(input: {
	followAnswer: boolean;
	prevClientHeight: number;
	scrollHeight: number;
	scrollTop: number;
	tolerance?: number;
}): boolean {
	if (input.followAnswer) return true;
	const prevGap = input.scrollHeight - input.prevClientHeight - input.scrollTop;
	return prevGap <= (input.tolerance ?? 16);
}
