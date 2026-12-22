const words = new Intl.Segmenter(undefined, { granularity: "word" });

// Only repair a browser's first whole-passage selection. Never intercept
// native selection gestures or reapply the correction as handles move.
export function guardTouchWordSelection(viewport: HTMLElement, eligible: () => boolean) {
	const doc = viewport.ownerDocument;
	const view = doc.defaultView!;
	let press: { x: number; y: number; passage: Element; started: number; expires: number } | undefined;
	const clear = () => { press = undefined; };
	const start = (event: TouchEvent) => {
		clear();
		if (event.touches.length !== 1 || !(event.target instanceof view.Element)) return;
		const passage = event.target.closest(".lh-source-passage[data-source-message-id]");
		if (!passage || !viewport.contains(passage) || !view.getSelection()?.isCollapsed) return;
		const { clientX: x, clientY: y } = event.touches[0]!;
		const started = view.performance.now();
		press = { x, y, passage, started, expires: started + 2000 };
	};
	const move = (event: TouchEvent) => {
		const touch = event.touches[0];
		if (press && (!touch || Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > 10)) clear();
	};
	const end = () => {
		// Native selection UI can cancel the touch before selectionchange.
		if (!press) return;
		const now = view.performance.now();
		if (now - press.started < 250) clear();
		else press.expires = Math.min(press.expires, now + 250);
	};
	const changed = () => {
		if (!press) return;
		const selection = view.getSelection();
		if (!selection || selection.isCollapsed) return;
		const { x, y, passage, started, expires } = press;
		clear();
		const now = view.performance.now();
		if (now - started < 250 || now > expires || selection.rangeCount !== 1 || !viewport.contains(passage) || !eligible()) return;
		const range = selection.getRangeAt(0);
		if (!passage.contains(range.commonAncestorContainer) || range.toString().trim() !== passage.textContent?.trim()) return;

		const caret = doc.caretPositionFromPoint?.(x, y);
		const fallback = caret ? null : doc.caretRangeFromPoint?.(x, y);
		const node = caret?.offsetNode ?? fallback?.startContainer;
		const offset = caret?.offset ?? fallback?.startOffset;
		if (!node || node.nodeType !== 3 || offset === undefined || !passage.contains(node)) return;
		const parent = node.parentElement;
		if (!parent?.closest("p") || parent.closest("a, button, [role=button], [contenteditable], table, pre, code, .katex, [data-selection-markdown]")) return;
		const segments = words.segment(node.textContent ?? "");
		const hit = segments.containing(offset);
		const word = hit?.isWordLike ? hit : segments.containing(offset - 1);
		if (!word?.isWordLike || word.segment === range.toString().trim()) return;
		const probe = doc.createRange();
		probe.setStart(node, word.index);
		probe.setEnd(node, word.index + word.segment.length);
		// Caret APIs snap whitespace and margins to the nearest text node.
		if (!Array.from(probe.getClientRects()).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return;
		selection.setBaseAndExtent(node, probe.startOffset, node, probe.endOffset);
	};
	const options = { capture: true, passive: true };
	doc.addEventListener("touchstart", start, options);
	doc.addEventListener("touchmove", move, options);
	doc.addEventListener("touchend", end, options);
	doc.addEventListener("touchcancel", end, options);
	doc.addEventListener("keydown", clear, true);
	doc.addEventListener("selectionchange", changed);
	return () => {
		doc.removeEventListener("touchstart", start, true);
		doc.removeEventListener("touchmove", move, true);
		doc.removeEventListener("touchend", end, true);
		doc.removeEventListener("touchcancel", end, true);
		doc.removeEventListener("keydown", clear, true);
		doc.removeEventListener("selectionchange", changed);
	};
}
