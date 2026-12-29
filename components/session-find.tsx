"use client";

import { mouseFocusedControl } from "./enter-submits";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { kbdEventForAction, stepSessionMatch } from "@/src/core";
import {
	sameSessionRange, indexSessionDisplay, sessionRangeIdentity, type SessionRangeIdentity, type FindHistory, type FindHit,
} from "@/components/session-find-dom";
import { scrollSessionTarget, type SessionScrollContext } from "@/components/session-navigation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { hasLegacyInteractionForeground, isInteractionScopeEligible } from "./plugin-input-focus";
import { rightPanelOrigin } from "./right-panel-state";

export const SESSION_FIND_HIGHLIGHT = "lh-session-find";
export const SESSION_FIND_ACTIVE_HIGHLIGHT = "lh-session-find-active";

/** ::highlight() rules live OUTSIDE globals.css on purpose: the PostCSS/
 *  Tailwind v4 pipeline rejects the Custom Highlight pseudo-element as a
 *  parse error, which downed the whole stylesheet. A tiny <style> element,
 *  injected once on first client mount, ships them verbatim. */
const FIND_STYLE_ID = "lh-session-find-style";
export function injectFindStyles(): void {
	if (document.getElementById(FIND_STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = FIND_STYLE_ID;
	style.textContent = `
::highlight(${SESSION_FIND_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary) 25%, transparent); }
::highlight(${SESSION_FIND_ACTIVE_HIGHLIGHT}) { background-color: var(--primary); color: var(--primary-foreground); }`;
	document.head.appendChild(style);
}

export function clearSessionFindHighlights(): void {
	if (typeof CSS === "undefined") return;
	CSS.highlights?.delete(SESSION_FIND_HIGHLIGHT);
	CSS.highlights?.delete(SESSION_FIND_ACTIVE_HIGHLIGHT);
}

function publishHighlights(ranges: readonly FindHit[], index: number): void {
	if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
	// Avoid a huge argument spread when a short query matches many times.
	const all = new Highlight();
	for (const range of ranges) if (typeof range !== "string") all.add(range);
	CSS.highlights.set(SESSION_FIND_HIGHLIGHT, all);
	const active = new Highlight();
	active.priority = 1;
	const selected = ranges[index];
	if (selected && typeof selected !== "string") active.add(selected);
	CSS.highlights.set(SESSION_FIND_ACTIVE_HIGHLIGHT, active);
}

/** One-Esc law: a surfaced menu/dialog/cheat sheet outranks this non-modal
 * bar, regardless of where focus happened to be left. Closed Radix exits
 * must not block Find once they have stopped being a surfaced layer. */
export function sessionFindHasForegroundLayer(doc: Document, scope?: HTMLElement | null): boolean {
	return hasLegacyInteractionForeground(doc, scope);
}

/** Mounted for the lifetime of ONE Chat (which is keyed by chatId). Closing
 * keeps the query/reading position; changing sessions resets all local state.
 * The bar lives outside scopeRef, so it never finds its own query or count. */
export function SessionFind({ scopeRef, scrollContextRef, onOpen, onClose, history, seek, pending }: {
	scopeRef: RefObject<HTMLDivElement | null>;
	scrollContextRef: RefObject<SessionScrollContext | null>;
	onOpen?: () => void;
	onClose?: () => void;
	history?: FindHistory;
	pending?: boolean;
	seek?: (id: string) => void;
}) {
	const controller = useOptionalInteractionLayers();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [result, setResult] = useState({ index: -1, count: 0 });
	useEffect(injectFindStyles, []);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const onOpenRef = useRef(onOpen);
	onOpenRef.current = onOpen;
	const inputRef = useRef<HTMLInputElement | null>(null);
	const previousFocus = useRef<HTMLElement | null>(null);
	const rangesRef = useRef<FindHit[]>([]);
	const pendingScroll = useRef(false);
	const cancelLock = useRef<(() => void) | null>(null);
	const cancelReveal = useCallback(() => {
		cancelLock.current?.();
		cancelLock.current = null;
	}, []);
	useEffect(() => cancelReveal, [cancelReveal]);
	const select = useCallback((ranges: FindHit[], index: number, reveal: boolean) => {
		const hit = ranges[index];
		rangesRef.current = ranges;
		indexRef.current = index;
		identityRef.current = hit && typeof hit !== "string" ? sessionRangeIdentity(hit) : null;
		setResult(old => old.index === index && old.count === ranges.length ? old : { index, count: ranges.length });
		publishHighlights(ranges, index);
		if (!reveal) return;
		cancelReveal();
		pendingScroll.current = typeof hit === "string";
		if (typeof hit === "string") {
			scrollContextRef.current?.stopScroll();
			seek?.(hit);
		} else if (hit && scopeRef.current) {
			const revealHit = () => {
				if (!hit.collapsed && scopeRef.current?.contains(hit.startContainer)) scrollSessionTarget(hit, scopeRef.current, scrollContextRef.current, { revealMathX: true });
			};
			revealHit();
			// The initial bottom lock and the resized transcript can still
			// adjust scrollTop in the next layout cycle. Release on user input.
			const log = scrollContextRef.current?.scrollRef.current;
			if (history && log?.contains(hit.startContainer)) {
				// Syntax highlighting and row measurement can change heights above
				// the match without firing a scroll event. Follow the current range
				// until layout settles, never fighting a learner's own navigation.
				const release = () => {
					resize?.disconnect();
					log.removeEventListener("scroll", hold, true);
					for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) window.removeEventListener(event, release, true);
					window.clearTimeout(timer);
					cancelLock.current = null;
				};
				const hold = () => {
					const current = rangesRef.current[indexRef.current];
					if (!current || typeof current === "string" || current.collapsed || !log.contains(current.startContainer) || !scopeRef.current) return;
					const view = log.getBoundingClientRect(), box = current.getBoundingClientRect();
					if (box.top < view.top || box.top >= view.bottom) scrollSessionTarget(current, scopeRef.current, scrollContextRef.current, { revealMathX: true });
				};
				const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(hold);
				const transcript = log.querySelector("[data-session-find-root]");
				if (transcript) resize?.observe(transcript);
				const timer = window.setTimeout(release, 650);
				log.addEventListener("scroll", hold, { passive: true, capture: true });
				for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(event, release, { passive: true, capture: true });
				cancelLock.current = release;
			}
		}
	}, [scopeRef, scrollContextRef, seek, history, cancelReveal]);
	const indexRef = useRef(-1);
	const identityRef = useRef<SessionRangeIdentity | null>(null);
	const refreshRef = useRef<((query: string) => void) | null>(null);
	const lastQueryRef = useRef<string | null>(null);

	const close = useCallback(() => {
		clearSessionFindHighlights();
		cancelReveal();
		pendingScroll.current = false;
		onCloseRef.current?.();
		setOpen(false);
		if (isInteractionScopeEligible(previousFocus.current, controller)) previousFocus.current!.focus({ preventScroll: true });
	}, [controller, cancelReveal]);

	useEffect(() => {
		const onFind = () => {
			if (!isInteractionScopeEligible(scopeRef.current, controller)) return;
			if (!open) previousFocus.current = document.activeElement as HTMLElement | null;
			onOpenRef.current?.();
			setOpen(true);
			// A second Mod+F focuses/selects the retained query, not a second bar.
			if (open) { inputRef.current?.focus({ preventScroll: true }); inputRef.current?.select(); }
		};
		window.addEventListener(kbdEventForAction("find"), onFind);
		return () => window.removeEventListener(kbdEventForAction("find"), onFind);
	}, [open, controller, scopeRef]);

	useEffect(() => {
		if (!open || !isInteractionScopeEligible(scopeRef.current, controller)) return;
		inputRef.current?.focus({ preventScroll: true });
		inputRef.current?.select();
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || rightPanelOrigin(event.target) || controller?.isEscapeOwned(event) || !isInteractionScopeEligible(scopeRef.current, controller)) return;
			controller?.claimEscape(event);
			event.preventDefault();
			event.stopPropagation();
			close();
		};
		document.addEventListener("keydown", onEscape);
		return () => document.removeEventListener("keydown", onEscape);
	}, [open, close, controller, scopeRef]);

	useEffect(() => {
		if (!open || !scopeRef.current || pending) return;
		const scope = scopeRef.current;
		let frame: number | null = null;
		let search: ReturnType<typeof indexSessionDisplay> | null = null;
		const refresh = (query: string) => {
			const selectFirst = lastQueryRef.current !== query;
			lastQueryRef.current = query;
			const ranges = query ? (search ??= indexSessionDisplay(scope, history))(query) : [];
			let index = selectFirst ? 0 : ranges.findIndex((range) => typeof range !== "string" && sameSessionRange(range, identityRef.current));
			if (index < 0) index = Math.max(0, Math.min(indexRef.current, ranges.length - 1));
			if (!ranges.length) index = -1;
			select(ranges, index, selectFirst || pendingScroll.current);
		};
		// New queries start at the session's first match. Reopening the retained
		// query or receiving streamed content only refreshes; neither yanks scroll.
		refreshRef.current = refresh;
		const schedule = () => {
			search = null;
			if (frame !== null || !lastQueryRef.current) return;
			if (pendingScroll.current && history) {
				refresh(lastQueryRef.current);
				return;
			}
			frame = window.requestAnimationFrame(() => { frame = null; refresh(lastQueryRef.current ?? ""); });
		};
		const observer = new MutationObserver(schedule);
		observer.observe(scope, { subtree: true, childList: true, characterData: true, attributes: true,
			attributeFilter: ["hidden", "style", "class", "data-state", "aria-expanded"] });
		window.addEventListener("resize", schedule);
		return () => {
			observer.disconnect();
			refreshRef.current = null;
			rangesRef.current = [];
			window.removeEventListener("resize", schedule);
			if (frame !== null) window.cancelAnimationFrame(frame);
			clearSessionFindHighlights();
		};
	}, [open, scopeRef, scrollContextRef, history, select, pending]);

	useEffect(() => {
		if (open) refreshRef.current?.(query);
	}, [open, query, history, pending]);

	// Also clear on a session switch when Find was already closed.
	useEffect(() => clearSessionFindHighlights, []);

	const step = (direction: 1 | -1) => {
		if (pending) return;
		const ranges = rangesRef.current;
		const index = stepSessionMatch(indexRef.current, ranges.length, direction);
		select(ranges, index, true);
	};

	if (!open) return null;
	const buttonClass = "flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-row-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
	return (
		<div
			role="search"
			aria-label="Session Find"
			data-testid="session-find"
			className="lh-no-drag mx-auto flex w-full max-w-3xl shrink-0 items-center gap-1 px-2 pt-2 font-ui text-sm md:px-6"
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.stopPropagation(); // NEVER reach question/global Enter submits.
					if (mouseFocusedControl(event.nativeEvent)) event.preventDefault();
					if ((event.target as HTMLElement).tagName !== "INPUT" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					step(event.shiftKey ? -1 : 1);
				} else if (event.key === "Escape") {
					if (!isInteractionScopeEligible(inputRef.current, controller)) return;
					controller?.claimEscape(event);
					event.preventDefault();
					event.stopPropagation();
					close();
				}
			}}
		>
			<div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-control-edge bg-control px-3 focus-within:border-muted-foreground">
				<SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<input
					ref={inputRef}
					aria-label="Find in session"
					placeholder="Find in session…"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					spellCheck={false}
					className="min-w-0 flex-1 bg-transparent text-base placeholder:text-muted-foreground focus-visible:outline-none! md:text-sm"
				/>
				<output aria-live="polite" data-testid="session-find-count" className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground empty:hidden">
					{query ? pending ? "Searching…" : `${result.index + 1}/${result.count}` : ""}
				</output>
			</div>
			<button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" className={buttonClass}
				disabled={pending || !result.count} onMouseDown={(event) => event.preventDefault()} onClick={() => step(-1)}>
				<ChevronUpIcon className="size-4" aria-hidden />
			</button>
			<button type="button" aria-label="Next match" title="Next match (Enter)" className={buttonClass}
				disabled={pending || !result.count} onMouseDown={(event) => event.preventDefault()} onClick={() => step(1)}>
				<ChevronDownIcon className="size-4" aria-hidden />
			</button>
			<span aria-hidden className="h-4 w-px bg-divider" />
			<button type="button" aria-label="Close Find" title="Close Find (Esc)" className={buttonClass} onClick={close}>
				<XIcon className="size-4" aria-hidden />
			</button>
		</div>
	);
}
