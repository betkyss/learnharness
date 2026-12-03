"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { Button } from "./ui/button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { captureSelection, type CapturedSelection } from "./selection-text";
import {
	isSelectionRectVisible, observeSelectionActions, resolveSelectionActionPosition,
	type RectLike, type SelectionActionPoint,
} from "./selection-actions";
import { isMobileSheetViewport } from "./use-narrow-viewport";

/** One button on the toolbar. Cite is the first; side questions adds more. */
export interface SelectionAction {
	id: string;
	label: string;
	ariaLabel: string;
	icon: LucideIcon;
	/** A reason the action can't run for this selection (e.g. "Shorten
	 *  selection"): shown instead of the label, button disabled. */
	disabledLabel?: (capture: CapturedSelection) => string | null;
	visible: (capture: CapturedSelection) => boolean;
	/** Return true when handled: the selection clears and the toolbar closes. */
	onSelect: (capture: CapturedSelection) => boolean;
}

export function runSelectionAction(action: SelectionAction, capture: CapturedSelection): boolean {
	if (action.disabledLabel?.(capture)) return false;
	return action.onSelect(capture);
}

function SelectionToolbarButton({
	action,
	disabled,
	onTouchStartRecord,
	onTouchEndAction,
	onTouchCancelRecord,
	onClickAction,
}: {
	action: SelectionAction;
	disabled: string | null;
	onTouchStartRecord: (id: string, point: { x: number; y: number } | null) => void;
	onTouchEndAction: (action: SelectionAction, disabled: string | null, event: React.TouchEvent<HTMLButtonElement>) => void;
	onTouchCancelRecord: () => void;
	onClickAction: (action: SelectionAction) => void;
}) {
	const buttonRef = useRef<HTMLButtonElement>(null);
	const onTouchStartRef = useRef(onTouchStartRecord);
	onTouchStartRef.current = onTouchStartRecord;

	// React attaches JSX onTouchStart as passive, so preventDefault() there is
	// ignored by browsers and logs a passive-listener error. Attach a non-passive
	// native listener so mobile Safari/Chrome truly preserves the text selection.
	useEffect(() => {
		const el = buttonRef.current;
		if (!el) return;
		const onNativeTouchStart = (event: TouchEvent) => {
			if (event.cancelable) event.preventDefault();
			const touch = event.touches?.[0];
			onTouchStartRef.current(action.id, touch ? { x: touch.clientX, y: touch.clientY } : null);
		};
		el.addEventListener("touchstart", onNativeTouchStart, { passive: false });
		return () => el.removeEventListener("touchstart", onNativeTouchStart);
	}, [action.id]);

	const Icon = action.icon;
	return (
		<Button
			ref={buttonRef}
			type="button"
			size="xs"
			variant="outline"
			disabled={disabled !== null}
			aria-label={disabled ?? action.ariaLabel}
			className="bg-popover shadow-md dark:bg-popover dark:hover:bg-row-hover max-md:h-8 max-md:px-2.5"
			// Keep the learner's selection alive through pointer & touch taps.
			onPointerDown={(event) => event.preventDefault()}
			onTouchEnd={(event) => onTouchEndAction(action, disabled, event)}
			onTouchCancel={onTouchCancelRecord}
			onClick={() => onClickAction(action)}
		>
			<Icon aria-hidden="true" className="size-3.5" />
			{disabled ?? action.label}
		</Button>
	);
}

export function SelectionToolbarButtons({ capture, actions, onDone }: {
	capture: CapturedSelection;
	actions: readonly SelectionAction[];
	onDone: () => void;
}) {
	const touchStartRef = useRef<{ id: string; x: number; y: number } | null>(null);
	const lastTouchHandledAtRef = useRef(0);
	const execute = (action: SelectionAction) => {
		if (runSelectionAction(action, capture)) onDone();
	};
	const handleTouchStartRecord = (id: string, point: { x: number; y: number } | null) => {
		touchStartRef.current = point ? { id, x: point.x, y: point.y } : null;
	};
	const handleTouchEnd = (action: SelectionAction, disabled: string | null, event: React.TouchEvent<HTMLButtonElement>) => {
		const start = touchStartRef.current;
		touchStartRef.current = null;
		if (!start || start.id !== action.id || disabled !== null) return;
		const touch = event.changedTouches?.[0];
		if (touch && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 16) return;
		if (event.cancelable) event.preventDefault();
		lastTouchHandledAtRef.current = Date.now();
		execute(action);
	};
	const handleTouchCancel = () => { touchStartRef.current = null; };
	const handleClick = (action: SelectionAction) => {
		if (Date.now() - lastTouchHandledAtRef.current < 450) return;
		execute(action);
	};
	return (
		<>
			{actions.filter((action) => action.visible(capture)).map((action) => (
				<SelectionToolbarButton
					key={action.id}
					action={action}
					disabled={action.disabledLabel?.(capture) ?? null}
					onTouchStartRecord={handleTouchStartRecord}
					onTouchEndAction={handleTouchEnd}
					onTouchCancelRecord={handleTouchCancel}
					onClickAction={handleClick}
				/>
			))}
		</>
	);
}

/** Clip rects of every scrolling ancestor between a node and the viewport. */
function clipsFor(node: Node, viewport: HTMLElement): RectLike[] {
	const clips: RectLike[] = [viewport.getBoundingClientRect()];
	for (let element = node.parentElement; element && element !== viewport; element = element.parentElement) {
		const style = getComputedStyle(element);
		const clipX = style.overflowX !== "visible";
		const clipY = style.overflowY !== "visible";
		if (!clipX && !clipY) continue;
		const bounds = element.getBoundingClientRect();
		const left = bounds.left + element.clientLeft;
		const top = bounds.top + element.clientTop;
		clips.push({
			left: clipX ? left : -Infinity,
			right: clipX ? left + element.clientWidth : Infinity,
			top: clipY ? top : -Infinity,
			bottom: clipY ? top + element.clientHeight : Infinity,
		});
	}
	return clips;
}

/** Is any selected line box actually on screen (e.g. not scrolled away
 *  inside a code block's hidden overflow)? */
function selectionVisible(range: Range, viewport: HTMLElement): boolean {
	const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
	let node: Node | null = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer : walker.nextNode();
	for (; node; node = walker.nextNode()) {
		if (!range.intersectsNode(node)) continue;
		const slice = document.createRange();
		slice.selectNodeContents(node);
		if (node === range.startContainer) slice.setStart(node, range.startOffset);
		if (node === range.endContainer) slice.setEnd(node, range.endOffset);
		if (!slice.toString().trim()) continue;
		const clips = clipsFor(node, viewport);
		if (Array.from(slice.getClientRects()).some((line) => isSelectionRectVisible(line, clips))) return true;
	}
	return false;
}

interface ToolbarState {
	capture: CapturedSelection;
	position: SelectionActionPoint;
	placement: "desktop" | "touch";
	bounds: RectLike;
	selectionRect: RectLike | null;
	firstLineRect: RectLike | null;
}

/** The floating toolbar over a tutor-text selection inside `viewport`. */
export function SelectionToolbar({ viewport, actions }: { viewport: HTMLElement | null; actions: readonly SelectionAction[] }) {
	const controller = useOptionalInteractionLayers();
	const [state, setState] = useState<ToolbarState | null>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const observerRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
	const actionsRef = useRef(actions);
	actionsRef.current = actions;

	// Clamp / position inside the window once the real size is known, before paint.
	useLayoutEffect(() => {
		const toolbar = toolbarRef.current;
		if (!toolbar || !state) return;
		const rect = toolbar.getBoundingClientRect();
		if (state.placement === "touch") {
			const vv = window.visualViewport;
			const resolved = resolveSelectionActionPosition({
				bounds: state.bounds,
				selectionRect: state.selectionRect,
				firstLineRect: state.firstLineRect,
				pointer: null,
				viewport: {
					width: vv?.width ?? window.innerWidth,
					height: vv?.height ?? window.innerHeight,
					offsetTop: vv?.offsetTop ?? 0,
				},
				placement: "touch",
				toolbarSize: { width: rect.width, height: rect.height },
			});
			toolbar.style.left = `${resolved.x}px`;
			toolbar.style.top = `${resolved.y}px`;
			return;
		}
		toolbar.style.left = `${Math.max(8, Math.min(state.position.x, window.innerWidth - rect.width - 8))}px`;
		toolbar.style.top = `${Math.max(8, Math.min(state.position.y, window.innerHeight - rect.height - 8))}px`;
	}, [state]);

	useEffect(() => {
		if (!viewport) return;
		const clear = () => setState(null);
		const eligible = () => isInteractionScopeEligible(viewport, controller);
		const unsubscribe = controller?.subscribe(() => { if (!eligible()) clear(); });
		const update = (pointer: SelectionActionPoint | null) => {
			if (!eligible()) { clear(); return; }
			const capture = captureSelection(viewport, window.getSelection());
			if (!capture || !actionsRef.current.some((action) => action.visible(capture))) { clear(); return; }
			const viewportRect = viewport.getBoundingClientRect();
			if (!isSelectionRectVisible(capture.range.getBoundingClientRect(), [viewportRect]) || !selectionVisible(capture.range, viewport)) { clear(); return; }
			const lines = Array.from(capture.range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
			const isTouch = pointer === null && (isMobileSheetViewport(window) || Boolean(window.matchMedia?.("(pointer: coarse)")?.matches));
			const placement: "desktop" | "touch" = isTouch ? "touch" : "desktop";
			const lastLine = lines.at(-1) ?? capture.range.getBoundingClientRect();
			const firstLine = lines[0] ?? capture.range.getBoundingClientRect();
			const onText = pointer !== null && lines.some((line) =>
				pointer.x >= line.left - 8 && pointer.x <= line.right + 8 && pointer.y >= line.top - 8 && pointer.y <= line.bottom + 8);
			const vv = window.visualViewport;
			setState({
				capture,
				placement,
				bounds: viewportRect,
				selectionRect: lastLine,
				firstLineRect: firstLine,
				position: resolveSelectionActionPosition({
					bounds: viewportRect,
					selectionRect: lastLine,
					firstLineRect: firstLine,
					pointer: placement === "touch" ? null : (onText ? pointer : null),
					viewport: {
						width: vv?.width ?? window.innerWidth,
						height: vv?.height ?? window.innerHeight,
						offsetTop: vv?.offsetTop ?? 0,
					},
					placement,
				}),
			});
		};
		const observer = observeSelectionActions({
			element: viewport,
			getActionElement: () => toolbarRef.current,
			restoreAfterScroll: true,
			onSelection: update,
			onDismiss: clear,
		});
		observerRef.current = observer;
		// Tab from the transcript reaches the toolbar first.
		const focusToolbar = (event: KeyboardEvent) => {
			const toolbar = toolbarRef.current;
			if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented) return;
			if (!toolbar || !eligible() || toolbar.contains(event.target as Node)) return;
			const first = toolbar.querySelector<HTMLButtonElement>("button:not([disabled])");
			if (!first) return;
			event.preventDefault();
			event.stopPropagation();
			first.focus({ preventScroll: true });
		};
		document.addEventListener("keydown", focusToolbar, true);
		document.addEventListener("selectionchange", observer.selectionChanged);
		return () => {
			unsubscribe?.();
			document.removeEventListener("keydown", focusToolbar, true);
			document.removeEventListener("selectionchange", observer.selectionChanged);
			observer.dispose();
			observerRef.current = null;
		};
	}, [viewport, controller]);

	if (!state) return null;
	const done = () => {
		window.getSelection()?.removeAllRanges();
		observerRef.current?.cancel();
		setState(null);
	};
	return createPortal(
		<div
			ref={toolbarRef}
			role="toolbar"
			aria-label="Selection actions"
			data-testid="selection-toolbar"
			className="fixed z-50 flex max-w-[calc(100vw-1rem)] gap-1"
			style={{ left: state.position.x, top: state.position.y }}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key === "Escape" && !event.nativeEvent.isComposing) {
					event.preventDefault();
					observerRef.current?.cancel();
					setState(null);
				}
			}}
		>
			<SelectionToolbarButtons capture={state.capture} actions={actions.map(action => ({
				...action,
				onSelect: capture => isInteractionScopeEligible(viewport, controller) && action.onSelect(capture),
			}))} onDone={done} />
		</div>,
		document.body,
	);
}
