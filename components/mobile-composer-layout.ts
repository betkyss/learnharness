"use client";

import { useLayoutEffect, useRef } from "react";
import { useMobileViewport } from "./use-narrow-viewport";
import { useDesktopEditorScroll } from "./desktop-editor-scroll";

export const EXPAND_DURATION_MS = 340;
export const COLLAPSE_DURATION_MS = 320;
export const RESIZE_DURATION_MS = 220;
export const MOBILE_COMPOSER_EASING = "cubic-bezier(0.22, 0.88, 0.32, 1)";
const PILL_RADIUS_PX = 24;
const EXPANDED_RADIUS_PX = 20;
const EPSILON = 1;

export interface ComposerRect {
	left: number;
	top: number;
	width: number;
	height: number;
	bottom: number;
}

export interface ComposerTransitionInput {
	beforeRow: ComposerRect;
	afterRow: ComposerRect;
	beforeEditor: ComposerRect;
	afterEditor: ComposerRect;
	wasExpanded: boolean;
	expanded: boolean;
}

export interface ComposerTransitionPlan {
	duration: number;
	easing: string;
	rowHeight: { from: number; to: number } | null;
	shellRadius: { from: number; to: number } | null;
	editor: {
		dx: number;
		dy: number;
		rightClip: number;
		bottomClip: number;
		fromOpacity: number;
	} | null;
}

/** Pure FLIP geometry for mobile composer transitions (expand, collapse, line
 * count growth/shrink, and portrait ↔ landscape orientation changes). Anchors
 * motion to the row's bottom-left edge so the leading/trailing control row
 * stays stationary while the pill grows or shrinks upward. */
export function computeComposerTransition(input: ComposerTransitionInput): ComposerTransitionPlan | null {
	const { beforeRow, afterRow, beforeEditor, afterEditor, wasExpanded, expanded } = input;
	const layoutChanged = wasExpanded !== expanded;
	const heightDelta = afterRow.height - beforeRow.height;
	const dx = (beforeEditor.left - beforeRow.left) - (afterEditor.left - afterRow.left);
	const dy = (beforeEditor.top - beforeRow.bottom) - (afterEditor.top - afterRow.bottom);

	const animateRow = Math.abs(heightDelta) > EPSILON;
	const animateEditor = layoutChanged || Math.abs(dx) > EPSILON || Math.abs(dy) > EPSILON;
	if (!animateRow && !animateEditor) return null;

	const duration = layoutChanged
		? (expanded ? EXPAND_DURATION_MS : COLLAPSE_DURATION_MS)
		: RESIZE_DURATION_MS;

	const rightClip = expanded && !wasExpanded ? Math.max(0, afterEditor.width - beforeEditor.width) : 0;
	const bottomClip = expanded && !wasExpanded ? Math.max(0, afterEditor.height - beforeEditor.height) : 0;

	return {
		duration,
		easing: MOBILE_COMPOSER_EASING,
		rowHeight: animateRow ? { from: beforeRow.height, to: afterRow.height } : null,
		shellRadius: layoutChanged
			? {
				from: wasExpanded ? EXPANDED_RADIUS_PX : PILL_RADIUS_PX,
				to: expanded ? EXPANDED_RADIUS_PX : PILL_RADIUS_PX,
			}
			: null,
		editor: animateEditor
			? {
				dx,
				dy,
				rightClip,
				bottomClip,
				fromOpacity: layoutChanged ? (expanded ? 0.84 : 0.88) : 1,
			}
			: null,
	};
}

interface ComposerAnimationState {
	rowAnim: Animation | null;
	editorAnim: Animation | null;
	shellAnim: Animation | null;
	targetExpanded: boolean | null;
	targetEditorHeight: number;
	/** Last settled geometry from before the current keystroke. Needed because
	 *  contenteditable mutates its live DOM height BEFORE React's layout effect
	 *  runs — reading getBoundingClientRect() after an input event would miss
	 *  the true pre-keystroke height on line growth and multi-line collapse. */
	lastRow: ComposerRect | null;
	lastEditor: ComposerRect | null;
	isRunning: () => boolean;
	cancel: () => void;
}

function createAnimationState(): ComposerAnimationState {
	const state: ComposerAnimationState = {
		rowAnim: null,
		editorAnim: null,
		shellAnim: null,
		targetExpanded: null,
		targetEditorHeight: 0,
		lastRow: null,
		lastEditor: null,
		isRunning() {
			const live = (anim: Animation | null) =>
				Boolean(anim && anim.playState !== "finished" && anim.playState !== "idle");
			return live(state.rowAnim) || live(state.editorAnim) || live(state.shellAnim);
		},
		cancel() {
			state.rowAnim?.cancel();
			state.editorAnim?.cancel();
			state.shellAnim?.cancel();
			state.rowAnim = null;
			state.editorAnim = null;
			state.shellAnim = null;
			state.targetExpanded = null;
			state.targetEditorHeight = 0;
		},
	};
	return state;
}

function px(value: string) { return Number.parseFloat(value) || 0; }

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

function toRect(rect: DOMRect): ComposerRect {
	return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, bottom: rect.bottom };
}

/** Measure at the *compact* width even after expanding. Otherwise text that
 * fits on one line at full width would repeatedly expand and collapse. The
 * off-screen copy includes the real inline chips, fonts and word wrapping;
 * the focused editor and its caret/undo history are never touched. */
function fitEditor(row: HTMLElement, anims: ComposerAnimationState, animate: boolean, value: string) {
	const editor = row.querySelector<HTMLElement>(":scope > [data-composer-editor]");
	if (!editor || !row.clientWidth) return;
	const style = getComputedStyle(editor);
	if (style.display === "none") {
		anims.cancel();
		anims.lastRow = null;
		anims.lastEditor = null;
		row.removeAttribute("data-composer-expanded");
		return;
	}
	const rowStyle = getComputedStyle(row);
	const available = row.clientWidth - px(rowStyle.paddingInlineStart) - px(rowStyle.paddingInlineEnd);
	const widthOf = (slot: string) => row.querySelector(`:scope > [${slot}]`)?.getBoundingClientRect().width ?? 0;
	const compactWidth = Math.max(1, available - widthOf("data-composer-leading") - widthOf("data-composer-trailing") - 2 * px(rowStyle.columnGap));
	const line = px(style.lineHeight);
	const padding = px(style.paddingBlockStart) + px(style.paddingBlockEnd);
	const textarea = editor.tagName === "TEXTAREA" ? editor as HTMLTextAreaElement : null;
	// An empty composer must never expand into the stacked multi-line layout,
	// regardless of placeholder wrapping or browser/font subpixel rounding.
	let expanded = false;
	let targetEditorHeight = padding + line;
	if (value.length > 0) {
		const probe = editor.cloneNode(true) as HTMLElement;
		probe.removeAttribute("data-composer-editor");
		probe.removeAttribute("id");
		probe.inert = true;
		probe.setAttribute("aria-hidden", "true");
		Object.assign(probe.style, {
			position: "fixed", inset: "0 auto auto 0", visibility: "hidden", pointerEvents: "none",
			width: `${compactWidth}px`, height: "0", minHeight: "0", maxHeight: "none", overflow: "hidden", lineHeight: style.lineHeight,
		});
		if (textarea) (probe as HTMLTextAreaElement).value = textarea.value;
		row.append(probe);
		expanded = probe.scrollHeight > padding + line + 1;
		if (expanded) probe.style.width = `${available}px`;
		targetEditorHeight = Math.max(padding + line, Math.min(probe.scrollHeight, padding + 4 * line));
		probe.remove();
	}

	// Keep an in-flight transition uninterrupted while typing within the same target height/layout.
	if (anims.isRunning() && anims.targetExpanded === expanded && Math.abs(anims.targetEditorHeight - targetEditorHeight) <= EPSILON) {
		return;
	}

	const canAnimate = animate && !prefersReducedMotion() && typeof row.animate === "function" && typeof editor.animate === "function";
	const wasExpanded = row.hasAttribute("data-composer-expanded");
	const running = anims.isRunning();
	// While an animation is in-flight, capture the live mid-flight visual rect so
	// fast reversals glide seamlessly from the current frame. When settled, prefer
	// the previous settled rect so contenteditable's synchronous DOM height change
	// before React's layout effect doesn't hide multi-line growth/shrink deltas.
	const beforeRow = canAnimate
		? (running || !anims.lastRow ? toRect(row.getBoundingClientRect()) : anims.lastRow)
		: null;
	const beforeEditor = canAnimate
		? (running || !anims.lastEditor ? toRect(editor.getBoundingClientRect()) : anims.lastEditor)
		: null;

	anims.cancel();
	if (textarea) {
		// Safari versions without field-sizing: content still grow a textarea.
		textarea.style.height = `${targetEditorHeight}px`;
	}
	row.toggleAttribute("data-composer-expanded", expanded);

	const afterRow = toRect(row.getBoundingClientRect());
	const afterEditor = toRect(editor.getBoundingClientRect());
	anims.lastRow = afterRow;
	anims.lastEditor = afterEditor;

	if (!canAnimate || !beforeRow || !beforeEditor) return;

	const plan = computeComposerTransition({
		beforeRow,
		afterRow,
		beforeEditor,
		afterEditor,
		wasExpanded,
		expanded,
	});
	if (!plan) return;

	anims.targetExpanded = expanded;
	anims.targetEditorHeight = targetEditorHeight;

	if (plan.rowHeight) {
		const rowAnim = row.animate(
			[
				{ height: `${plan.rowHeight.from}px`, overflow: "hidden" },
				{ height: `${plan.rowHeight.to}px`, overflow: "hidden" },
			],
			{ duration: plan.duration, easing: plan.easing },
		);
		anims.rowAnim = rowAnim;
		rowAnim.onfinish = () => { if (anims.rowAnim === rowAnim) anims.rowAnim = null; };
		rowAnim.oncancel = () => { if (anims.rowAnim === rowAnim) anims.rowAnim = null; };
		row.dispatchEvent(new CustomEvent("lh:dock-animate", { bubbles: true, detail: { animation: rowAnim } }));
	}

	if (plan.shellRadius) {
		const shell = row.closest<HTMLElement>("[data-attachment-composer]");
		if (shell && typeof shell.animate === "function") {
			const shellAnim = shell.animate(
				[
					{ borderRadius: `${plan.shellRadius.from}px` },
					{ borderRadius: `${plan.shellRadius.to}px` },
				],
				{ duration: plan.duration, easing: plan.easing },
			);
			anims.shellAnim = shellAnim;
			shellAnim.onfinish = () => { if (anims.shellAnim === shellAnim) anims.shellAnim = null; };
			shellAnim.oncancel = () => { if (anims.shellAnim === shellAnim) anims.shellAnim = null; };
		}
	}

	if (plan.editor) {
		const { dx, dy, rightClip, bottomClip, fromOpacity } = plan.editor;
		const useClip = rightClip > EPSILON || bottomClip > EPSILON;
		const fromFrame: Keyframe = {
			transform: `translate(${dx}px, ${dy}px)`,
			opacity: fromOpacity,
			...(useClip ? { clipPath: `inset(0px ${rightClip}px ${bottomClip}px 0px)` } : {}),
		};
		const toFrame: Keyframe = {
			transform: "translate(0px, 0px)",
			opacity: 1,
			...(useClip ? { clipPath: "inset(0px 0px 0px 0px)" } : {}),
		};
		const editorAnim = editor.animate([fromFrame, toFrame], { duration: plan.duration, easing: plan.easing });
		anims.editorAnim = editorAnim;
		editorAnim.onfinish = () => { if (anims.editorAnim === editorAnim) anims.editorAnim = null; };
		editorAnim.oncancel = () => { if (anims.editorAnim === editorAnim) anims.editorAnim = null; };
	}
}

export function useMobileComposerLayout<T extends HTMLElement>(
	value: string,
	enabled = true,
	options?: { desktopStacked?: boolean },
) {
	const ref = useRef<T>(null);
	const animsRef = useRef<ComposerAnimationState | null>(null);
	const initializedRef = useRef(false);
	const valueRef = useRef(value);
	valueRef.current = value;
	const isMobile = useMobileViewport();
	const mobile = isMobile && enabled;
	const desktopStacked = Boolean(options?.desktopStacked) && !isMobile;
	useDesktopEditorScroll(ref, desktopStacked);
	useLayoutEffect(() => {
		const row = ref.current;
		if (!row || !mobile) return;
		const anims = createAnimationState();
		animsRef.current = anims;
		initializedRef.current = false;
		let width = row.clientWidth;
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
			if (row.clientWidth === width) return;
			width = row.clientWidth;
			fitEditor(row, anims, initializedRef.current, valueRef.current);
		});
		observer?.observe(row);
		const fontChanged = () => fitEditor(row, anims, false, valueRef.current);
		document.fonts?.addEventListener("loadingdone", fontChanged);
		return () => {
			observer?.disconnect();
			document.fonts?.removeEventListener("loadingdone", fontChanged);
			anims.cancel();
			animsRef.current = null;
			initializedRef.current = false;
			row.removeAttribute("data-composer-expanded");
			row.querySelector<HTMLTextAreaElement>(":scope > textarea[data-composer-editor]")?.style.removeProperty("height");
		};
	}, [mobile]);
	useLayoutEffect(() => {
		const row = ref.current;
		const anims = animsRef.current;
		if (!mobile || !row || !anims) return;
		fitEditor(row, anims, initializedRef.current, value);
		initializedRef.current = true;
	}, [mobile, value]);
	return {
		ref,
		"data-mobile-composer-layout": mobile ? "" : undefined,
		"data-desktop-composer-layout": desktopStacked ? "" : undefined,
	};
}

/** The active send affordance on chat, side questions, and answer docks. */
export const composerSendAccent = "bg-action text-action-foreground hover:opacity-90";
/** The stop affordance uses the theme's error color and contrasting ink. */
export const composerStopAccent = "bg-destructive text-destructive-foreground hover:bg-destructive/90";
