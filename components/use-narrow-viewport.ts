"use client";

import { useSyncExternalStore } from "react";

const query = "(min-width: 768px)";

function subscribe(change: () => void) {
	const media = window.matchMedia?.(query);
	if (!media) {
		window.addEventListener("resize", change);
		return () => window.removeEventListener("resize", change);
	}
	media.addEventListener("change", change);
	return () => media.removeEventListener("change", change);
}

const narrow = () => !(window.matchMedia?.(query).matches ?? window.innerWidth >= 768);
const serverSnapshot = () => false;

export function useNarrowViewport() {
	return useSyncExternalStore(subscribe, narrow, serverSnapshot);
}
