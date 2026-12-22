import { code, type CodeHighlighterPlugin, type HighlightOptions, type HighlightResult } from "@streamdown/code";

type Callback = (result: HighlightResult) => void;
type Job = { key: string; options: HighlightOptions; callbacks: Set<Callback> };

// Native transcript only. Private HostMarkdown and plugin highlighting must
// not share a worker or cached source with this adapter.
export function transcriptCodePlugin(create: () => Worker): CodeHighlighterPlugin {
	const pending = new Map<number, Job>();
	const cache = new Map<string, HighlightResult>();
	let worker: Worker | undefined;
	let serial = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function stop() {
		clearTimeout(timer);
		worker?.terminate();
		worker = undefined;
		cache.clear();
		const jobs = [...pending.values()];
		pending.clear();
		for (const job of jobs) {
			const notify = (result: HighlightResult) => job.callbacks.forEach(callback => callback(result));
			const result = code.highlight(job.options, notify);
			if (result) notify(result);
		}
	}
	function resetTimer() {
		clearTimeout(timer);
		timer = setTimeout(stop, pending.size ? 10_000 : 60_000);
	}
	function start() {
		const instance = create();
		instance.onmessage = ({ data }: MessageEvent<{ id: number; result: HighlightResult }>) => {
			const job = pending.get(data.id);
			if (!job || instance !== worker) return;
			pending.delete(data.id);
			if (cache.size >= 32) cache.delete(cache.keys().next().value!);
			cache.set(job.key, data.result);
			resetTimer();
			job.callbacks.forEach(callback => callback(data.result));
		};
		instance.onerror = instance.onmessageerror = () => { if (instance === worker) stop(); };
		return instance;
	}
	return {
		...code,
		highlight(options, callback) {
			if (typeof Worker === "undefined" || options.themes.some(theme => typeof theme !== "string")) return code.highlight(options, callback);
			const key = JSON.stringify([options.language, options.themes, options.code]);
			const cached = cache.get(key);
			if (cached) return cached;
			for (const job of pending.values()) if (job.key === key) {
				if (callback) job.callbacks.add(callback);
				return null;
			}
			const id = ++serial;
			pending.set(id, { key, options, callbacks: new Set(callback ? [callback] : []) });
			try {
				worker ??= start();
				resetTimer();
				worker.postMessage({ id, options });
			} catch { stop(); }
			return null;
		},
	};
}

export const transcriptCode = transcriptCodePlugin(() => new Worker(new URL("./transcript-code.worker.ts", import.meta.url), { type: "module" }));
