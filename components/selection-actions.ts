/**
 * WHEN AND WHERE A SELECTION TOOLBAR SHOWS (2026-10-31; semantics follow
 * T3 Code's selection actions, MIT). A pointer gesture reports after the
 * mouse is released — 500 ms later for double/triple clicks, so the
 * selection can finish growing — and a frame after that, once layout has
 * settled. Keyboard selection reports on selectionchange. The caller owns
 * Escape; blur, resize, a new press and scrolling dismiss. With restoreAfterScroll the
 * toolbar comes back once scrolling settles.
 */

export type SelectionActionPoint = { x: number; y: number };
export type RectLike = { left: number; top: number; right: number; bottom: number };
export type SelectionDismissReason = "interaction" | "cancel";

const EDGE = 8;
const MULTI_CLICK_SETTLE_MS = 500;
const TOUCH_SELECTION_SETTLE_MS = 220;
const SCROLL_SETTLE_MS = 150;
const TOUCH_BELOW_GAP = 24;
const TOUCH_ABOVE_GAP = 16;

export function resolveSelectionActionPosition({
	bounds,
	selectionRect,
	firstLineRect,
	pointer,
	viewport,
	placement = "desktop",
	toolbarSize,
}: {
	bounds: RectLike;
	selectionRect: RectLike | null;
	firstLineRect?: RectLike | null;
	pointer: SelectionActionPoint | null;
	viewport: { width: number; height: number; offsetTop?: number; offsetLeft?: number };
	placement?: "desktop" | "touch" | "dock";
	toolbarSize?: { width: number; height: number };
}): SelectionActionPoint {
	if (placement === "dock") {
		const left = Math.max(bounds.left, viewport.offsetLeft ?? 0);
		const right = Math.min(bounds.right, (viewport.offsetLeft ?? 0) + viewport.width);
		const top = Math.max(bounds.top, viewport.offsetTop ?? 0);
		const bottom = Math.min(bounds.bottom, (viewport.offsetTop ?? 0) + viewport.height);
		return {
			x: Math.round(Math.max(left + EDGE, (left + right - (toolbarSize?.width ?? 0)) / 2)),
			y: Math.round(Math.max(top + EDGE, bottom - EDGE - (toolbarSize?.height ?? 36))),
		};
	}
	if (placement === "touch") {
		const width = toolbarSize?.width ?? 0;
		const height = toolbarSize?.height ?? 36;
		const vpTop = viewport.offsetTop ?? 0;
		const minX = Math.max(bounds.left, 0) + EDGE;
		const maxX = Math.max(minX, Math.min(bounds.right, viewport.width) - width - EDGE);
		const minY = Math.max(bounds.top, vpTop) + EDGE;
		const maxY = Math.max(minY, Math.min(bounds.bottom, vpTop + viewport.height) - height - EDGE);
		if (!selectionRect) {
			return {
				x: Math.min(Math.max(bounds.right - Math.max(width, 140), minX), maxX),
				y: Math.min(Math.max(bounds.top + 12, minY), maxY),
			};
		}
		const centeredX = (selectionRect.left + selectionRect.right) / 2 - width / 2;
		const belowY = selectionRect.bottom + TOUCH_BELOW_GAP;
		let y: number;
		if (belowY <= maxY) {
			y = belowY;
		} else {
			const topLine = firstLineRect ?? selectionRect;
			const aboveY = topLine.top - height - TOUCH_ABOVE_GAP;
			y = Math.min(Math.max(aboveY, minY), maxY);
		}
		return {
			x: Math.round(Math.min(Math.max(centeredX, minX), maxX)),
			y: Math.round(Math.min(Math.max(y, minY), maxY)),
		};
	}

	const preferred = pointer
		?? (selectionRect ? { x: selectionRect.right, y: selectionRect.bottom + 4 } : { x: bounds.right - 140, y: bounds.top + 12 });
	const minX = Math.max(bounds.left, 0) + EDGE;
	const maxX = Math.min(bounds.right, viewport.width) - EDGE;
	const minY = Math.max(bounds.top, 0) + EDGE;
	const maxY = Math.min(bounds.bottom, viewport.height) - EDGE;
	return {
		x: Math.min(Math.max(preferred.x, minX), Math.max(minX, maxX)),
		y: Math.min(Math.max(preferred.y, minY), Math.max(minY, maxY)),
	};
}

export function isSelectionRectVisible(rect: RectLike, clips: readonly RectLike[]): boolean {
	let { left, top, right, bottom } = rect;
	for (const clip of clips) {
		left = Math.max(left, clip.left);
		top = Math.max(top, clip.top);
		right = Math.min(right, clip.right);
		bottom = Math.min(bottom, clip.bottom);
	}
	return right > left && bottom > top;
}

export function observeSelectionActions({ element, getActionElement, restoreAfterScroll, onSelection, onDismiss }: {
	element: HTMLElement;
	getActionElement: () => HTMLElement | null;
	restoreAfterScroll: boolean;
	onSelection: (pointer: SelectionActionPoint | null) => void;
	onDismiss: (reason: SelectionDismissReason) => void;
}): { selectionChanged: () => void; cancel: () => void; dispose: () => void } {
	const view = element.ownerDocument.defaultView!;
	const document = element.ownerDocument;
	let pointerDown = false;
	let gesture = false;
	let shown = false;
	let lastTouch = false;
	let selectionDirtyDuringPointer = false;
	let actionTapActive = false;
	let timer: number | undefined;
	let frame: number | undefined;
	let scrollTimer: number | undefined;
	let actionTapTimer: number | undefined;

	const clearPending = () => {
		if (timer !== undefined) view.clearTimeout(timer);
		if (frame !== undefined) view.cancelAnimationFrame(frame);
		timer = frame = undefined;
	};
	const armActionTapGuard = () => {
		actionTapActive = true;
		if (actionTapTimer !== undefined) view.clearTimeout(actionTapTimer);
		actionTapTimer = view.setTimeout(() => {
			actionTapTimer = undefined;
			actionTapActive = false;
		}, 500);
	};
	const clearActionTapGuard = () => {
		actionTapActive = false;
		if (actionTapTimer !== undefined) {
			view.clearTimeout(actionTapTimer);
			actionTapTimer = undefined;
		}
	};
	const schedule = (delay: number, pointer: SelectionActionPoint | null) => {
		clearPending();
		timer = view.setTimeout(() => {
			timer = undefined;
			frame = view.requestAnimationFrame(() => {
				frame = undefined;
				shown = true;
				onSelection(pointer);
			});
		}, delay);
	};
	const clearScroll = () => {
		if (scrollTimer !== undefined) view.clearTimeout(scrollTimer);
		scrollTimer = undefined;
	};
	const pendingOrShown = () => shown || timer !== undefined || frame !== undefined || scrollTimer !== undefined;
	const touchSelection = () => lastTouch || Boolean(view.matchMedia?.("(pointer: coarse)")?.matches);
	const dismiss = (reason: SelectionDismissReason) => {
		clearPending();
		clearScroll();
		shown = false;
		onDismiss(reason);
	};
	const onAction = (target: EventTarget | null) => {
		const action = getActionElement();
		return !!action && target instanceof view.Node && action.contains(target);
	};

	const pointerDownCapture = (event: PointerEvent) => {
		if (onAction(event.target)) {
			armActionTapGuard();
			clearPending();
			clearScroll();
			return;
		}
		clearActionTapGuard();
		lastTouch = event.pointerType === "touch" || event.pointerType === "pen";
		const target = event.target as Element | null;
		// Native handles can update the range just before the new press, with
		// no further selectionchange on release. Re-read it after this gesture.
		selectionDirtyDuringPointer = lastTouch && pendingOrShown() && element.contains(target);
		if (pendingOrShown()) dismiss("interaction");
		pointerDown = true;
		gesture = !lastTouch && event.button === 0 && !event.defaultPrevented && element.contains(target) && !target?.closest("button, [role=button]");
	};
	const finishTouchPointer = (target: EventTarget | null) => {
		pointerDown = false;
		gesture = false;
		if (actionTapActive || onAction(target)) return;
		if (selectionDirtyDuringPointer) {
			selectionDirtyDuringPointer = false;
			schedule(TOUCH_SELECTION_SETTLE_MS, null);
		}
	};
	const pointerUpCapture = (event: PointerEvent) => {
		if (event.pointerType === "mouse") {
			pointerDown = false;
			return;
		}
		lastTouch = true;
		finishTouchPointer(event.target);
	};
	const pointerCancelCapture = (event: PointerEvent) => {
		if (event.pointerType === "touch" || event.pointerType === "pen") lastTouch = true;
		if (actionTapActive || onAction(event.target)) {
			pointerDown = false;
			gesture = false;
			return;
		}
		const hadSelectionChange = selectionDirtyDuringPointer || (lastTouch && pendingOrShown());
		pointerDown = false;
		gesture = false;
		selectionDirtyDuringPointer = false;
		if (pendingOrShown()) dismiss("cancel");
		if (hadSelectionChange) schedule(TOUCH_SELECTION_SETTLE_MS, null);
	};
	const touchStartCapture = (event: TouchEvent) => {
		lastTouch = true;
		if (onAction(event.target)) {
			armActionTapGuard();
			clearPending();
			clearScroll();
		}
	};
	const touchEndOrCancelCapture = (event: TouchEvent) => {
		lastTouch = true;
		if (event.touches && event.touches.length > 0) return;
		finishTouchPointer(event.target);
	};
	const mouseUp = (event: MouseEvent) => {
		pointerDown = false;
		if (!gesture || event.button !== 0) return;
		gesture = false;
		schedule(event.detail >= 2 ? MULTI_CLICK_SETTLE_MS : 0, { x: event.clientX, y: event.clientY });
	};
	// The toolbar must get a chance to claim Escape from a captured owner.
	const keyDown = () => { pointerDown = false; };
	const cancel = () => {
		pointerDown = false;
		gesture = false;
		selectionDirtyDuringPointer = false;
		if (pendingOrShown()) dismiss("cancel");
	};
	const contextMenu = () => {
		// A native touch menu can follow the last handle movement. It does
		// not mean the selection is gone; the next capture validates it.
		if (touchSelection() && pendingOrShown() && !actionTapActive) {
			schedule(TOUCH_SELECTION_SETTLE_MS, null);
			return;
		}
		dismiss("interaction");
	};
	const focusIn = (event: FocusEvent) => {
		if (actionTapActive) return;
		if (shown && !onAction(event.target)) dismiss("interaction");
	};
	const scroll = () => {
		if (pointerDown) return; // autoscroll while dragging keeps the gesture
		// Handle autoscroll can arrive between selectionchange and the first
		// settled frame. Preserve that pending refresh through the last scroll.
		const restore = shown || scrollTimer !== undefined || (touchSelection() && pendingOrShown());
		if (pendingOrShown()) dismiss("cancel");
		if (!restoreAfterScroll || !restore) return;
		scrollTimer = view.setTimeout(() => { scrollTimer = undefined; schedule(0, null); }, SCROLL_SETTLE_MS);
	};

	document.addEventListener("pointerdown", pointerDownCapture, true);
	document.addEventListener("pointerup", pointerUpCapture, true);
	view.addEventListener("pointercancel", pointerCancelCapture, true);
	document.addEventListener("touchstart", touchStartCapture, true);
	document.addEventListener("touchend", touchEndOrCancelCapture, true);
	document.addEventListener("touchcancel", touchEndOrCancelCapture, true);
	document.addEventListener("mouseup", mouseUp, true);
	document.addEventListener("keydown", keyDown, true);
	document.addEventListener("focusin", focusIn, true);
	element.addEventListener("contextmenu", contextMenu);
	element.addEventListener("scroll", scroll, true);
	view.addEventListener("blur", cancel);
	const resize = () => {
		if (touchSelection() && pendingOrShown() && !pointerDown) schedule(SCROLL_SETTLE_MS, null);
		else cancel();
	};
	view.addEventListener("resize", resize);

	return {
		selectionChanged() {
			if (actionTapActive) return;
			if (pointerDown) {
				selectionDirtyDuringPointer = true;
				if (shown) dismiss("cancel");
				return;
			}
			if (touchSelection()) {
				clearScroll();
				schedule(TOUCH_SELECTION_SETTLE_MS, null);
				return;
			}
			if (timer === undefined && frame === undefined) schedule(0, null);
		},
		cancel() {
			clearPending();
			clearScroll();
			clearActionTapGuard();
			pointerDown = false;
			gesture = false;
			selectionDirtyDuringPointer = false;
			shown = false;
		},
		dispose() {
			clearPending();
			clearScroll();
			clearActionTapGuard();
			document.removeEventListener("pointerdown", pointerDownCapture, true);
			document.removeEventListener("pointerup", pointerUpCapture, true);
			view.removeEventListener("pointercancel", pointerCancelCapture, true);
			document.removeEventListener("touchstart", touchStartCapture, true);
			document.removeEventListener("touchend", touchEndOrCancelCapture, true);
			document.removeEventListener("touchcancel", touchEndOrCancelCapture, true);
			document.removeEventListener("mouseup", mouseUp, true);
			document.removeEventListener("keydown", keyDown, true);
			document.removeEventListener("focusin", focusIn, true);
			element.removeEventListener("contextmenu", contextMenu);
			element.removeEventListener("scroll", scroll, true);
			view.removeEventListener("blur", cancel);
			view.removeEventListener("resize", resize);
		},
	};
}
