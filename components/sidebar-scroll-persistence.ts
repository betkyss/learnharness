/**
 * Persists the left sessions sidebar's scroll offset across reloads/restarts
 * so returning to the app keeps the session list at the exact position where
 * the learner left it.
 */

export const SIDEBAR_SCROLL_KEY = "lh:sidebar-scroll-top";

export function parseSidebarScrollTop(value: string | null): number | null {
	if (value === null) return null;
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 0) return null;
	return Math.round(parsed);
}

function defaultStorage(): Storage | null {
	try { return typeof window !== "undefined" ? window.localStorage : null; }
	catch { return null; }
}

export function readSidebarScrollTop(storage: Pick<Storage, "getItem"> | null = defaultStorage()): number | null {
	try { return storage ? parseSidebarScrollTop(storage.getItem(SIDEBAR_SCROLL_KEY)) : null; }
	catch { return null; }
}

export function writeSidebarScrollTop(scrollTop: number, storage: Pick<Storage, "setItem"> | null = defaultStorage()): boolean {
	if (!storage || !Number.isFinite(scrollTop) || scrollTop < 0) return false;
	try { storage.setItem(SIDEBAR_SCROLL_KEY, String(Math.round(scrollTop))); return true; }
	catch { return false; }
}

export function clampScrollTop(scrollTop: number, scrollHeight: number, clientHeight: number): number {
	const max = Math.max(0, scrollHeight - clientHeight);
	return Math.max(0, Math.min(Math.round(scrollTop), max));
}
