import { useEffect, useRef, useState } from "react";
import type { LhViewMessage } from "@/src/core";
import { lessonFindParts } from "./lesson-find-parts";
import type { LessonRow } from "./lesson-find-text";
import type { FindHistory } from "./session-find-dom";

// One transient worker per settled snapshot. No DOM probes, server writes,
// SWR keys or storage. A failed worker falls back to the full live transcript.
export function useLessonFind(messages: readonly LhViewMessage[], enabled: boolean, loading = false) {
	// Loading the parser can overlap the history GET. No text is sent until
	// the settled snapshot passes the same eligibility checks as before.
	const standby = useRef<Worker | undefined>(undefined);
	const createWorker = () => new Worker(new URL("./lesson-find.worker.ts", import.meta.url), { type: "module" });
	useEffect(() => {
		if (loading && !standby.current) {
			try { standby.current = createWorker(); } catch { /* full-DOM fallback below */ }
		} else if (!loading && !enabled) {
			standby.current?.terminate();
			standby.current = undefined;
		}
	}, [loading, enabled]);
	useEffect(() => () => { standby.current?.terminate(); standby.current = undefined; }, []);
	const [prepared, setPrepared] = useState<{ messages: readonly LhViewMessage[]; index?: FindHistory }>();
	useEffect(() => {
		if (!enabled) { setPrepared(undefined); return; }
		const rows: LessonRow[] = [];
		for (const message of messages) {
			const parts = lessonFindParts(message);
			if (!parts) { standby.current?.terminate(); standby.current = undefined; setPrepared({ messages }); return; }
			rows.push({ id: message.id, parts });
		}
		let worker: Worker | undefined;
		let closed = false;
		const dispose = () => { closed = true; worker?.terminate(); window.clearTimeout(timeout); };
		const finish = (index?: FindHistory) => {
			if (closed) return;
			dispose();
			setPrepared({ messages, index });
		};
		const timeout = window.setTimeout(() => finish(), 1500);
		try {
			worker = standby.current ?? createWorker();
			standby.current = undefined;
			worker.onmessage = ({ data }) => finish(data ?? undefined);
			worker.onerror = worker.onmessageerror = () => finish();
			worker.postMessage(rows);
		} catch { finish(); }
		return dispose;
	}, [enabled, messages]);
	const current = enabled && prepared?.messages === messages;
	return { index: current ? prepared.index : undefined, preparing: enabled && !current };
}
