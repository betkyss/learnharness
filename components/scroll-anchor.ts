"use client";

/**
 * Orientation / width-change scroll stability for conversation scrollers.
 *
 * Rotating a mobile device portrait ↔ landscape roughly halves or doubles
 * wrapped line heights while `content-visibility: auto` rows above the fold
 * shift lazily across frames. Continuously tracking a visible reading anchor
 * (and freezing it the instant width changes or `orientationchange` fires)
 * keeps at-bottom readers pinned with `instant` snaps and restores scrolled-up
 * readers to the exact paragraph / proportional block offset after reflow.
 */

export interface ScrollReadingAnchor {
	atBottom: boolean;
	itemId: string | null;
	offsetBefore: number;
	ratioBefore: number | null;
	subEl: HTMLElement | null;
	subOffsetBefore: number;
	subRatioBefore: number | null;
}

const SUB_BLOCK_SELECTOR = "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, tr, [data-testid]";
const WIDTH_CHANGE_THRESHOLD_PX = 12;

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function escapeAttrValue(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Pure scrollTop restoration math (exported for unit tests). */
export function computeRestoredScrollTop({
	currentScrollTop,
	scrollerTopAfter,
	anchorTopAfter,
	anchorHeightAfter,
	offsetBefore,
	ratioBefore,
}: {
	currentScrollTop: number;
	scrollerTopAfter: number;
	anchorTopAfter: number;
	anchorHeightAfter: number;
	offsetBefore: number;
	ratioBefore: number | null;
}): number {
	const targetOffset =
		ratioBefore !== null && anchorHeightAfter > 0
			? -(clamp01(ratioBefore) * anchorHeightAfter)
			: offsetBefore;
	const actualOffset = anchorTopAfter - scrollerTopAfter;
	return Math.max(0, Math.round(currentScrollTop + (actualOffset - targetOffset)));
}

/** Capture the reader's current reading position inside `scroller`. */
export function captureScrollReadingAnchor(
	scroller: HTMLElement,
	opts: { itemSelector: string; itemIdAttr: string; atBottom: boolean },
): ScrollReadingAnchor {
	if (opts.atBottom) {
		return {
			atBottom: true,
			itemId: null,
			offsetBefore: 0,
			ratioBefore: null,
			subEl: null,
			subOffsetBefore: 0,
			subRatioBefore: null,
		};
	}

	const scrollerRect = scroller.getBoundingClientRect();
	const items = scroller.querySelectorAll<HTMLElement>(opts.itemSelector);
	let chosenItem: HTMLElement | null = null;
	let chosenRect: DOMRect | null = null;
	for (const item of items) {
		const rect = item.getBoundingClientRect();
		if (rect.height <= 0) continue;
		if (rect.bottom > scrollerRect.top + 4) {
			chosenItem = item;
			chosenRect = rect;
			break;
		}
	}
	if (!chosenItem && items.length > 0) {
		chosenItem = items[0]!;
		chosenRect = chosenItem.getBoundingClientRect();
	}
	if (!chosenItem || !chosenRect) {
		return {
			atBottom: false,
			itemId: null,
			offsetBefore: 0,
			ratioBefore: null,
			subEl: null,
			subOffsetBefore: 0,
			subRatioBefore: null,
		};
	}

	const itemId = chosenItem.getAttribute(opts.itemIdAttr);
	const offsetBefore = chosenRect.top - scrollerRect.top;
	const ratioBefore = offsetBefore < 0 && chosenRect.height > 0 ? clamp01(-offsetBefore / chosenRect.height) : null;

	let subEl: HTMLElement | null = null;
	let subOffsetBefore = 0;
	let subRatioBefore: number | null = null;
	const candidates = chosenItem.querySelectorAll<HTMLElement>(SUB_BLOCK_SELECTOR);
	for (const candidate of candidates) {
		const rect = candidate.getBoundingClientRect();
		if (rect.height <= 0 || rect.height >= chosenRect.height - 2) continue;
		if (rect.bottom > scrollerRect.top + 4) {
			subEl = candidate;
			subOffsetBefore = rect.top - scrollerRect.top;
			subRatioBefore = subOffsetBefore < 0 ? clamp01(-subOffsetBefore / rect.height) : null;
			break;
		}
	}

	return {
		atBottom: false,
		itemId,
		offsetBefore,
		ratioBefore,
		subEl,
		subOffsetBefore,
		subRatioBefore,
	};
}

export interface OrientationScrollGuardOptions {
	itemSelector: string;
	itemIdAttr: string;
	isAtBottom: () => boolean;
	stopScroll?: () => void;
	scrollToBottomInstant: () => void;
	/** Skip anchor capture/restore when another operation (e.g. prepend restore) owns scrollTop. */
	isSuspended?: () => boolean;
	onRestoringChange?: (restoring: boolean) => void;
}

/** Attach portrait ↔ landscape / width-change scroll stability to a scroller. */
export function attachOrientationScrollGuard(
	scroller: HTMLElement,
	opts: OrientationScrollGuardOptions,
): { dispose: () => void } {
	const win = scroller.ownerDocument.defaultView;
	if (!win) return { dispose() {} };

	let lastWidth = scroller.clientWidth;
	let restoring = false;
	let pendingOrientation = false;
	let anchor: ScrollReadingAnchor = captureScrollReadingAnchor(scroller, {
		itemSelector: opts.itemSelector,
		itemIdAttr: opts.itemIdAttr,
		atBottom: opts.isAtBottom(),
	});
	const rafIds: number[] = [];
	const timerIds: number[] = [];

	const clearScheduled = () => {
		for (const id of rafIds.splice(0)) win.cancelAnimationFrame(id);
		for (const id of timerIds.splice(0)) win.clearTimeout(id);
	};

	const setRestoring = (next: boolean) => {
		if (restoring === next) return;
		restoring = next;
		if (next) scroller.dataset.orientationRestoring = "true";
		else delete scroller.dataset.orientationRestoring;
		opts.onRestoringChange?.(next);
	};

	const recapture = () => {
		if (restoring || pendingOrientation || opts.isSuspended?.()) return;
		lastWidth = scroller.clientWidth;
		anchor = captureScrollReadingAnchor(scroller, {
			itemSelector: opts.itemSelector,
			itemIdAttr: opts.itemIdAttr,
			atBottom: opts.isAtBottom(),
		});
	};

	const applyAnchor = () => {
		if (opts.isSuspended?.()) return;
		if (anchor.atBottom) {
			opts.scrollToBottomInstant();
			return;
		}
		opts.stopScroll?.();
		const scrollerRect = scroller.getBoundingClientRect();
		if (anchor.subEl && anchor.subEl.isConnected) {
			const subRect = anchor.subEl.getBoundingClientRect();
			if (subRect.height > 0) {
				scroller.scrollTop = computeRestoredScrollTop({
					currentScrollTop: scroller.scrollTop,
					scrollerTopAfter: scrollerRect.top,
					anchorTopAfter: subRect.top,
					anchorHeightAfter: subRect.height,
					offsetBefore: anchor.subOffsetBefore,
					ratioBefore: anchor.subRatioBefore,
				});
				return;
			}
		}
		if (anchor.itemId) {
			const row = scroller.querySelector<HTMLElement>(`[${opts.itemIdAttr}="${escapeAttrValue(anchor.itemId)}"]`);
			if (row) {
				const rowRect = row.getBoundingClientRect();
				if (rowRect.height > 0) {
					scroller.scrollTop = computeRestoredScrollTop({
						currentScrollTop: scroller.scrollTop,
						scrollerTopAfter: scrollerRect.top,
						anchorTopAfter: rowRect.top,
						anchorHeightAfter: rowRect.height,
						offsetBefore: anchor.offsetBefore,
						ratioBefore: anchor.ratioBefore,
					});
				}
			}
		}
	};

	const finishRestore = () => {
		clearScheduled();
		pendingOrientation = false;
		setRestoring(false);
		lastWidth = scroller.clientWidth;
		anchor = captureScrollReadingAnchor(scroller, {
			itemSelector: opts.itemSelector,
			itemIdAttr: opts.itemIdAttr,
			atBottom: opts.isAtBottom(),
		});
	};

	const scheduleRestore = () => {
		if (opts.isSuspended?.()) return;
		clearScheduled();
		setRestoring(true);
		// Immediate restore + multi-frame settle for iOS WebKit / content-visibility: auto.
		applyAnchor();
		const raf1 = win.requestAnimationFrame(() => {
			applyAnchor();
			const raf2 = win.requestAnimationFrame(() => {
				applyAnchor();
			});
			rafIds.push(raf2);
		});
		rafIds.push(raf1);
		timerIds.push(win.setTimeout(() => applyAnchor(), 120));
		timerIds.push(win.setTimeout(() => {
			applyAnchor();
			finishRestore();
		}, 320));
	};

	const checkWidthChange = () => {
		const width = scroller.clientWidth;
		if (width <= 0) return;
		if (Math.abs(width - lastWidth) > WIDTH_CHANGE_THRESHOLD_PX || pendingOrientation) {
			lastWidth = width;
			pendingOrientation = false;
			scheduleRestore();
		}
	};

	const onScroll = () => {
		if (restoring || opts.isSuspended?.()) return;
		const width = scroller.clientWidth;
		// Width already changed before ResizeObserver / resize fired (common on iOS WebKit):
		// preserve the pre-rotation anchor instead of letting the phantom clamp overwrite it.
		if (width > 0 && Math.abs(width - lastWidth) > 2) {
			lastWidth = width;
			pendingOrientation = false;
			scheduleRestore();
			return;
		}
		if (pendingOrientation) return;
		anchor = captureScrollReadingAnchor(scroller, {
			itemSelector: opts.itemSelector,
			itemIdAttr: opts.itemIdAttr,
			atBottom: opts.isAtBottom(),
		});
	};

	const onOrientationChange = () => {
		if (opts.isSuspended?.()) return;
		pendingOrientation = true;
		setRestoring(true);
		clearScheduled();
		// Fallback settle in case a platform fires orientationchange with a delayed resize.
		timerIds.push(win.setTimeout(() => {
			checkWidthChange();
			if (restoring && rafIds.length === 0) finishRestore();
		}, 350));
	};

	const cancelOnUserScroll = () => {
		if (!restoring && !pendingOrientation) return;
		finishRestore();
	};

	let ro: ResizeObserver | undefined;
	if (typeof ResizeObserver !== "undefined") {
		ro = new ResizeObserver(checkWidthChange);
		ro.observe(scroller);
	}
	scroller.addEventListener("scroll", onScroll, { passive: true });
	scroller.addEventListener("touchstart", cancelOnUserScroll, { passive: true });
	scroller.addEventListener("wheel", cancelOnUserScroll, { passive: true });
	// Explicit jumps from outside the scrollport supersede the old reading
	// position just as surely as a wheel or touch gesture inside it.
	scroller.addEventListener("lh:reading-jump", cancelOnUserScroll);
	scroller.addEventListener("pointerdown", cancelOnUserScroll, { passive: true });
	win.addEventListener("resize", checkWidthChange);
	win.addEventListener("orientationchange", onOrientationChange);

	return {
		dispose() {
			clearScheduled();
			ro?.disconnect();
			scroller.removeEventListener("scroll", onScroll);
			scroller.removeEventListener("touchstart", cancelOnUserScroll);
			scroller.removeEventListener("wheel", cancelOnUserScroll);
			scroller.removeEventListener("lh:reading-jump", cancelOnUserScroll);
			scroller.removeEventListener("pointerdown", cancelOnUserScroll);
			win.removeEventListener("resize", checkWidthChange);
			win.removeEventListener("orientationchange", onOrientationChange);
			delete scroller.dataset.orientationRestoring;
		},
	};
}
