"use client";

import { useLayoutEffect, useRef } from "react";
import { useMobileViewport } from "./use-narrow-viewport";

function px(value: string) { return Number.parseFloat(value) || 0; }

/** Measure at the *compact* width even after expanding. Otherwise text that
 * fits on one line at full width would repeatedly expand and collapse. The
 * off-screen copy includes the real inline chips, fonts and word wrapping;
 * the focused editor and its caret/undo history are never touched. */
function fitEditor(row: HTMLElement) {
	const editor = row.querySelector<HTMLElement>(":scope > [data-composer-editor]");
	if (!editor || !row.clientWidth) return;
	const style = getComputedStyle(editor);
	if (style.display === "none") { row.removeAttribute("data-composer-expanded"); return; }
	const rowStyle = getComputedStyle(row);
	const available = row.clientWidth - px(rowStyle.paddingInlineStart) - px(rowStyle.paddingInlineEnd);
	const widthOf = (slot: string) => row.querySelector(`:scope > [${slot}]`)?.getBoundingClientRect().width ?? 0;
	const compactWidth = Math.max(1, available - widthOf("data-composer-leading") - widthOf("data-composer-trailing") - 2 * px(rowStyle.columnGap));
	const line = px(style.lineHeight);
	const padding = px(style.paddingBlockStart) + px(style.paddingBlockEnd);
	const textarea = editor.tagName === "TEXTAREA" ? editor as HTMLTextAreaElement : null;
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
	const expanded = probe.scrollHeight > padding + line + 1;
	if (textarea) {
		// Safari versions without field-sizing: content still grow a textarea.
		if (expanded) probe.style.width = `${available}px`;
		textarea.style.height = `${Math.max(padding + line, Math.min(probe.scrollHeight, padding + 4 * line))}px`;
	}
	probe.remove();
	row.toggleAttribute("data-composer-expanded", expanded);
}

export function useMobileComposerLayout<T extends HTMLElement>(value: string, enabled = true) {
	const ref = useRef<T>(null);
	const mobile = useMobileViewport() && enabled;
	useLayoutEffect(() => {
		const row = ref.current;
		if (!row || !mobile) return;
		let width = -1;
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
			if (row.clientWidth === width) return;
			width = row.clientWidth;
			fitEditor(row);
		});
		observer?.observe(row);
		const fontChanged = () => fitEditor(row);
		document.fonts?.addEventListener("loadingdone", fontChanged);
		return () => {
			observer?.disconnect();
			document.fonts?.removeEventListener("loadingdone", fontChanged);
			row.removeAttribute("data-composer-expanded");
			row.querySelector<HTMLTextAreaElement>(":scope > textarea[data-composer-editor]")?.style.removeProperty("height");
		};
	}, [mobile]);
	useLayoutEffect(() => { if (mobile && ref.current) fitEditor(ref.current); }, [mobile, value]);
	return { ref, "data-mobile-composer-layout": mobile ? "" : undefined };
}

/** The active send affordance on chat, side questions, and answer docks. */
export const composerSendAccent = "bg-action text-action-foreground hover:opacity-90";
