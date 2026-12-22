// WheelEvent has no portable momentum phase. A quiet gap ends the sequence.
const WHEEL_GAP_MS = 100;
// Queued input can arrive well after its event timestamp on a busy frame.
// This only bounds listener lifetime; timestamps still decide every gesture.
const WHEEL_CLEANUP_MS = 500;

/** Explicit ↓ is different from following streamed content. A virtual row
 * measurement may move scrollTop up without the reader scrolling away. Keep
 * the intent until the real bottom is reached or the reader takes over. */
export function scrollToLatest(scroll: HTMLElement, follow: () => void, lastWheel = -Infinity): () => void {
	const view = scroll.ownerDocument.defaultView!;
	const controller = new AbortController();
	const options = { signal: controller.signal, passive: true, capture: true };
	let frame = 0;
	let release: number | undefined;
	const cancel = () => {
		if (release !== undefined) view.clearTimeout(release);
		controller.abort();
		view.cancelAnimationFrame(frame);
	};
	for (const event of ["pointerdown", "touchstart", "keydown", "hashchange", "popstate"]) {
		view.addEventListener(event, cancel, options);
	}
	scroll.addEventListener("lh:reading-jump", cancel, options);

	const start = view.performance.now();
	// Only a burst already in progress when ↓ was pressed gets priority
	// handling. Suppress its native movement and the sticky-follow escape,
	// including any tail still arriving after the last animation frame.
	const continuing = start - lastWheel < WHEEL_GAP_MS;
	const wheel = (event: WheelEvent) => {
		if (event.ctrlKey || !event.deltaY) return;
		if (!continuing || event.timeStamp - lastWheel >= WHEEL_GAP_MS) return cancel();
		lastWheel = event.timeStamp;
		event.preventDefault();
		event.stopPropagation();
		if (release !== undefined) {
			view.clearTimeout(release);
			release = view.setTimeout(cancel, WHEEL_CLEANUP_MS);
		}
	};
	scroll.addEventListener("wheel", wheel, { ...options, passive: !continuing });
	const duration = view.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 350;
	let previous = 0;
	const step = (now: number) => {
		if (!scroll.isConnected) return cancel();
		const end = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
		const remaining = end - scroll.scrollTop;
		// One final measurement after layout; continuous growth belongs to
		// sticky follow, not an unbounded animation loop.
		if (previous === 1) {
			if (remaining > 0) scroll.scrollTop = end;
			if (continuing) {
				release = view.setTimeout(cancel, WHEEL_CLEANUP_MS);
			} else cancel();
			follow();
			return;
		}
		const progress = duration ? Math.min(1, Math.max(0, (now - start) / duration)) : 1;
		// Ease out over the remaining distance, not a stale absolute target.
		// New measurements change neither the deadline nor the direction.
		const fraction = progress === 1 ? 1 : 1 - ((1 - progress) / (1 - previous)) ** 3;
		if (remaining > 0) scroll.scrollTop += remaining * fraction;
		previous = progress;
		frame = view.requestAnimationFrame(step);
	};
	frame = view.requestAnimationFrame(step);
	return cancel;
}

/** A tap during momentum can stop the fling without producing a click.
 * Claim only touches on the disc; leave the transcript's native pan alone. */
export function bindLatestTap(button: HTMLButtonElement, getScroll: () => HTMLElement | null, activate: () => void) {
	let start: Touch | undefined;
	const cancel = () => { start = undefined; };
	const begin = (event: TouchEvent) => {
		const scroll = getScroll();
		if (button.disabled || !scroll || event.touches.length !== 1) return cancel();
		// React delegates touchstart passively. Cancel the compatibility click
		// here so touchend and click cannot start two separate animations.
		if (event.cancelable) event.preventDefault();
		start = event.touches[0];
		scroll.scrollTo({ top: scroll.scrollTop, behavior: "instant" });
	};
	const withinTap = (touch?: Touch) => start && touch && touch.identifier === start.identifier &&
		Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) <= 10;
	const move = (event: TouchEvent) => {
		if (event.touches.length !== 1 || !withinTap(event.touches[0])) cancel();
	};
	const end = (event: TouchEvent) => {
		const tapped = !event.touches.length && withinTap(event.changedTouches[0]);
		cancel();
		if (!tapped || button.disabled) return;
		if (event.cancelable) event.preventDefault();
		activate();
	};
	button.addEventListener("touchstart", begin, { passive: false });
	button.addEventListener("touchmove", move, { passive: true });
	button.addEventListener("touchcancel", cancel);
	button.addEventListener("touchend", end, { passive: false });
	return () => {
		button.removeEventListener("touchstart", begin);
		button.removeEventListener("touchmove", move);
		button.removeEventListener("touchcancel", cancel);
		button.removeEventListener("touchend", end);
	};
}
