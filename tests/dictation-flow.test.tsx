import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { _resetAudioGraphForTests, finishDictation, useDictation, useDictationTarget, type Dictation } from "../components/dictation.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { useDictationLanguage } from "../components/dictation-preference.ts";
import { isDictationActive, useDictationActive } from "../components/dictation-state.ts";
import type { UserSettings } from "../src/core/index.ts";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}

class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	sent: unknown[] = [];
	constructor(readonly url: string, readonly protocols: string[]) { super(); Socket.all.push(this); }
	get language() { return new URL(this.url).searchParams.get("language"); }
	send(data: unknown) { this.sent.push(data); }
	close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end(code = 1000) { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code })); }
	final(text: string) {
		this.dispatchEvent(Object.assign(new Event("message"), {
			data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text }] } }),
		}));
	}
}

class AudioGraph {
	static sourceDisconnects = 0;
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() {
		return { connect() {}, disconnect() { AudioGraph.sourceDisconnects++; } };
	}
}
class Worklet {
	static current: Worklet;
	autoFlush = true;
	flushes = 0;
	disconnects = 0;
	constructor() { Worklet.current = this; }
	port = {
		onmessage: null as ((event: { data: unknown }) => void) | null,
		postMessage: (message: { type: string }) => {
			if (message.type === "flush") {
				this.flushes++;
				if (this.autoFlush) this.acknowledgeFlush();
			}
		},
	};
	acknowledgeFlush() {
		this.audio(new Int16Array([9]));
		this.port.onmessage?.({ data: { type: "flushed" } });
	}
	audio(buffer: Int16Array) { this.port.onmessage?.({ data: { type: "audio", buffer } }); }
	connect() {}
	disconnect() { this.disconnects++; }
}

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function fixture(language: "pl" | "en" = "pl", delayedRead?: Promise<Response>) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = {
		record: { version: 1, dictation: { language } } as UserSettings,
		nextRead: undefined as Promise<Response> | undefined,
		nextWrite: undefined as Promise<Response> | undefined,
		nextMic: undefined as Promise<{ getTracks: () => { stop: () => void }[] }> | undefined,
		readFails: false,
		deepgramReady: true,
		readCacheModes: [] as RequestCache[],
		batch: deferred<Response>(),
		uploads: [] as { url: string; init: RequestInit }[],
		reads: 0,
		active: false,
		captures: 0,
		stops: 0,
		appends: [] as string[],
		claimed: undefined as ((text: string) => void) | undefined,
	};
	let initialRead = delayedRead;
	if (initialRead) void initialRead.then(() => { initialRead = undefined; });
	Socket.all = [];
	AudioGraph.sourceDisconnects = 0;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => {
			state.captures++;
			if (state.nextMic) return state.nextMic;
			return { getTracks: () => [{ stop() { state.stops++; } }] };
		} } },
		WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/stt/token") return Response.json({ token: "test-token" });
			if (url === "/api/stt/local") return Response.json({ model: { state: "ready" } });
			if (url === "/api/keys") return Response.json({ keys: [{ id: "OPENAI_API_KEY", present: true }, { id: "GROQ_API_KEY", present: true }] });
			if (url.startsWith("/api/stt/transcribe/")) {
				state.uploads.push({ url, init: init! });
				return state.batch.promise;
			}
			if (url === "/api/settings") {
				state.reads++;
				if (init?.cache) state.readCacheModes.push(init.cache);
				if (initialRead) return initialRead.then(response => response.clone());
				if (state.nextRead) { const response = state.nextRead; state.nextRead = undefined; return response; }
				return state.readFails ? Response.json({}, { status: 500 }) : Response.json({ settings: state.record, dictationEngine: state.record.dictation?.engine ?? (state.deepgramReady ? "deepgram" : null) });
			}
			assert.equal(url, "/api/settings/dictation");
			assert.equal(init?.method, "PUT");
			if (state.nextWrite) { const response = state.nextWrite; state.nextWrite = undefined; return response; }
			state.record = { ...state.record, dictation: JSON.parse(init.body as string) };
			return Response.json({ settings: state.record });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	let latest!: Dictation;
	let setting!: ReturnType<typeof useDictationLanguage>;
	function Harness() {
		const claimed = state.claimed;
		useDictationTarget(React.useCallback((text: string) => claimed?.(text), [claimed]), !!claimed);
		latest = useDictation({ append: (text) => state.appends.push(text) });
		setting = useDictationLanguage();
		state.active = useDictationActive();
		return null;
	}
	let root = createRoot(document.getElementById("root")!);
	let firstMount = true;
	const mount = async () => {
		await act(async () => { root.render(<Harness />); });
		// Each fixture is a new server record. Explicitly invalidate a prior
		// fixture's window-lifetime cache, but do not refetch on remounts.
		if (firstMount && setting.language !== undefined) {
			await act(async () => { notifySettingsSaved("dictation"); });
		}
		firstMount = false;
	};
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return {
		state,
		get dictation() { return latest; },
		get setting() { return setting; },
		mount,
		unmount: () => dispose!(),
		remount: async () => {
			await dispose!();
			root = createRoot(document.getElementById("root")!);
			await mount();
		},
	};
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

for (const engine of ["parakeet", "custom", "openai", "groq"] as const) {
	test(`${engine}: one batch, drained tail, immutable engine and original destination`, async () => {
		const f = await fixture();
		f.state.record.dictation = { engine, language: "pl", customBaseUrl: "http://localhost:8000/v1", customModel: "speech" };
		await f.mount();
		const texts: string[] = [];
		await act(async () => { f.dictation.toggleFor({ id: "side:test", append: text => { texts.push(text); } }); });
		assert.equal(f.dictation.phase, "recording");
		assert.equal(Socket.all.length, 0);
		Worklet.current.audio(new Int16Array([1, -2, 3]));
		assert.equal(f.state.uploads.length, 0);
		let done!: Promise<void>;
		await act(async () => { done = f.dictation.finishFor("side:test"); });
		assert.equal(f.dictation.phase, "stopping");
		assert.equal(f.state.stops, 1);
		const { url, init } = f.state.uploads[0]!;
		assert.equal(url, `/api/stt/transcribe/${engine}`);
		assert.deepEqual([...new Int16Array((init.body as Uint8Array).buffer)], [1, -2, 3, 9]);
		assert.equal(JSON.parse(decodeURIComponent(new Headers(init.headers).get("x-dictation-config")!)).engine, engine);
		assert.deepEqual(texts, []);
		await act(async () => { f.state.batch.resolve(Response.json({ text: "Final clip" })); await done; });
		assert.deepEqual(texts, ["Final clip"]);
		assert.equal(f.dictation.phase, "idle");
		assert.equal(f.state.uploads.length, 1);
	});
}

test("stop flushes the live source before stopping the mic and finishes after the drained tail", async () => {
	const f = await fixture(); await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("opening words"); });
	Worklet.current.autoFlush = false;
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping");
	assert.equal(Worklet.current.flushes, 1);
	assert.equal(f.state.stops, 0, "the microphone stays live until the worklet drains");
	assert.equal(AudioGraph.sourceDisconnects, 0, "the source disconnects only after the flush");
	assert.equal(socket.sent.includes(JSON.stringify({ type: "CloseStream" })), false);
	await act(async () => { Worklet.current.acknowledgeFlush(); });
	assert.equal(f.state.stops, 1);
	assert.equal(AudioGraph.sourceDisconnects, 1);
	assert.equal(Worklet.current.disconnects, 1);
	assert.equal(socket.sent.at(-1), JSON.stringify({ type: "CloseStream" }));
	await act(async () => { socket.final("tail words"); socket.end(); });
	assert.deepEqual(f.state.appends, ["opening words tail words"]);
	assert.equal(f.dictation.error, null);
	assert.equal(f.dictation.phase, "idle");
});

test("at exactly one second without an ACK, finish salvages Deepgram speech but reports a possibly missing tail", async (t) => {
	const f = await fixture(); await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("already finalized"); });
	Worklet.current.autoFlush = false;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	try {
		let finished!: Promise<void>;
		await act(async () => {
			finished = assert.rejects(f.dictation.finish(), /Audio capture did not finish/);
		});
		assert.equal(f.dictation.phase, "stopping");
		await act(async () => { t.mock.timers.tick(999); });
		assert.equal(f.state.stops, 0);
		assert.ok(!socket.sent.includes(JSON.stringify({ type: "CloseStream" })));
		await act(async () => { t.mock.timers.tick(1); });
		assert.equal(f.state.stops, 1);
		assert.equal(AudioGraph.sourceDisconnects, 1);
		assert.equal(Worklet.current.disconnects, 1);
		assert.equal(socket.readyState, Socket.OPEN);
		assert.equal(socket.sent.at(-1), JSON.stringify({ type: "CloseStream" }));
		await act(async () => { Worklet.current.acknowledgeFlush(); });
		assert.equal(socket.sent.filter(value => value === JSON.stringify({ type: "CloseStream" })).length, 1);
		assert.equal(Worklet.current.disconnects, 1);
		await act(async () => { socket.final("provider tail"); socket.end(); await finished; });
		assert.deepEqual(f.state.appends, ["already finalized provider tail"]);
		assert.match(f.dictation.error!, /Audio capture did not finish/);
		assert.equal(f.dictation.phase, "idle");
	} finally {
		t.mock.timers.reset();
	}
});

test("failed flush post transcribes already-buffered batch audio once and reports incomplete capture", async () => {
	const f = await fixture(); f.state.record.dictation = { engine: "parakeet" }; await f.mount();
	await act(async () => { f.dictation.toggle(); });
	Worklet.current.audio(new Int16Array([4, -5, 6]));
	Worklet.current.port.postMessage = () => { throw new Error("fixture port unavailable"); };
	let finished!: Promise<void>;
	await act(async () => { finished = assert.rejects(f.dictation.finish(), /Audio capture did not finish/); });
	assert.equal(f.state.stops, 1);
	assert.equal(AudioGraph.sourceDisconnects, 1);
	assert.equal(Worklet.current.disconnects, 1);
	assert.equal(f.state.uploads.length, 1);
	assert.equal(f.state.uploads[0]!.url, "/api/stt/transcribe/parakeet");
	assert.deepEqual([...new Int16Array((f.state.uploads[0]!.init.body as Uint8Array).buffer)], [4, -5, 6]);
	await act(async () => { Worklet.current.acknowledgeFlush(); });
	await act(async () => { f.state.batch.resolve(Response.json({ text: "salvaged speech" })); await finished; });
	assert.equal(f.state.uploads.length, 1);
	assert.deepEqual(f.state.appends, ["salvaged speech"]);
	assert.match(f.dictation.error!, /Audio capture did not finish/);
	assert.equal(f.dictation.phase, "idle");
});

test("cancel during a pending flush discards buffered speech and cancels the session", async (t) => {
	const f = await fixture(); await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("discard me"); });
	Worklet.current.autoFlush = false;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping");
	await act(async () => { f.dictation.cancel(); t.mock.timers.tick(1000); });
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.state.stops, 1);
	assert.equal(AudioGraph.sourceDisconnects, 1);
	assert.equal(Worklet.current.disconnects, 1);
	assert.equal(socket.readyState, 3);
	assert.equal(socket.sent.includes(JSON.stringify({ type: "CloseStream" })), false);
	await act(async () => { Worklet.current.acknowledgeFlush(); socket.final("late words"); });
	assert.deepEqual(f.state.appends, []);
	assert.equal(f.dictation.error, null);
});

test("cancel during batch transcription aborts the upload and ignores late text", async () => {
	const f = await fixture(); f.state.record.dictation = { engine: "parakeet" }; await f.mount();
	await act(async () => { f.dictation.toggle(); });
	Worklet.current.audio(new Int16Array([1]));
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.state.uploads.length, 1);
	await act(async () => { f.dictation.cancel(); });
	assert.equal(f.state.uploads[0]!.init.signal?.aborted, true);
	await act(async () => { f.state.batch.resolve(Response.json({ text: "late" })); });
	assert.deepEqual(f.state.appends, []);
	assert.equal(f.dictation.phase, "idle");
});

test("failed batch is visible, not a successful empty transcript", async () => {
	const f = await fixture(); f.state.record.dictation = { engine: "parakeet" }; await f.mount();
	await act(async () => { f.dictation.toggle(); });
	Worklet.current.audio(new Int16Array([1]));
	let finished!: Promise<void>;
	await act(async () => { finished = assert.rejects(f.dictation.finish(), /Transcription failed/); });
	await act(async () => { f.state.batch.resolve(Response.json({ message: "Transcription failed" }, { status: 502 })); await finished; });
	assert.equal(f.dictation.error, "Transcription failed");
	assert.deepEqual(f.state.appends, []);
});

test("terminal Deepgram failure appends all finalized words and rejects finish", async () => {
	const f = await fixture(); await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const first = Socket.all[0]!;
	await act(async () => { first.open(); first.final("already finalized"); first.end(1006); });
	const second = Socket.all[1]!;
	await act(async () => { second.open(); second.final("more words"); });
	let done!: Promise<void>;
	await act(async () => { done = assert.rejects(f.dictation.finish(), /Deepgram connection lost/); });
	await act(async () => { second.end(1006); await done; });
	assert.deepEqual(f.state.appends, ["already finalized more words"]);
	assert.match(f.dictation.error!, /Deepgram connection lost/);
	assert.equal(f.dictation.phase, "idle");
});

test("recording rechecks routing without a window-local settings signal", async () => {
	const f = await fixture(); await f.mount();
	assert.equal(f.setting.selectedEngine, "deepgram");
	const reads = f.state.reads;
	f.state.record.dictation = { engine: "parakeet", language: "pl" };
	await act(async () => { f.dictation.toggle(); });
	assert.ok(f.state.reads > reads);
	assert.equal(f.state.readCacheModes.at(-1), "no-store");
	assert.equal(Socket.all.length, 0, "no audio sent to previously selected Deepgram");
	assert.equal(f.dictation.phase, "recording");
	Worklet.current.audio(new Int16Array([1]));
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.state.uploads[0]?.url, "/api/stt/transcribe/parakeet");
	await act(async () => { f.state.batch.resolve(Response.json({ text: "local speech" })); });
	assert.deepEqual(f.state.appends, ["local speech"]);
});

test("removing a legacy Deepgram key in another window leaves no engine selected", async () => {
	const f = await fixture(); await f.mount();
	assert.equal(f.setting.selectedEngine, "deepgram");
	f.state.deepgramReady = false;
	await act(async () => { f.dictation.toggle(); });
	assert.equal(f.state.captures, 0);
	assert.equal(Socket.all.length, 0);
	assert.match(f.dictation.error!, /Choose a dictation engine/);
	assert.equal(f.dictation.setupRow, "dictation");
});

test("no engine chosen and no Deepgram key cannot open a mic or socket", async () => {
	const f = await fixture(); f.state.deepgramReady = false; await f.mount();
	await act(async () => { f.dictation.toggle(); });
	assert.equal(f.state.captures, 0);
	assert.equal(Socket.all.length, 0);
	assert.match(f.dictation.error!, /Choose a dictation engine/);
	assert.equal(f.dictation.setupRow, "dictation");
});

test("side recording has a fixed destination, and main finish never waits for or stops it", async () => {
	const f = await fixture(); await f.mount();
	const side: string[] = []; const other: string[] = [];
	await act(async () => { f.dictation.toggleFor({ id: "side:first", append: (text) => { side.push(text); } }); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("Side words"); });
	assert.equal(f.dictation.destinationId, "side:first");
	await act(async () => { await finishDictation(); await f.dictation.finishFor("side:another"); });
	assert.equal(f.dictation.phase, "recording");
	assert.deepEqual(side, []);
	// A shortcut at another focused input stops the current run, not a second capture.
	await act(async () => { f.dictation.toggleFor({ id: "side:another", append: (text) => { other.push(text); } }); });
	assert.equal(f.dictation.phase, "stopping"); assert.equal(f.state.captures, 1);
	await act(async () => { socket.final("final tail"); socket.end(); });
	assert.deepEqual(side, ["Side words final tail"]); assert.deepEqual(other, []); assert.deepEqual(f.state.appends, []);
});

test("side finish waits for final speech and flushes once into its original saved draft", async () => {
	const f = await fixture(); await f.mount(); const side: string[] = [];
	await act(async () => { f.dictation.toggleFor({ id: "side:thread", append: (text) => { side.push(text); } }); });
	const socket = Socket.all[0]!; await act(async () => { socket.open(); socket.final("Closing"); });
	let finished = false; let done!: Promise<void>;
	await act(async () => { done = f.dictation.finishFor("side:thread").then(() => { finished = true; }); });
	assert.equal(finished, false); assert.deepEqual(side, []);
	await act(async () => { socket.final("words"); socket.end(); await done; });
	assert.equal(finished, true); assert.deepEqual(side, ["Closing words"]);
	await act(async () => { await f.dictation.finishFor("side:thread"); });
	assert.deepEqual(side, ["Closing words"]);
});

test("closing side recording during microphone setup cannot leave a late live capture", async () => {
	const f = await fixture(); const mic = deferred<{ getTracks: () => { stop: () => void }[] }>();
	f.state.nextMic = mic.promise; await f.mount();
	await act(async () => { f.dictation.toggleFor({ id: "side:connecting", append: (text) => { f.state.appends.push(text); } }); });
	assert.equal(f.dictation.phase, "connecting");
	await act(async () => { await f.dictation.finishFor("side:connecting"); });
	assert.equal(f.dictation.phase, "idle");
	await act(async () => { mic.resolve({ getTracks: () => [{ stop() { f.state.stops++; } }] }); });
	assert.equal(f.state.stops, 1); assert.equal(Socket.all.length, 0); assert.deepEqual(f.state.appends, []);
});

test("main recording retains its starting question field when later focus/claims change", async () => {
	const f = await fixture(); const first: string[] = []; const later: string[] = [];
	f.state.claimed = (text) => first.push(text); await f.mount();
	await act(async () => { f.dictation.toggle(); }); const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("Main reasoning"); });
	f.state.claimed = (text) => later.push(text); await f.mount();
	await act(async () => { socket.end(); });
	assert.deepEqual(first, ["Main reasoning"]); assert.deepEqual(later, []); assert.deepEqual(f.state.appends, []);
});

test("waits for the saved language; reconnect preserves it and finals still flush exactly once", async () => {
	const read = deferred<Response>();
	const f = await fixture("pl", read.promise);
	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	assert.equal(f.dictation.phase, "connecting");
	assert.equal(f.state.active, true, "the settings row locks while connecting");
	assert.equal(f.state.captures, 0, "does not open a desktop microphone before routing/settings resolve");
	assert.equal(Socket.all.length, 0, "must not open a default-English socket before settings arrive");
	await act(async () => { read.resolve(Response.json({ settings: f.state.record })); });
	const first = Socket.all[0]!;
	assert.equal(first.language, "pl");
	await act(async () => { first.open(); first.final("Cześć"); });
	assert.deepEqual(f.state.appends, []);
	// A preference refresh during capture affects the next run only.
	f.state.record.dictation = { language: "multi" };
	await act(async () => { notifySettingsSaved("dictation"); });
	await act(async () => { first.end(1006); });
	const second = Socket.all[1]!;
	assert.equal(second.language, "pl");
	assert.deepEqual(second.protocols, ["bearer", "test-token"]);
	await act(async () => { second.open(); second.final("świecie"); });
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping");
	assert.equal(f.state.active, true, "the settings row remains locked while stopping");
	assert.equal(second.sent.at(-1), JSON.stringify({ type: "CloseStream" }));
	await act(async () => { second.end(); });
	assert.deepEqual(f.state.appends, ["Cześć świecie"]);
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.state.active, false);
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all[2]!.language, "multi");
});

test("a failed save keeps the previous language, including a shortcut pressed while saving", async () => {
	const f = await fixture();
	await f.mount();
	const write = deferred<Response>();
	f.state.nextWrite = write.promise;
	let saved!: Promise<boolean>;
	await act(async () => { saved = f.setting.save("multi"); });
	assert.equal(f.setting.saving, true);
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all.length, 0, "socket waits for in-flight language save");
	await act(async () => { write.resolve(Response.json({}, { status: 500 })); await saved; });
	assert.equal(await saved, false);
	assert.equal(f.setting.language, "pl");
	assert.match(f.setting.error!, /Could not save/);
	assert.equal(Socket.all[0]!.language, "pl");
});

test("confirmed choices stay cached across navigation; failed explicit refreshes block capture and stop mic tracks", async () => {
	const f = await fixture();
	await f.mount();
	await act(async () => { assert.equal(await f.setting.save("multi"), true); });
	const reads = f.state.reads;
	f.state.readFails = true;
	await f.remount();
	assert.equal(f.setting.language, "multi");
	assert.equal(f.state.reads, reads, "navigation must not reread a confirmed preference");
	await act(async () => { notifySettingsSaved("dictation"); });
	await act(async () => { f.dictation.toggle(); });
	assert.match(f.dictation.error!, /Could not load/);
	assert.equal(f.state.stops, f.state.captures, "any acquired mic track stops immediately when language refresh fails");
	assert.equal(Socket.all.length, 0);
	f.state.readFails = false;
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all[0]!.language, "multi");
});

test("a shortcut waits for a language save made by the separate settings control", async () => {
	const f = await fixture();
	await f.mount();
	const write = deferred<Response>();
	f.state.nextWrite = write.promise;
	let saved!: Promise<boolean>;
	await act(async () => { saved = f.setting.save("multi"); });
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all.length, 0);
	f.state.record.dictation = { language: "multi" };
	await act(async () => { write.resolve(Response.json({ settings: f.state.record })); await saved; });
	assert.equal(Socket.all[0]!.language, "multi");
});

test("a saved-language refresh gates socket creation even when an older choice is cached", async () => {
	const f = await fixture();
	await f.mount();
	const read = deferred<Response>();
	f.state.nextRead = read.promise;
	f.state.record.dictation = { language: "multi" };
	await act(async () => { notifySettingsSaved("dictation"); });
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all.length, 0);
	await act(async () => { read.resolve(Response.json({ settings: f.state.record })); });
	assert.equal(Socket.all[0]!.language, "multi");
});

test("a stale settings refresh cannot overwrite a newer confirmed choice", async () => {
	const f = await fixture();
	await f.mount();
	const read = deferred<Response>();
	f.state.nextRead = read.promise;
	await act(async () => { notifySettingsSaved("dictation"); });
	await act(async () => { await f.setting.save("multi"); });
	await act(async () => { read.resolve(Response.json({ settings: { version: 1, dictation: { language: "pl" } } })); });
	assert.equal(f.setting.language, "multi");
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all[0]!.language, "multi");
});

test("cancel while settings load stops acquired microphone tracks and never opens a socket later", async () => {
	const read = deferred<Response>();
	const f = await fixture("pl", read.promise);
	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	await act(async () => { f.dictation.cancel(); });
	await act(async () => { read.resolve(Response.json({ settings: f.state.record })); });
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.state.stops, f.state.captures);
	assert.equal(Socket.all.length, 0);
});

test("reopening settings during a save shares its busy state and rejects a competing selection", async () => {
	const f = await fixture();
	await f.mount();
	const write = deferred<Response>();
	f.state.nextWrite = write.promise;
	let first!: Promise<boolean>;
	await act(async () => { first = f.setting.save("multi"); });
	await f.remount();
	assert.equal(f.setting.saving, true);
	assert.equal(await f.setting.save("en"), false, "a different selection cannot inherit another write's success");
	f.state.record.dictation = { language: "multi" };
	await act(async () => { write.resolve(Response.json({ settings: f.state.record })); await first; });
	assert.equal(f.setting.saving, false);
	assert.equal(f.setting.language, "multi");
});

test("even after a confirmed save, recording fails closed if routing confirmation fails", async () => {
	const f = await fixture();
	await f.mount();
	f.state.readFails = true;
	await act(async () => { assert.equal(await f.setting.save("multi"), true); });
	assert.equal(f.state.record.dictation?.language, "multi");
	await act(async () => { f.dictation.toggle(); });
	assert.equal(Socket.all.length, 0);
	assert.equal(f.state.captures, 0);
	assert.match(f.dictation.error!, /Could not load/);
});

test("unmount during a pending language read stops mic tracks and prevents orphaned capture", async () => {
	const read = deferred<Response>();
	const f = await fixture("pl", read.promise);
	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	await f.unmount();
	await act(async () => { read.resolve(Response.json({ settings: f.state.record })); });
	assert.equal(f.state.stops, f.state.captures);
	assert.equal(Socket.all.length, 0);
	assert.equal(isDictationActive(), false);
});

test("unmount during recording stops resources and discards the departing page's buffered text", async () => {
	const f = await fixture();
	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); socket.final("do not append into another page"); });
	await f.unmount();
	assert.equal(f.state.stops, 1);
	assert.equal(socket.readyState, 3);
	assert.equal(isDictationActive(), false);
	assert.deepEqual(f.state.appends, []);
	await act(async () => { socket.final("late event"); socket.end(1006); });
	assert.equal(Socket.all.length, 1);
	assert.deepEqual(f.state.appends, []);
});

test("microphone permission resolving after unmount immediately stops the late stream", async () => {
	const f = await fixture();
	await f.mount();
	const mic = deferred<{ getTracks: () => { stop: () => void }[] }>();
	f.state.nextMic = mic.promise;
	await act(async () => { f.dictation.toggle(); });
	assert.equal(f.state.captures, 1);
	await f.unmount();
	await act(async () => { mic.resolve({ getTracks: () => [{ stop() { f.state.stops++; } }] }); });
	assert.equal(f.state.stops, 1);
	assert.equal(Socket.all.length, 0);
	assert.equal(isDictationActive(), false);
});

test("BUG-3 iOS PWA: unlocks suspended AudioContext synchronously on tap, falls back to ScriptProcessor when worklet fails, and flushes queued audio when stopped while connecting", async () => {
	_resetAudioGraphForTests();
	const f = await fixture("en");
	let resumeCalls = 0;
	let scriptProcessorCreated = 0;
	const audioHook: { onProcess?: (e: { inputBuffer: { getChannelData: () => Float32Array } }) => void } = {};

	class SuspendedIosAudioContext {
		state: "suspended" | "running" = "suspended";
		sampleRate = 48_000;
		destination = {};
		audioWorklet = { addModule: async () => { throw new Error("worklet blocked"); } };
		async resume() {
			resumeCalls++;
			this.state = "running";
		}
		createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
		createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
		createScriptProcessor() {
			scriptProcessorCreated++;
			const node = {
				set onaudioprocess(fn: typeof audioHook.onProcess) { audioHook.onProcess = fn; },
				get onaudioprocess() { return audioHook.onProcess; },
				connect() {},
				disconnect() {},
			};
			return node;
		}
	}
	Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: SuspendedIosAudioContext });

	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	assert.ok(resumeCalls >= 1, "AudioContext.resume() must be called inside start()");
	assert.equal(scriptProcessorCreated, 1, "must fall back to ScriptProcessorNode when AudioWorklet fails");
	const socket = Socket.all[0]!;
	assert.equal(socket.readyState, Socket.CONNECTING);

	// Emit 48kHz audio while still CONNECTING (classic mobile Wi-Fi/LTE latency)
	audioHook.onProcess?.({ inputBuffer: { getChannelData: () => new Float32Array(6144).fill(0.3) } });

	// Stop while socket is still CONNECTING: must NOT discard queued speech!
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping", "must wait for CONNECTING socket to flush queued frames instead of dropping them");

	// Socket finishes opening -> flushes PCM + sends Finalize + CloseStream
	await act(async () => { socket.open(); });
	assert.ok(socket.sent.some((item) => item instanceof Int16Array || item instanceof ArrayBuffer), "queued PCM frames must flush on open");
	assert.equal(socket.sent.at(-2), JSON.stringify({ type: "Finalize" }));
	assert.equal(socket.sent.at(-1), JSON.stringify({ type: "CloseStream" }));

	// Even if Deepgram only sends an interim result before closing, fallback commits it instead of leaving an empty composer
	await act(async () => {
		socket.dispatchEvent(Object.assign(new Event("message"), {
			data: JSON.stringify({ type: "Results", is_final: false, channel: { alternatives: [{ transcript: "Проверка диктовки" }] } }),
		}));
		socket.end(1000);
	});
	assert.deepEqual(f.state.appends, ["Проверка диктовки"]);
	assert.equal(f.dictation.phase, "idle");
	_resetAudioGraphForTests();
});

test("iOS PWA: initiates getUserMedia synchronously inside the tap gesture before any async await", async () => {
	_resetAudioGraphForTests();
	const f = await fixture("en");
	Object.defineProperty(globalThis.navigator, "userAgent", {
		configurable: true,
		value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
	});
	await f.mount();
	// Call toggle() directly WITHOUT awaiting — captures MUST already be 1 synchronously on the same turn!
	await act(async () => {
		f.dictation.toggle();
		assert.equal(f.state.captures, 1, "getUserMedia must fire synchronously inside user tap gesture");
	});
	_resetAudioGraphForTests();
});

test("iOS PWA: recovers from stuck 'interrupted' AudioContext by closing/discarding and constructing a fresh one", async () => {
	_resetAudioGraphForTests();
	const f = await fixture("en");
	let instances = 0;
	let closedFirst = 0;
	let addModuleCalls = 0;

	class InterruptedThenFreshAudioContext {
		id: number;
		state: "interrupted" | "running" | "closed";
		sampleRate = 48_000;
		destination = {};
		audioWorklet = {
			addModule: async () => { addModuleCalls++; },
		};
		constructor() {
			this.id = ++instances;
			// First context simulates an iOS PWA context stuck in "interrupted" after background/call.
			this.state = this.id === 1 ? "interrupted" : "running";
		}
		async resume() {
			if (this.id === 1) throw new Error("AudioContext interrupted");
			this.state = "running";
		}
		async close() {
			if (this.id === 1) closedFirst++;
			this.state = "closed";
		}
		createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
	}
	Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: InterruptedThenFreshAudioContext });

	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	assert.equal(instances, 2, "must discard broken interrupted AudioContext and create a fresh one");
	assert.equal(closedFirst, 1, "broken context must be closed");
	assert.equal(addModuleCalls, 1, "worklet module loads on the fresh running context");
	assert.equal(f.dictation.error, null);
	assert.equal(Socket.all.length, 1);
	_resetAudioGraphForTests();
});

test("iOS PWA: track.onended and visibilitychange background/resume tear down cleanly and refresh warm token", async () => {
	_resetAudioGraphForTests();
	const f = await fixture("en");
	let tokenMints = 0;
	const origFetch = globalThis.fetch;
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		if (String(url) === "/api/stt/token") {
			tokenMints++;
			return Response.json({ token: `token-${tokenMints}` });
		}
		return origFetch(url, init);
	}) as typeof fetch;

	const track: { stop: () => void; onended: (() => void) | null; onmute: (() => void) | null; onunmute: (() => void) | null } = {
		stop() { f.state.stops++; },
		onended: null,
		onmute: null,
		onunmute: null,
	};
	f.state.nextMic = Promise.resolve({ getTracks: () => [track] });
	await f.mount();
	const mintsAfterMount = tokenMints;

	// Start recording, speak a phrase, then OS reclaims the mic (track.onended).
	await act(async () => { f.dictation.toggle(); });
	const socket1 = Socket.all[0]!;
	await act(async () => { socket1.open(); socket1.final("Before call"); });
	assert.equal(f.dictation.phase, "recording");
	await act(async () => { track.onended?.(); });
	assert.equal(f.dictation.phase, "stopping", "track.onended transitions cleanly to stopping instead of wedging");
	await act(async () => { socket1.end(1000); });
	assert.equal(f.dictation.phase, "idle");
	assert.deepEqual(f.state.appends, ["Before call"]);

	// Start a second run, then background the PWA (visibilitychange -> hidden), then return (-> visible).
	f.state.nextMic = Promise.resolve({ getTracks: () => [{ stop() { f.state.stops++; } }] });
	await act(async () => { f.dictation.toggle(); });
	const socket2 = Socket.all[1]!;
	await act(async () => { socket2.open(); socket2.final("Before background"); });
	Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
	await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
	assert.equal(f.dictation.phase, "stopping", "backgrounding tears down active capture cleanly");
	await act(async () => { socket2.end(1000); });
	assert.equal(f.dictation.phase, "idle");

	const mintsBeforeResume = tokenMints;
	Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
	await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
	assert.ok(tokenMints > mintsBeforeResume && tokenMints > mintsAfterMount, "returning to foreground refreshes warm token");
	_resetAudioGraphForTests();
});

test("iOS PWA: falls back after a silent AudioWorklet and flushes the ScriptProcessor tail on stop", async (t) => {
	_resetAudioGraphForTests();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const f = await fixture("en");
	let scriptProcessorCreated = 0;
	let workletDisconnected = 0;
	const audioHook: { onProcess?: (e: { inputBuffer: { getChannelData: () => Float32Array } }) => void } = {};

	class StalledWorklet {
		port = { onmessage: null as ((e: MessageEvent) => void) | null, postMessage() {} };
		connect() {}
		disconnect() { workletDisconnected++; }
	}
	class StallAudioContext {
		state = "running";
		sampleRate = 48_000;
		destination = {};
		audioWorklet = { addModule: async () => {} };
		createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
		createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
		createScriptProcessor() {
			scriptProcessorCreated++;
			return {
				set onaudioprocess(fn: typeof audioHook.onProcess) { audioHook.onProcess = fn; },
				get onaudioprocess() { return audioHook.onProcess; },
				connect() {},
				disconnect() {},
			};
		}
	}
	Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: StallAudioContext });
	Object.defineProperty(globalThis, "AudioWorkletNode", { configurable: true, writable: true, value: StalledWorklet });

	await f.mount();
	await act(async () => { f.dictation.toggle(); });
	const socket = Socket.all[0]!;
	await act(async () => { socket.open(); });
	assert.equal(scriptProcessorCreated, 0, "worklet is tried first");

	// Advance past worklet stall timeout without any worklet port messages arriving.
	await act(async () => { t.mock.timers.tick(1500); });
	assert.equal(workletDisconnected, 1, "stalled worklet is disconnected");
	assert.equal(scriptProcessorCreated, 1, "falls back seamlessly to ScriptProcessorNode");

	// Fallback delivers a full frame and retains the short tail until stop.
	audioHook.onProcess?.({ inputBuffer: { getChannelData: () => new Float32Array(6147).fill(0.25) } });
	assert.ok(socket.sent.at(-1) instanceof Int16Array, "fallback ScriptProcessor streams PCM frames");
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.state.stops, 1);
	assert.deepEqual(socket.sent.slice(-3), [
		new Int16Array([8192]), JSON.stringify({ type: "Finalize" }), JSON.stringify({ type: "CloseStream" }),
	]);
	await act(async () => { socket.final("fallback speech"); socket.end(); });
	assert.deepEqual(f.state.appends, ["fallback speech"]);
	assert.equal(f.dictation.error, null);
	assert.equal(f.dictation.phase, "idle");
	_resetAudioGraphForTests();
});
