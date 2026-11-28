import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { isInteractionElementVisible, useOptionalInteractionLayers } from "./interaction-layers";

/** Browsers move focus to the document when the focused button is disabled.
 * Restore it when a save settles and the same menu still owns focus. */
export function useMenuSaveFocus(pending = false) {
	const layers = useOptionalInteractionLayers();
	const focused = useRef<HTMLElement | null>(null);
	const displaced = useRef<{ control: HTMLElement; focusRevision?: number } | null>(null);
	useLayoutEffect(() => {
		if (pending) {
			const control = focused.current;
			displaced.current = control?.matches(":disabled") ? { control, focusRevision: layers?.getFocusRevision() } : null;
			return;
		}
		const saved = displaced.current;
		displaced.current = null;
		if (!saved || layers?.getFocusRevision() !== saved.focusRevision) return;
		const { control } = saved;
		if (control.ownerDocument.activeElement === control.ownerDocument.body &&
			(layers ? layers.isElementEligible(control) : isInteractionElementVisible(control))) {
			control.focus({ preventScroll: true });
		}
	}, [pending, layers]);
	return (event: FocusEvent<HTMLElement>) => { focused.current = event.target; };
}

/** Native Tab is suppressed by InteractionLayers. Inside the model picker,
 * cycle its controls locally. Search already walks model rows with arrows. */
export function cycleModelPickerFocus(event: KeyboardEvent<HTMLElement>): boolean {
	if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
	const panel = event.currentTarget;
	if (!panel.contains(event.target as Node) || !panel.querySelector("[data-lh-model-picker]")) return false;
	const controls = [...panel.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")]
		.filter(el => !(el.tagName === "BUTTON" && el.closest("[data-lh-model-results]")));
	const focused = panel.ownerDocument.activeElement;
	const next = controls.find(el => focused && (focused.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? controls[0];
	if (!next) return false;
	event.preventDefault();
	event.stopPropagation();
	next.focus();
	return true;
}
/** Search inputs handle their own clamped arrow walk. Button lists wrap,
 * with Home/End selecting the first/last focus target. */
export function walkMenuButtons(event: KeyboardEvent<HTMLElement>, group: HTMLElement) {
	if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
	const { key } = event;
	if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
	const buttons = [...group.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
	if (!buttons.length) return;
	event.preventDefault();
	const index = buttons.indexOf(group.ownerDocument.activeElement as HTMLButtonElement);
	let next: number;
	if (key === "Home") next = 0;
	else if (key === "End") next = buttons.length - 1;
	else if (key === "ArrowDown") next = (index + 1) % buttons.length;
	else next = ((index < 0 ? 0 : index) + buttons.length - 1) % buttons.length;
	buttons[next]?.focus();
}
