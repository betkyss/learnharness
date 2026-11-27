"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { fetchSwr, getSwrData, retainImageSnapshot } from "../client-swr";
import type { ImageSnapshot } from "@/src/core";

/** Names the owner for immutable snapshot reads, including an inert route preview. */
export const SessionImageChatId = createContext<string | null>(null);

export function useImageSnapshot(snapshotId?: string): { image?: ImageSnapshot; failed: boolean } {
	const chatId = useContext(SessionImageChatId);
	const url = chatId && snapshotId ? `/api/chats/${encodeURIComponent(chatId)}/images/${encodeURIComponent(snapshotId)}` : undefined;
	const key = url && `image:${url}`;
	const [loaded, setLoaded] = useState<{ key: string; image?: ImageSnapshot; failed: boolean }>();
	useEffect(() => {
		if (!key || !url) return;
		let mounted = true;
		const release = retainImageSnapshot(key);
		// A preview and its live page can overlap the same immutable read. Each
		// view releases its own listener; the shared request and its result survive.
		void fetchSwr(key, async () => {
			const response = await fetch(url, { cache: "no-store" });
			if (!response.ok) throw new Error("Image snapshot unavailable");
			const image = await response.json() as ImageSnapshot;
			if ((image.mimeType !== "image/png" && image.mimeType !== "image/jpeg") || typeof image.data !== "string" || !Number.isInteger(image.width) || image.width <= 0 || !Number.isInteger(image.height) || image.height <= 0) throw new Error("Invalid image snapshot");
			return image;
		}, { freshMs: Infinity, persist: false })
			.then(image => { if (mounted) setLoaded({ key, image, failed: false }); })
			.catch(() => { if (mounted) setLoaded({ key, failed: true }); });
		return () => { mounted = false; release(); };
	}, [key, url]);
	if (loaded && loaded.key === key) return loaded;
	const cached = key ? getSwrData<ImageSnapshot>(key) : undefined;
	return { image: cached, failed: Boolean(snapshotId && !chatId) };
}
