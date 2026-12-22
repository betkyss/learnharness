/** Explicit ↓ is different from following streamed content. A virtual row
 * measurement may move scrollTop up without the reader scrolling away. Keep
 * the intent until the real bottom is reached or the reader takes over. */
export function scrollToLatest(scroll: HTMLElement, follow: () => void): () => void {
	const view = scroll.ownerDocument.defaultView!;
	const controller = new AbortController();
	const options = { signal: controller.signal, passive: true, capture: true };
	let frame = 0;
	const cancel = () => {
		controller.abort();
		view.cancelAnimationFrame(frame);
	};
	for (const event of ["pointerdown", "touchstart", "wheel", "keydown", "hashchange", "popstate"]) {
		view.addEventListener(event, cancel, options);
	}
	scroll.addEventListener("lh:reading-jump", cancel, options);

	const start = view.performance.now();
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
			cancel();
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
