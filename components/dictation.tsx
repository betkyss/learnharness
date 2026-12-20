"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MicIcon, SquareIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { createPcmResampler, type PcmResampler } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import { DICTATION_KEYLESS, DictationSetupError, DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "@/components/dictation-engines";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";

/** Shared recorder: one mic, a fixed destination, meter-only feedback, and
 * one deferred append. Engine sessions own transport and transcription, never
 * the input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";
export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

let recordingOwner: symbol | null = null;
let recordingTarget: ((text: string) => unknown) | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void; onHidden: () => void }>();
function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) { controller.toggle(); return; }
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
function handleVisibilityChange() {
	if (typeof document === "undefined") return;
	if (document.visibilityState === "hidden") {
		if (recordingOwner) controllers.get(recordingOwner)?.onHidden();
	} else if (document.visibilityState === "visible") {
		// Returning from background (iOS PWA switch/lock): refresh the warm Deepgram
		// token so stale tokens never drop the first second, and discard any interrupted AudioContext.
		warmDeepgram();
		if (sharedCtx) {
			const state = sharedCtx.state as string;
			if (state === "interrupted" || state === "closed") {
				discardAudioContext(sharedCtx);
			}
		}
	}
}
function registerController(id: symbol, controller: { primary: boolean; toggle: () => void; cancel: () => void; onHidden: () => void }) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		document.addEventListener("visibilitychange", handleVisibilityChange);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
		}
	};
}

/* Persistent capture graph (mitigation C, owner 2026-09-27): one
 * app-lifetime AudioContext + a module-load memo. Created under the
 * click gesture (autoplay policy, especially strict in iOS standalone PWA)
 * at the device's native hardware sample rate (e.g. 48kHz on iPhone) so
 * WebKit never mutes or stretches 16kHz captures; pcm-capture.js and the
 * ScriptProcessor fallback resample cleanly down to 16kHz linear16. */
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;

/** Timeout before treating an attached AudioWorklet with zero messages as stalled (iOS WebKit). */
const WORKLET_STALL_TIMEOUT_MS = 1200;
/** Grace period for transient track mute (e.g. notification ducking) before tearing down. */
const TRACK_MUTE_TIMEOUT_MS = 4000;

function audioContextCtor(): (typeof AudioContext) | undefined {
	if (typeof AudioContext !== "undefined") return AudioContext;
	return (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
}

function discardAudioContext(ctx: AudioContext | null): void {
	if (!ctx) return;
	if (sharedCtx === ctx) {
		sharedCtx = null;
		workletModule = null;
	}
	try {
		void ctx.close?.().catch?.(() => {});
	} catch {}
}

/** Create and kick-start the shared AudioContext synchronously inside a user
 *  gesture before any async awaits (required by iOS Safari / standalone PWA). */
function unlockAudioContext(): AudioContext | null {
	const Ctor = audioContextCtor();
	if (!Ctor) return null;
	const state = sharedCtx ? (sharedCtx.state as string) : "closed";
	if (!sharedCtx || state === "closed") {
		sharedCtx = new Ctor();
		workletModule = null;
	} else if (state !== "running") {
		try {
			const res = sharedCtx.resume?.();
			void Promise.resolve(res).catch(() => {});
		} catch {
			discardAudioContext(sharedCtx);
			sharedCtx = new Ctor();
			workletModule = null;
		}
	}
	return sharedCtx;
}

function loadWorkletModule(ctx: AudioContext): Promise<void> | null {
	if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== "function") {
		return null;
	}
	if (!workletModule) {
		workletModule = ctx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((e: unknown) => {
			workletModule = null; // failed load: retry next run or fall back to ScriptProcessor
			throw e;
		});
	}
	return workletModule;
}

/** Ensure we have a running AudioContext, recovering from iOS WebKit's stuck
 *  "interrupted" or "suspended" state by closing/discarding and rebuilding fresh. */
async function ensureRunningAudioGraph(): Promise<{ ctx: AudioContext; module: Promise<void> | null }> {
	let ctx = unlockAudioContext();
	if (!ctx) throw new Error("Audio capture is unavailable in this browser");
	if ((ctx.state as string) !== "running") {
		let running = false;
		try {
			await ctx.resume?.();
			running = (ctx.state as string) === "running";
		} catch {
			running = false;
		}
		if (!running) {
			discardAudioContext(ctx);
			ctx = unlockAudioContext();
			if (!ctx) throw new Error("Audio capture is unavailable in this browser");
			if ((ctx.state as string) !== "running") {
				try {
					await ctx.resume?.();
				} catch {}
			}
		}
	}
	if ((ctx.state as string) !== "running") {
		throw new Error("Microphone audio is paused by the browser. Tap Dictate again.");
	}
	return { ctx, module: loadWorkletModule(ctx) };
}

/** Reset persistent AudioContext cache (tests only). */
export function _resetAudioGraphForTests(): void {
	sharedCtx = null;
	workletModule = null;
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

let questionTarget: ((text: string) => void | Promise<void>) | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the same default destination as dictation. */
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}
let dictationFinisher: (() => Promise<void>) | null = null;
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}
export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}
export function usePluginQuestionDictationTarget(append: (text: string) => void | Promise<void>, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) {
				if (recordingTarget === append) cancelGlobalDictation();
				questionTarget = null;
			}
		};
	}, [append, claimed]);
}
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => { if (questionTarget === append) questionTarget = null; };
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination { id: string; append: (text: string) => void | Promise<void> }
export type Dictation = {
	phase: DictationPhase;
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** Settings destination for missing setup, not a transport failure. */
	setupRow?: string | null;
	levelRef: { current: number };
	active: boolean;
	toggle: () => void;
	stop: () => void;
	/** Wait for the final transcript to reach its original destination. */
	finish: () => Promise<void>;
	cancel: () => void;
	clearError: () => void;
};

export function useDictation({ append, destination = "primary", disabled = false }: {
	append: (text: string) => void;
	destination?: "primary" | "explicit";
	disabled?: boolean;
}): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhaseState(next); }, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRow, setSetupRow] = useState<string | null>(null);
	const levelRef = useRef(0);
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => { if (composerTarget === target) composerTarget = null; };
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const fallbackNodeRef = useRef<AudioNode | null>(null);
	const fallbackGainRef = useRef<AudioNode | null>(null);
	const fallbackResamplerRef = useRef<PcmResampler | null>(null);
	const workletStallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const muteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const workletDeliveredRef = useRef(false);
	const stopRef = useRef<() => void>(() => {});
	const flushRef = useRef<(() => void) | null>(null);
	const captureFailureRef = useRef<{ error: Error } | undefined>(undefined);
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	const selectedRef = useRef(selectedEngine);
	selectedRef.current = selectedEngine;
	// Warm only the selected streaming engine, not every mounted input.
	useEffect(() => { if (selectedEngine === "deepgram") warmDeepgram(); }, [selectedEngine]);
	useEffect(() => { if (phaseRef.current === "idle") { setError(null); setSetupRow(null); } }, [selectedEngine]);

	const stopMic = useCallback(() => {
		if (workletStallTimerRef.current) {
			clearTimeout(workletStallTimerRef.current);
			workletStallTimerRef.current = null;
		}
		if (muteTimerRef.current) {
			clearTimeout(muteTimerRef.current);
			muteTimerRef.current = null;
		}
		workletDeliveredRef.current = false;
		for (const track of streamRef.current?.getTracks() ?? []) {
			track.onended = null;
			track.onmute = null;
			track.onunmute = null;
			track.stop();
		}
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	const disconnectFallback = useCallback(() => {
		fallbackNodeRef.current?.disconnect();
		fallbackNodeRef.current = null;
		fallbackGainRef.current?.disconnect();
		fallbackGainRef.current = null;
		fallbackResamplerRef.current = null;
	}, []);

	const attachScriptProcessor = useCallback((ctx: AudioContext, source: MediaStreamAudioSourceNode, gen: number): boolean => {
		const createScript = (ctx as AudioContext & {
			createScriptProcessor?: (bufferSize: number, inputChannels: number, outputChannels: number) => ScriptProcessorNode;
		}).createScriptProcessor;
		if (typeof createScript !== "function") return false;
		const processor = createScript.call(ctx, 4096, 1, 1);
		const resampler = createPcmResampler(ctx.sampleRate || 48_000);
		fallbackNodeRef.current = processor;
		fallbackResamplerRef.current = resampler;
		processor.onaudioprocess = (event) => {
			if (gen !== genRef.current) return;
			const input = event.inputBuffer.getChannelData(0);
			const { rms, frames } = resampler.push(input);
			levelRef.current = rms;
			for (const frame of frames) sessionRef.current?.push(frame);
		};
		source.connect(processor);
		if (typeof ctx.createGain === "function") {
			const silentGain = ctx.createGain();
			silentGain.gain.value = 0;
			fallbackGainRef.current = silentGain;
			processor.connect(silentGain);
			silentGain.connect(ctx.destination);
		} else {
			processor.connect(ctx.destination);
		}
		return true;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure. */
	const cleanup = useCallback((text = "", failure?: { error: unknown }, warmNext = true) => {
		const endGen = ++genRef.current;
		const wasOwner = recordingOwner === owner;
		controllerRef.current?.abort(); controllerRef.current = null;
		sessionRef.current?.cancel(); sessionRef.current = null;
		flushRef.current?.(); flushRef.current = null;
		captureFailureRef.current = undefined;
		stopMic();
		if (workletRef.current?.port) workletRef.current.port.onmessage = null;
		workletRef.current?.disconnect(); workletRef.current = null;
		disconnectFallback();
		let appended: unknown;
		let deliveryFailure = appendPendingRef.current;
		if (deliveryFailure) failure = { error: new DOMException("Dictation transcript delivery canceled", "AbortError") };
		appendPendingRef.current = false;
		if (text && !deliveryFailure) {
			try { appended = (destinationRef.current?.append ?? appendRef.current)(text); }
			catch (error) { failure = { error }; deliveryFailure = true; }
		}
		const complete = (failed?: { error: unknown }) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = deliveryFailure && failed ? failed : null;
			if (failed) {
				if (failed.error instanceof DictationSetupError) setSetupRow(failed.error.row);
				setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
			}
			if (recordingOwner === owner) {
				recordingOwner = null; recordingTarget = null; setDictationActive(false);
			}
			setPhase("idle");
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error); else waiter.resolve();
			}
			if (warmNext && wasOwner && selectedRef.current === "deepgram") warmDeepgram();
		};
		if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
			appendPendingRef.current = true;
			setPhase("stopping");
			void Promise.resolve(appended).then(() => complete(failure), (error: unknown) => { deliveryFailure = true; complete({ error }); });
		} else complete(failure);
	}, [disconnectFallback, owner, setPhase, stopMic]);

	const stop = useCallback(() => {
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");
		const gen = genRef.current;
		const session = sessionRef.current;
		const worklet = workletRef.current;
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || (!worklet && !fallbackNodeRef.current)) { cleanup(); return; }
		if (!worklet) {
			stopMic();
			const tail = fallbackResamplerRef.current?.flush();
			if (tail && tail.length > 0) session.push(tail);
			disconnectFallback();
			session.finish();
			return;
		}
		// Drain the final short frame while the source is still live. If the
		// acknowledgement never arrives, finish with the audio already received.
		let finished = false;
		const finish = (incomplete = false) => {
			if (finished) return;
			finished = true;
			flushRef.current = null;
			if (gen !== genRef.current) return;
			// Keep the transcript but do not continue a pending send or navigation.
			if (incomplete) captureFailureRef.current = { error: new Error("Audio capture did not finish. Review the draft before continuing.") };
			stopMic();
			worklet.port.onmessage = null;
			worklet.disconnect();
			workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => finish(true), 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		try { worklet.port.postMessage({ type: "flush" }); }
		catch { clearTimeout(timer); finish(true); }
	}, [cleanup, disconnectFallback, setPhase, stopMic]);

	stopRef.current = stop;

	const onHidden = useCallback(() => {
		if (phaseRef.current === "recording") {
			stop();
		} else if (phaseRef.current === "connecting") {
			if (workletDeliveredRef.current || fallbackNodeRef.current) stop();
			else cleanup("", undefined, false);
		}
	}, [cleanup, stop]);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (disabledRef.current || phaseRef.current !== "idle") return;
		if (recordingOwner !== null && recordingOwner !== owner) { setError(DICTATION_ACTIVE_ELSEWHERE); return; }
		const target = destination ?? { id: "main", append: primary ? questionTarget ?? appendRef.current : (text: string) => appendRef.current(text) };
		destinationRef.current = target; setDestinationId(target.id);
		recordingOwner = owner; recordingTarget = target.append; setDictationActive(true);
		setError(null); setSetupRow(null); appendFailureRef.current = null;
		setPhase("connecting");
		const gen = ++genRef.current;
		const controller = new AbortController();
		controllerRef.current = controller;
		// Unlock/create the AudioContext synchronously inside the user tap gesture
		// BEFORE any awaits so iOS Safari / standalone PWA never loses user activation.
		try {
			unlockAudioContext();
		} catch {}
		// On iOS Safari / standalone PWA, getUserMedia must also be initiated
		// synchronously inside the user tap gesture (before any async await).
		// On desktop / non-iOS browsers, wait until confirmRecordingConfig() succeeds
		// so a removed key or failed settings read never opens the microphone.
		const ua = typeof navigator !== "undefined" ? navigator.userAgent ?? "" : "";
		const isIos = /iPhone|iPad|iPod/i.test(ua) || (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1);
		let micPromise: Promise<MediaStream> | null = null;
		if (isIos && selectedRef.current) {
			try {
				micPromise = navigator.mediaDevices.getUserMedia({
					audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
				});
			} catch (e) {
				if (gen !== genRef.current) return;
				cleanup("", { error: new Error(e instanceof Error ? e.message : "mic unavailable") });
				return;
			}
			// Immediately claim or dispose the resolved stream so canceling, unmounting,
			// or a config/session failure can never strand a live microphone track.
			void micPromise.then((resolved) => {
				if (gen !== genRef.current) {
					for (const track of resolved.getTracks()) track.stop();
				} else {
					streamRef.current = resolved;
				}
			}, () => {});
		}
		try {
			const config = await confirmRecordingConfig();
			if (gen !== genRef.current) return;
			if (!config) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
			const session = await startDictationSession(config, {
				ready: () => { if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording"); },
				limit: () => { if (gen === genRef.current) stop(); },
			}, controller.signal);
			if (gen !== genRef.current) { session.cancel(); return; }
			sessionRef.current = session;
			void session.result.then(text => {
				if (gen === genRef.current) cleanup(text, captureFailureRef.current);
			}, error => {
				if (gen === genRef.current) cleanup(error instanceof DictationTransportError ? error.transcript : "", { error });
			});
			if (!micPromise) {
				micPromise = navigator.mediaDevices.getUserMedia({
					audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
				});
				void micPromise.then((resolved) => {
					if (gen !== genRef.current) {
						for (const track of resolved.getTracks()) track.stop();
					} else {
						streamRef.current = resolved;
					}
				}, () => {});
			}
			const stream = await micPromise;
			if (gen !== genRef.current) return;
			streamRef.current = stream;

			// Attach live track lifecycle listeners (OS mic reclaim / calls / Siri / interruptions).
			for (const track of stream.getTracks()) {
				track.onended = () => {
					if (gen !== genRef.current) return;
					if (phaseRef.current === "recording" || phaseRef.current === "connecting") {
						stopRef.current();
					}
				};
				track.onmute = () => {
					if (gen !== genRef.current) return;
					if (muteTimerRef.current) clearTimeout(muteTimerRef.current);
					muteTimerRef.current = setTimeout(() => {
						muteTimerRef.current = null;
						if (gen !== genRef.current) return;
						if (phaseRef.current === "recording" || phaseRef.current === "connecting") {
							cleanup("", { error: new Error("Microphone was interrupted") });
						}
					}, TRACK_MUTE_TIMEOUT_MS);
				};
				track.onunmute = () => {
					if (gen !== genRef.current) return;
					if (muteTimerRef.current) {
						clearTimeout(muteTimerRef.current);
						muteTimerRef.current = null;
					}
					if (sharedCtx && (sharedCtx.state as string) !== "running") {
						void sharedCtx.resume?.().catch(() => {});
					}
				};
			}

			// Mitigation C + iOS "interrupted" AudioContext recovery.
			const { ctx, module } = await ensureRunningAudioGraph();
			if (gen !== genRef.current) return;
			let workletReady = false;
			if (module) {
				try {
					await module;
					workletReady = typeof AudioWorkletNode !== "undefined";
				} catch {
					workletReady = false;
				}
			}
			if (gen !== genRef.current) return;

			const source = ctx.createMediaStreamSource(stream);
			sourceRef.current = source;

			let attachedWorklet = false;
			if (workletReady) {
				try {
					const worklet = new AudioWorkletNode(ctx, "pcm-capture");
					workletRef.current = worklet;
					workletDeliveredRef.current = false;
					const fallbackFromWorklet = () => {
						if (gen !== genRef.current || workletDeliveredRef.current || sourceRef.current !== source) return;
						if (phaseRef.current !== "connecting" && phaseRef.current !== "recording") return;
						if (typeof (ctx as AudioContext & { createScriptProcessor?: unknown }).createScriptProcessor !== "function") return;
						if (workletStallTimerRef.current) {
							clearTimeout(workletStallTimerRef.current);
							workletStallTimerRef.current = null;
						}
						if (workletRef.current) {
							if (workletRef.current.port) workletRef.current.port.onmessage = null;
							workletRef.current.disconnect();
							workletRef.current = null;
						}
						attachScriptProcessor(ctx, source, gen);
					};
					worklet.onprocessorerror = fallbackFromWorklet;
					worklet.port.onmessage = (event) => {
						if (gen !== genRef.current) return;
						if (!workletDeliveredRef.current) {
							workletDeliveredRef.current = true;
							if (workletStallTimerRef.current) {
								clearTimeout(workletStallTimerRef.current);
								workletStallTimerRef.current = null;
							}
						}
						const msg = event.data as { type: string; rms?: number; buffer?: Int16Array | ArrayBuffer };
						if (msg.type === "flushed") flushRef.current?.();
						else if (msg.type === "level") levelRef.current = msg.rms ?? 0;
						else if (msg.type === "audio" && msg.buffer) session.push(msg.buffer instanceof Int16Array ? msg.buffer : new Int16Array(msg.buffer));
					};
					source.connect(worklet);
					worklet.connect(ctx.destination);
					attachedWorklet = true;
					// iOS WebKit stall guard: if worklet delivers zero callbacks within the
					// stall budget, fall back seamlessly to ScriptProcessorNode + resampler.
					workletStallTimerRef.current = setTimeout(fallbackFromWorklet, WORKLET_STALL_TIMEOUT_MS);
				} catch {
					workletRef.current = null;
					attachedWorklet = false;
				}
			}

			if (!attachedWorklet) {
				if (!attachScriptProcessor(ctx, source, gen)) {
					throw new Error("Audio capture is not supported in this browser");
				}
			}
			session.connect();
		} catch (error) {
			if (gen !== genRef.current) return;
			if (error instanceof DictationSetupError) {
				// The next click opens the engine chooser, just as a keyless
				// Deepgram recording previously opened the key row.
				cleanup("", { error }, false);
				return;
			}
			const message = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
				? "Microphone permission denied" : error instanceof Error ? error.message : "Dictation unavailable";
			cleanup("", { error: new Error(message) });
		}
	}, [attachScriptProcessor, confirmRecordingConfig, cleanup, owner, primary, setPhase, stop]);
	const cancel = useCallback(() => { if (phaseRef.current !== "idle") cleanup(); }, [cleanup]);
	const finishCurrent = useCallback((): Promise<void> => new Promise((resolve, reject) => {
		if (phaseRef.current === "idle") {
			if (appendFailureRef.current) reject(appendFailureRef.current.error); else resolve();
			return;
		}
		waitersRef.current.push({ resolve, reject });
		if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}), [stop]);
	const finishFor = useCallback((id: string) => destinationRef.current?.id === id ? finishCurrent() : Promise.resolve(), [finishCurrent]);
	const finish = useCallback(() => finishFor("main"), [finishFor]);
	useEffect(() => {
		if (!primary) return;
		dictationFinisher = finish;
		return () => { if (dictationFinisher === finish) dictationFinisher = null; };
	}, [finish, primary]);
	const toggleFor = useCallback((destination?: DictationDestination) => {
		if (phaseRef.current === "idle") void start(destination);
		else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}, [start, stop]);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);
	useEffect(() => () => cleanup("", undefined, false), [cleanup]);
	useEffect(() => registerController(owner, { primary, toggle, cancel, onHidden }), [owner, primary, toggle, cancel, onHidden]);

	return { phase, destinationId, toggleFor, finishFor, error, setupRow, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError: () => { setError(null); setSetupRow(null); } };
}

/** The meter is the only live recording feedback. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, setupRow } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => setLevels(ring => [...ring.slice(1), rmsToMeter(levelRef.current)]), METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useLayoutEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(1, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(fit); ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	if (!active) {
		return <Hint label={error ?? "Dictate"} action={error ? undefined : "toggle-dictation"} side="top">
			<button type="button" onClick={() => {
				if (row) { clearError(); openSettings("keys", row); } else toggle();
			}} disabled={disabled || blocked} aria-label={error ? `Dictation failed: ${error}` : "Dictate"}
				data-testid="dictation-toggle" data-dictation-error={error ? "" : undefined}
				className="flex h-7 max-md:h-9 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground">
				<MicIcon aria-hidden className="size-3.5 shrink-0" />
				<span className="lh-dictate-label max-w-full truncate">
					<span className={error ? "lh-dictate-error" : undefined}>{error ?? "Dictate"}</span>
					{error && <span className="lh-dictate-retry hidden">Dictate</span>}
				</span>
			</button>
		</Hint>;
	}
	return <div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
		<Hint label="Stop dictation (Esc)" side="top">
			<button type="button" onClick={toggle} disabled={phase === "stopping"} aria-label="Stop dictation" data-testid="dictation-toggle"
				className="lh-dictation-stop flex h-7 max-md:h-9 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
				{phase === "stopping" ? <BrailleSpinner label="Stopping dictation" className="h-3.5 text-current" /> : <>
					<MicIcon aria-hidden className="lh-dictation-stop-mic size-3.5" />
					<SquareIcon aria-hidden className="lh-dictation-stop-square hidden size-3.5" fill="currentColor" />
				</>}
				<span className="lh-dictation-stop-label">Stop</span>
			</button>
		</Hint>
		<span className="lh-dictation-recording-dot size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
		<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
			{levels.slice(-cellCount).map((v, i) => <span key={i} className="min-w-0 flex-1 rounded-full bg-foreground/40" style={{ height: `${2 + Math.round(v * 14)}px` }} />)}
		</div>
	</div>;
}

const INLINE_METER_CELLS = 10;

/** Minimalist inline recording indicator that replaces the text input INSIDE the
 *  mobile composer/thinking pill without adding any extra panel or height. */
export function InlineDictationIndicator({
	dictation,
	testId = "mobile-dictation-indicator",
}: {
	dictation: Pick<Dictation, "phase" | "active"> & { levelRef?: { current: number } };
	testId?: string;
}) {
	const { phase, levelRef, active } = dictation;
	const [levels, setLevels] = useState<number[]>(() => new Array(INLINE_METER_CELLS).fill(0));

	useEffect(() => {
		if (!active) return;
		setLevels(new Array(INLINE_METER_CELLS).fill(0));
		const id = setInterval(() => {
			setLevels((ring) => {
				const next = ring.slice(1);
				next.push(rmsToMeter(levelRef?.current ?? 0));
				return next;
			});
		}, METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);

	const statusText = phase === "connecting" ? "Connecting…" : phase === "stopping" ? "Finishing…" : "Recording…";
	return (
		<div
			data-testid={testId}
			className="flex h-11 min-w-0 flex-1 items-center gap-2.5 pl-2.5 pr-1 text-sm font-medium text-foreground"
		>
			<span className="size-2 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			<span role="status" className="sr-only">{statusText}</span>
			<div className="flex h-4 min-w-0 flex-1 items-center gap-[3px] max-w-24" aria-hidden>
				{levels.map((v, i) => (
					<span
						key={i}
						className="w-[2.5px] shrink-0 rounded-full bg-muted-foreground/70"
						style={{ height: `${3 + Math.round(v * 12)}px` }}
					/>
				))}
			</div>
		</div>
	);
}

/** Compact mobile-only error banner shown only when dictation fails (zero height otherwise). */
export function MobileDictationError({ dictation }: { dictation: Pick<Dictation, "error" | "active" | "setupRow"> & { clearError?: () => void } }) {
	const { error, active, clearError, setupRow } = dictation;
	const { open: openSettings } = useSettingsDialog();
	if (!error || active) return null;
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	return (
		<div
			role="alert"
			data-testid="mobile-dictation-error"
			className="flex items-center justify-between gap-2 px-3 pt-1.5 text-xs text-destructive"
		>
			{row ? (
				<button
					type="button"
					onClick={() => {
						clearError?.();
						openSettings("keys", row);
					}}
					className="min-w-0 truncate text-left underline underline-offset-2"
				>
					{error}
				</button>
			) : (
				<span className="min-w-0 truncate">{error}</span>
			)}
			{clearError && (
				<button
					type="button"
					aria-label="Dismiss dictation error"
					onClick={clearError}
					className="shrink-0 px-1 text-muted-foreground hover:text-foreground"
				>
					✕
				</button>
			)}
		</div>
	);
}

/** Compact icon-only microphone button for unified mobile pills (44×44 touch target). */
export function MobileDictationButton({
	dictation,
	disabled = false,
	onToggle,
	testId = "mobile-dictation-toggle",
	startLabel = "Start dictation",
	stopLabel = "Stop dictation",
	className,
}: {
	dictation: Pick<Dictation, "phase" | "error" | "toggle" | "active" | "blocked" | "setupRow"> & { clearError?: () => void };
	disabled?: boolean;
	onToggle?: () => void;
	testId?: string;
	startLabel?: string;
	stopLabel?: string;
	className?: string;
}) {
	const { phase, error, toggle, active, clearError, blocked, setupRow } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const trigger = onToggle ?? toggle;

	if (active) {
		return (
			<button
				type="button"
				onClick={trigger}
				disabled={phase === "stopping"}
				aria-label={stopLabel}
				aria-pressed={true}
				data-testid={testId}
				className={`flex size-11 shrink-0 items-center justify-center rounded-full text-destructive transition-colors ${className ?? ""}`}
			>
				<span className="flex size-8 items-center justify-center rounded-full bg-destructive/15">
					{phase === "stopping" ? (
						<BrailleSpinner label="Stopping dictation" className="h-4 text-current" />
					) : (
						<span className="size-2.5 rounded-[2px] bg-destructive" />
					)}
				</span>
			</button>
		);
	}

	return (
		<button
			type="button"
			onClick={() => {
				if (row) {
					clearError?.();
					openSettings("keys", row);
				} else {
					trigger();
				}
			}}
			disabled={disabled || blocked}
			title={error ?? startLabel}
			aria-label={error ? `Dictation failed: ${error}` : startLabel}
			aria-pressed={false}
			data-testid={testId}
			className={`flex size-11 shrink-0 items-center justify-center rounded-full transition-colors ${
				error ? "text-destructive" : "text-muted-foreground hover:text-foreground"
			} disabled:opacity-40 ${className ?? ""}`}
		>
			<MicIcon className="size-4" />
		</button>
	);
}
