import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { textPartMessageId, type LhViewMessage } from "@/src/core";

// A projection may combine many provider steps under one assistant id.
export function passageIndex(messages: readonly LhViewMessage[], target: string): number {
	return messages.findIndex(m => m.id === target || m.parts.some(p => p.sourceMessageId === target ||
		(p.type === "text" && (textPartMessageId(p.id) === target || (p.id && `plan:${p.id}` === target)))));
}

// Budget by height: a single assistant group can contain several lessons'
// worth of code, while a learner turn often occupies only one line.
export function renderBounds(heights: readonly number[], lo: number, hi: number, viewport: number) {
	let start = lo, end = hi;
	for (let remaining = viewport; start > 0 && remaining > 0;) remaining -= heights[--start]!;
	for (let remaining = viewport * 1.5; end + 1 < heights.length && remaining > 0;) remaining -= heights[++end]!;
	return { start, end };
}

export function rowEstimate(message: LhViewMessage) {
	const length = message.parts.reduce((n, p) => n + (p.text?.length ?? 0), 0);
	return message.role === "assistant" ? 200 + Math.ceil(length / 48) * 29 : 60 + Math.ceil(length / 65) * 20;
}

type Anchor = { id: string; top: number; gap: boolean };
const rowSelector = "[data-transcript-row-id], [data-transcript-gap]";
const idOf = (row: HTMLElement) => row.dataset.transcriptRowId ?? row.dataset.transcriptGap!;

/** Keep one real, continuous scroll range. A gap represents the last measured
 * height of exactly one unmounted group. Scroll anchoring is relative to the
 * first row in view, not the bottom (which can change while streaming). */
export function useTranscriptWindow(messages: readonly LhViewMessage[], scroll: HTMLElement | null, enabled: boolean) {
	const [center, setCenter] = useState<{ id: string; passage: boolean; last?: string } | null>(null);
	const heights = useRef(new Map<string, number>());
	const anchor = useRef<Anchor | null>(null);
	const seeking = useRef(false);
	const seek = useCallback((id: string) => {
		anchor.current = null;
		seeking.current = true;
		setCenter({ id, passage: true });
	}, []);
	const active = !!scroll && enabled && messages.length > 18 && typeof ResizeObserver !== "undefined";
	const index = !active || !center ? -1 : center.passage ? passageIndex(messages, center.id) : messages.findIndex(m => m.id === center.id);
	const pivot = index < 0 ? messages.length - 1 : index;
	const sizes = active ? messages.map(m => heights.current.get(m.id) ?? rowEstimate(m)) : [];
	const lastIndex = center?.last ? messages.findIndex(m => m.id === center.last) : -1;
	// Do not mount another multi-step chapter just to overscan a tall
	// chapter on arrival. scan() restores ordinary overscan near either edge.
	const viewportHeight = scroll?.clientHeight || 900;
	const compact = active && (!center || center.passage) && sizes[pivot]! > viewportHeight * 1.6;
	const { start, end } = compact ? { start: Math.max(0, pivot - 1), end: pivot }
		: active ? renderBounds(sizes, pivot, Math.max(pivot, lastIndex), viewportHeight) : { start: 0, end: 0 };
	const scan = useCallback((force: boolean) => {
		if (!scroll || !scroll.clientHeight) return;
		const viewport = scroll.getBoundingClientRect();
		const rows = scroll.querySelectorAll<HTMLElement>(rowSelector);
		let first: Anchor | undefined;
		let last: string | undefined;
		let nearGap = false;
		for (const row of rows) {
			const rect = row.getBoundingClientRect();
			if (rect.bottom <= viewport.top - viewport.height / 2 || !rect.height) continue;
			if (rect.top >= viewport.bottom + viewport.height / 2) break;
			const gap = row.hasAttribute("data-transcript-gap");
			if (gap) nearGap = true;
			if (rect.bottom <= viewport.top) continue;
			if (rect.top >= viewport.bottom) continue;
			first ??= { id: idOf(row), top: rect.top - viewport.top, gap };
			last = idOf(row);
		}
		if (!first) return;
		const lo = messages.findIndex(m => m.id === first.id);
		const hi = messages.findIndex(m => m.id === last);
		if (lo < 0 || hi < lo) return;
		if (!force && !nearGap && lo >= start && hi <= end) return;
		if (!compact && !force && lo === pivot && hi === Math.max(pivot, lastIndex)) return;
		anchor.current = first;
		setCenter({ id: first.id, passage: false, last });
	}, [scroll, messages, pivot, lastIndex, start, end, compact]);
	useLayoutEffect(() => {
		if (!active || !scroll) return;
		const saved = anchor.current;
		anchor.current = null;
		const top = scroll.getBoundingClientRect().top;
		for (const row of scroll.querySelectorAll<HTMLElement>("[data-transcript-row-id]")) {
			const rect = row.getBoundingClientRect();
			heights.current.set(idOf(row), rect.height);
			if (saved && idOf(row) === saved.id) {
				// A scrollbar drag may land deep in an overestimated gap.
				const offset = saved.gap ? Math.max(saved.top, 1 - rect.height) : saved.top;
				scroll.scrollTop += rect.top - top - offset;
			}
		}
		// Mounting the destination can resize the old viewport before the
		// hash/Find controller positions the exact paragraph. Never let a
		// stale scroll event unmount that destination in the same frame.
		let frame = 0;
		if (seeking.current) frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => { seeking.current = false; scan(false); });
		});
		const track = () => { if (!seeking.current) scan(false); };
		scroll.addEventListener("scroll", track, { passive: true });
		const resize = new ResizeObserver(track);
		resize.observe(scroll);
		return () => { if (frame) cancelAnimationFrame(frame); resize.disconnect(); scroll.removeEventListener("scroll", track); };
	}, [scroll, active, scan, center]);
	return {
		seek, savePosition: () => scan(!compact),
		gap: active ? (i: number) => {
			if (i >= messages.length - 1 || (i >= start && i <= end)) return null;
			return sizes[i]!;
		} : undefined,
	};
}
