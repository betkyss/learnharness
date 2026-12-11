"use client";

import { useLayoutEffect, type RefObject } from "react";

const LINGER_MS = 600;
const TRACK_INSET = 4;

/** A visual indicator only. The real editor still owns its wheel, selection,
 * keyboard scrolling and caret; no scrollbar gutter or extra focus stop. */
export function bindDesktopEditorScroll(row: HTMLElement): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let visibleEditor: HTMLElement | null = null;
	const hide = () => {
		clearTimeout(timer);
		timer = undefined;
		visibleEditor = null;
		row.removeAttribute("data-editor-scrolling");
	};
	const measure = (editor: HTMLElement) => {
		const overflow = editor.scrollHeight - editor.clientHeight;
		const track = editor.clientHeight - 2 * TRACK_INSET;
		if (overflow <= 1 || track <= 0) return false;
		const height = Math.min(track, Math.max(16, track * editor.clientHeight / editor.scrollHeight));
		const progress = Math.max(0, Math.min(1, editor.scrollTop / overflow));
		row.style.setProperty("--lh-editor-thumb-y", `${editor.offsetTop + TRACK_INSET + progress * (track - height)}px`);
		row.style.setProperty("--lh-editor-thumb-height", `${height}px`);
		return true;
	};
	const scroll = (event: Event) => {
		const editor = event.target;
		if (!(editor instanceof HTMLElement) || editor.parentElement !== row || !editor.hasAttribute("data-composer-editor")) return;
		if (!measure(editor)) { hide(); return; }
		visibleEditor = editor;
		row.setAttribute("data-editor-scrolling", "");
		clearTimeout(timer);
		timer = setTimeout(hide, LINGER_MS);
	};
	const update = () => {
		if (visibleEditor && (visibleEditor.parentElement !== row || !measure(visibleEditor))) hide();
	};
	// Scroll doesn't bubble; delegation in capture also handles a replaced
	// editor without reconnecting the binding when switching answer modes.
	row.addEventListener("scroll", scroll, true);
	row.addEventListener("input", update);
	const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
	resize?.observe(row);
	return () => {
		hide();
		resize?.disconnect();
		row.removeEventListener("scroll", scroll, true);
		row.removeEventListener("input", update);
		row.style.removeProperty("--lh-editor-thumb-y");
		row.style.removeProperty("--lh-editor-thumb-height");
	};
}

export function useDesktopEditorScroll<T extends HTMLElement>(ref: RefObject<T | null>, enabled: boolean) {
	useLayoutEffect(() => {
		const row = ref.current;
		if (row && enabled) return bindDesktopEditorScroll(row);
	}, [ref, enabled]);
}
