"use client";

import { useSyncExternalStore } from "react";

const query = "(min-width: 768px)";
const coarseQuery = "(pointer: coarse)";
const noHoverQuery = "(hover: none)";

export interface MobileViewportWindowLike {
	innerWidth: number;
	innerHeight: number;
	navigator?: { userAgent?: string; maxTouchPoints?: number };
	document?: { documentElement?: { classList?: { contains: (name: string) => boolean } } };
	matchMedia?: (query: string) => { matches: boolean };
}

function isElectronWindow(win: MobileViewportWindowLike): boolean {
	if (win.document?.documentElement?.classList?.contains("lh-electron")) return true;
	return Boolean(win.navigator?.userAgent?.includes("Electron"));
}

/** True on touch phones in BOTH portrait and landscape (e.g. iPhone 16 Pro Max
 *  932×430 landscape where width >= 768 and >= 928 SIDEBAR_AUTOCLOSE), while
 *  excluding desktop browsers, Electron, and full-size tablets (shorter side >= 768). */
export function isMobileTouchViewport(win: MobileViewportWindowLike): boolean {
	if (isElectronWindow(win)) return false;
	const coarse = Boolean(win.matchMedia?.(coarseQuery)?.matches);
	const noHoverTouch = Boolean(win.matchMedia?.(noHoverQuery)?.matches) && (win.navigator?.maxTouchPoints ?? 0) > 0;
	if (!coarse && !noHoverTouch) return false;
	return Math.min(win.innerWidth, win.innerHeight) < 768;
}

/** True when mobile fullscreen sheets should be used: narrow browser viewports
 *  (<768px) OR touch mobile phones rotated to landscape, never Electron. */
export function isMobileSheetViewport(win: MobileViewportWindowLike): boolean {
	if (isElectronWindow(win)) return false;
	const narrow = !(win.matchMedia?.(query)?.matches ?? win.innerWidth >= 768);
	return narrow || isMobileTouchViewport(win);
}

function subscribe(change: () => void) {
	const media = window.matchMedia?.(query);
	if (!media) {
		window.addEventListener("resize", change);
		return () => window.removeEventListener("resize", change);
	}
	media.addEventListener("change", change);
	return () => media.removeEventListener("change", change);
}

function subscribeMobile(change: () => void) {
	const widthMedia = window.matchMedia?.(query);
	const coarseMedia = window.matchMedia?.(coarseQuery);
	widthMedia?.addEventListener("change", change);
	coarseMedia?.addEventListener("change", change);
	window.addEventListener("resize", change);
	window.addEventListener("orientationchange", change);
	return () => {
		widthMedia?.removeEventListener("change", change);
		coarseMedia?.removeEventListener("change", change);
		window.removeEventListener("resize", change);
		window.removeEventListener("orientationchange", change);
	};
}

const narrow = () => !(window.matchMedia?.(query).matches ?? window.innerWidth >= 768);
const mobileSheet = () => isMobileSheetViewport(window);
const serverSnapshot = () => false;

export function useNarrowViewport() {
	return useSyncExternalStore(subscribe, narrow, serverSnapshot);
}

export function useMobileViewport() {
	return useSyncExternalStore(subscribeMobile, mobileSheet, serverSnapshot);
}
