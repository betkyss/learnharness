"use client";

/** #451's single floating/docked companion, backed by #487's durable service.
 * Closing detaches a view; messages are already saved, and returning can
 * subscribe to a still-running answer. No close-time commits or tutor notes. */
import { useCallback, useEffect, useRef, useState } from "react";
import { randomHex, serializeCitation, sideSegmentId, type LhMessage, type TextSelector, type SideChatMessage, type SideChatThread } from "@/src/core";
import { restoreSubmittedText } from "./plugin-submission-adapters";
import { useServerEvent, useServerResync } from "./server-events";
import type { FloatingFrame } from "./floating-window-geometry";

export type SideThreadAnchor = { kind: "range"; range: Range } | { kind: "element"; element: HTMLElement } | { kind: "composer" };
export interface SidePassage { text: string; sourceMessageId: string; selector?: Omit<TextSelector, "text"> }
export interface SideThreadOpenArgs {
	anchor: SideThreadAnchor;
	passage?: SidePassage;
	sourceMessageId?: string;
	questionCallId?: string;
}
interface OptimisticSideQuestion { message: SideChatMessage; passage?: SidePassage }
export interface SideThreadState {
	threadId: string;
	segmentId: string;
	messages: SideChatMessage[];
	answering: boolean;
	streamText: string;
	pendingPassage?: SidePassage;
	mode: "popover" | "panel";
	anchor: SideThreadAnchor;
	error?: string;
	/** The POST is awaiting admission; do not show Thinking or offer Stop yet. */
	sending?: boolean;
	optimisticQuestion?: OptimisticSideQuestion;
	/** Restoring layout is not a learner focus request. */
	restored?: boolean;
	initialFrame?: FloatingFrame;
}
export interface SideThreadIdentity { threadId: string; segmentId: string }
export type SideThreadRestoreResult = "restored" | "missing" | "failed" | "expired";
export interface SideThreadRestoreHistory {
	canonicalMessages: readonly LhMessage[];
	/** The fork's bounded transcript tail is not proof an older segment vanished. */
	truncated?: boolean;
	/** Whether a negative from complete canonical history is definitive. */
	historyReady: boolean;
}
export type SideThreadAction =
	| { type: "open"; segmentId: string; anchor: SideThreadAnchor; passage?: SidePassage; thread?: SideChatThread; mode?: "popover" | "panel" }
	| { type: "restore"; identity: SideThreadIdentity; mode?: SideThreadState["mode"]; frame?: FloatingFrame; thread?: SideChatThread; streamText?: string; passage?: SidePassage }
	| { type: "snapshot"; thread: SideChatThread; answering?: boolean; text?: string }
	| { type: "start"; threadId: string; question?: OptimisticSideQuestion }
	| { type: "accepted"; threadId: string }
	| { type: "text"; threadId: string; text: string }
	| { type: "error"; threadId: string; error: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "mode"; mode: "popover" | "panel" }
	| { type: "close" };
const SIDE_THREAD_MODE_KEY = "lh:side-thread-mode:v2";
/** The last explicit Pin/Unpin choice survives closing the companion. */
function preferredSideThreadMode(): "popover" | "panel" | undefined {
	try { const mode = globalThis.localStorage?.getItem(SIDE_THREAD_MODE_KEY); return mode === "panel" || mode === "popover" ? mode : undefined; }
	catch { return undefined; }
}
function rememberSideThreadMode(mode: "popover" | "panel") {
	try { globalThis.localStorage?.setItem(SIDE_THREAD_MODE_KEY, mode); } catch { /* storage unavailable */ }
}
export function sideThreadReducer(state: SideThreadState | null, action: SideThreadAction): SideThreadState | null {
	if (action.type === "close") return null;
	if (action.type === "restore") return {
		threadId: action.identity.threadId, segmentId: action.identity.segmentId, messages: action.thread?.messages ?? [], answering: action.streamText !== undefined,
		streamText: action.streamText ?? "", mode: action.mode ?? "panel", anchor: { kind: "composer" }, restored: true,
		...(action.passage ? { pendingPassage: action.passage } : {}),
		...(action.mode === "popover" && action.frame ? { initialFrame: action.frame } : {}),
	};
	if (action.type === "open") {
		const threadId = action.thread?.id ?? `side_${action.segmentId}`;
		if (state?.threadId === threadId) return { ...state, restored: undefined, ...(action.passage ? { pendingPassage: action.passage } : {}) };
		return { threadId, segmentId: action.segmentId, messages: action.thread?.messages ?? [], answering: false, streamText: "",
			mode: state?.mode ?? action.mode ?? "popover", anchor: action.anchor, pendingPassage: action.passage };
	}
	if (!state) return state;
	if (action.type === "mode") return { ...state, mode: action.mode, restored: undefined, initialFrame: undefined };
	const threadId = "thread" in action ? action.thread.id : action.threadId;
	if (threadId !== state.threadId) return state;
	if ((action.type === "snapshot" || action.type === "done") && action.thread.anchor.messageId !== state.segmentId) return state;
	const optimistic = state.optimisticQuestion;
	// Only consume the selection used by this send, never a newer selection
	// or the draft attachment when retrying an already-saved answer.
	const acceptedPassage = optimistic?.passage === state.pendingPassage ? undefined : state.pendingPassage;
	if (action.type === "snapshot" || action.type === "done") {
		const confirmed = optimistic && action.thread.messages.some((message) => message.id === optimistic.message.id);
		const next = { ...state, messages: action.thread.messages };
		// A list read can still describe the thread before this POST. Keep the
		// local question and send/answer state until the server shows its ID.
		if (action.type === "snapshot" && (optimistic ? !confirmed : state.sending)) return next;
		return {
			...next,
			...(confirmed ? { optimisticQuestion: undefined, pendingPassage: acceptedPassage, sending: false } : {}),
			...(action.type === "done" || (action.answering === false && action.thread.messages.at(-1)?.role === "assistant") ? { error: undefined } : {}),
			...(action.type === "done" ? { answering: false, streamText: "" } : {
				...(action.answering !== undefined ? { answering: action.answering } : {}),
				...(action.text !== undefined ? { streamText: action.text } : {}),
			}),
		};
	}
	if (action.type === "start") return { ...state, sending: true, answering: false, streamText: "", error: undefined, optimisticQuestion: action.question };
	if (action.type === "accepted") return state.sending
		? { ...state, sending: false, answering: true, pendingPassage: acceptedPassage } : state;
	if (action.type === "text") return { ...state, answering: true, streamText: action.text };
	return { ...state, sending: false, answering: false, error: action.error,
		...(state.sending ? { optimisticQuestion: undefined } : {}) };
}

interface SideThreadList { threads: SideChatThread[]; answering: Record<string, string> }
async function readThreads(chatId: string, signal?: AbortSignal): Promise<SideThreadList> {
	const response = await fetch(`/api/chats/${chatId}/side-chats`, { cache: "no-store", signal });
	if (!response.ok) throw new Error("The side conversations could not be read.");
	const payload = await response.json() as SideThreadList;
	if (!Array.isArray(payload?.threads) || !payload.answering || typeof payload.answering !== "object" || Array.isArray(payload.answering) ||
		Object.values(payload.answering).some((text) => typeof text !== "string") ||
		payload.threads.some((thread) => typeof thread?.id !== "string" || !thread.id || typeof thread.anchor?.messageId !== "string" || !Array.isArray(thread.messages))) {
		throw new Error("Invalid side conversation list.");
	}
	return payload;
}

/** A remembered blank dock or float may need this read on a tail-sliced record.
 * Do not adopt it into the main transcript (which has its own scroll/read epochs). */
async function readCompleteSideHistory(chatId: string, signal: AbortSignal): Promise<LhMessage[]> {
	const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, { cache: "no-store", signal });
	if (!response.ok) throw new Error("The complete side question history could not be read.");
	const record = await response.json() as { messages?: LhMessage[]; truncated?: boolean; totalMessages?: number };
	if (!Array.isArray(record?.messages) || record.truncated || (record.totalMessages ?? 0) > record.messages.length) {
		throw new Error("Incomplete side question history.");
	}
	return record.messages;
}

interface SideThreadConnection { controller: AbortController; token: number; onDetach?: () => void }

export function useSideThread(chatId: string, messages: readonly LhMessage[], getWorking?: () => string, restoreHistory?: SideThreadRestoreHistory) {
	const [state, setState] = useState<SideThreadState | null>(null);
	const [threads, setThreads] = useState<SideChatThread[]>([]);
	const stateRef = useRef(state);
	// Logical view changes are synchronous: page departure or a user action
	// may follow restoration before React has committed the new dock.
	const dispatch = useCallback((action: SideThreadAction) => {
		stateRef.current = sideThreadReducer(stateRef.current, action);
		setState(stateRef.current);
	}, []);
	const getState = useCallback(() => stateRef.current, []);
	const chatRef = useRef(chatId); chatRef.current = chatId;
	const messagesRef = useRef(messages); messagesRef.current = messages;
	const historyRef = useRef(restoreHistory); historyRef.current = restoreHistory;
	const threadsRef = useRef(threads);
	const replaceThreads = useCallback((next: SideChatThread[]) => { threadsRef.current = next; setThreads(next); }, []);
	const workingRef = useRef(getWorking); workingRef.current = getWorking;
	const connection = useRef<SideThreadConnection | null>(null);
	const serial = useRef(0);
	const revision = useRef(0);
	const refreshSerial = useRef(0);
	const restoreAttempt = useRef<AbortController | null>(null);
	const refreshDeferred = useRef(false);
	const invalidateRestore = useCallback(() => {
		restoreAttempt.current?.abort(); restoreAttempt.current = null;
	}, []);
	const detach = useCallback(() => {
		serial.current++;
		const previous = connection.current; connection.current = null;
		previous?.controller.abort(); previous?.onDetach?.();
	}, []);
	const uncertain = useRef(new Map<string, { text: string; quote?: string; requestId: string }>());
	const drafts = useRef(new Map<string, { text: string }>());
	const interruptedPassages = useRef(new Map<string, SidePassage>());
	const threadKey = useCallback((threadId: string) => JSON.stringify([chatId, threadId]), [chatId]);
	const takeInterruptedPassage = useCallback((threadId: string) => {
		const key = threadKey(threadId);
		const passage = interruptedPassages.current.get(key);
		interruptedPassages.current.delete(key);
		return passage;
	}, [threadKey]);
	const [, syncExternalDraft] = useState(0);
	const draftFor = useCallback((threadId: string) => drafts.current.get(threadKey(threadId))?.text ?? "", [threadKey]);
	const saveDraft = useCallback((threadId: string, text: string, notify = false) => {
		drafts.current.set(threadKey(threadId), { text });
		if (notify) syncExternalDraft((revision) => revision + 1);
	}, [threadKey]);
	const adopt = useCallback((thread: SideChatThread) => {
		revision.current++;
		const current = threadsRef.current;
		replaceThreads(current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread]);
	}, [replaceThreads]);
	const refresh = useCallback(async () => {
		if (chatRef.current !== chatId) return;
		// Chat may restore from its layout effect before this hook's passive
		// mount read. The exact restore owns its read; keep notifications for
		// one trailing refresh rather than superseding that admission.
		if (restoreAttempt.current) { refreshDeferred.current = true; return; }
		refreshDeferred.current = false;
		const request = ++refreshSerial.current;
		const before = revision.current;
		const view = serial.current;
		const previousThreadId = stateRef.current?.threadId;
		try {
			const payload = await readThreads(chatId);
			if (chatRef.current !== chatId || request !== refreshSerial.current || before !== revision.current) return;
			replaceThreads(payload.threads);
			const current = stateRef.current;
			// A list requested before the first explicit open may supply its
			// durable history. A previous attachment of the SAME thread may not.
			if (view !== serial.current && previousThreadId === current?.threadId) return;
			const thread = current && payload.threads.find((entry) => entry.id === current.threadId && entry.anchor.messageId === current.segmentId);
			if (thread) dispatch({ type: "snapshot", thread,
				answering: Object.hasOwn(payload.answering, thread.id), text: payload.answering[thread.id] ?? "" });
		} catch { /* a later change/resync retries a detached view's read */ }
	}, [chatId, dispatch, replaceThreads]);
	const cancelRestore = useCallback(() => {
		invalidateRestore();
		if (refreshDeferred.current) void refresh();
	}, [invalidateRestore, refresh]);
	useEffect(() => { void refresh(); return () => { invalidateRestore(); refreshDeferred.current = false; refreshSerial.current++; detach(); }; }, [refresh, invalidateRestore, detach]);
	useServerEvent("side-chats-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerEvent("record-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerResync(() => { void refresh(); });

	const currentConnection = useCallback((token: number) => chatRef.current === chatId && token === connection.current?.token && !connection.current.controller.signal.aborted, [chatId]);
	const consume = useCallback(async (response: Response, threadId: string, segmentId: string, token: number) => {
		if (!currentConnection(token)) { await response.body?.cancel(); return; }
		if (!response.ok) {
			const body = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
			throw new Error(typeof body?.error === "string" ? body.error : body?.error?.message ?? "The side conversation could not be reached.");
		}
		const reader = response.body?.getReader();
		if (!reader) throw new Error("The side answer had no response stream.");
		const decoder = new TextDecoder(); let buffer = ""; let terminal = false;
		const apply = (line: string) => {
			if (!line.trim() || !currentConnection(token)) return;
			const event = JSON.parse(line) as { type: string; thread?: SideChatThread; text?: string; error?: string };
			if (event.type === "done" || event.type === "error") terminal = true;
			if (event.thread) {
				if (event.thread.id !== threadId || event.thread.anchor.messageId !== segmentId) throw new Error("The side conversation no longer matches this teaching segment.");
				adopt(event.thread);
				dispatch({ type: event.type === "done" ? "done" : "snapshot", thread: event.thread });
			} else if (event.type === "text") {
				revision.current++; // an older GET must not rewind a newer stream tail
				dispatch({ type: "text", threadId, text: event.text ?? "" });
			}
			else if (event.type === "error") throw new Error(event.error ?? "The side answer failed.");
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (!currentConnection(token)) { await reader.cancel(); return; }
				if (done) { buffer += decoder.decode(); if (buffer.trim()) apply(buffer); break; }
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) { apply(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
			}
			if (!terminal && currentConnection(token)) throw new Error("The side answer disconnected. Reopen the conversation to reconnect.");
		} finally { reader.releaseLock(); }
	}, [adopt, currentConnection, dispatch]);

	const attach = useCallback((thread: SideChatThread) => {
		const controller = new AbortController(); const token = serial.current;
		connection.current = { controller, token };
		void fetch(`/api/chats/${chatId}/side-chats/${thread.id}`, { cache: "no-store", signal: controller.signal })
			.then((response) => consume(response, thread.id, thread.anchor.messageId, token))
			.catch((error) => { if (currentConnection(token)) dispatch({ type: "error", threadId: thread.id, error: String(error.message ?? error) }); });
	}, [chatId, consume, currentConnection, dispatch]);
	const restore = useCallback(async (identity: SideThreadIdentity, signal: AbortSignal, mode: SideThreadState["mode"], frame?: FloatingFrame): Promise<SideThreadRestoreResult> => {
		if (signal.aborted || chatRef.current !== chatId) return "expired";
		invalidateRestore();
		const attempt = new AbortController();
		restoreAttempt.current = attempt;
		const abort = () => { if (restoreAttempt.current === attempt) cancelRestore(); };
		signal.addEventListener("abort", abort, { once: true });
		const expired = () => attempt.signal.aborted || restoreAttempt.current !== attempt || chatRef.current !== chatId;
		const request = refreshSerial.current;
		const before = revision.current;
		try {
			const payload = await readThreads(chatId, attempt.signal);
			if (expired()) return "expired";
			// A later side read/adoption may know more; never restore (or prune)
			// based on an obsolete list.
			if (request !== refreshSerial.current || before !== revision.current) return "failed";
			const { threadId, segmentId } = identity;
			if (!threadId || !segmentId) return "missing";
			const thread = payload.threads.find((entry) => entry.id === threadId);
			if (thread) {
				if (thread.anchor.messageId !== segmentId) return "missing";
			} else {
				// A blank companion has no durable thread yet. Reconstruct it only for
				// the exact saved segment head, never another thread for that segment.
				if (threadId !== `side_${segmentId}` || payload.threads.some((entry) => entry.anchor.messageId === segmentId)) return "missing";
				const history = historyRef.current;
				const canonical = history?.truncated
					? await readCompleteSideHistory(chatId, attempt.signal)
					: history?.canonicalMessages ?? messagesRef.current;
				if (expired()) return "expired";
				if (request !== refreshSerial.current || before !== revision.current) return "failed";
				if (sideSegmentId(canonical, segmentId) !== segmentId) {
					return historyRef.current?.historyReady === false || sideSegmentId(messagesRef.current, segmentId) === segmentId ? "failed" : "missing";
				}
			}
			refreshSerial.current++;
			replaceThreads(payload.threads);
			detach();
			dispatch({ type: "restore", identity, mode, frame, thread, passage: takeInterruptedPassage(threadId),
				streamText: thread && Object.hasOwn(payload.answering, threadId) ? payload.answering[threadId] : undefined });
			if (thread) attach(thread);
			return "restored";
		} catch { return expired() ? "expired" : "failed"; }
		finally {
			signal.removeEventListener("abort", abort);
			if (restoreAttempt.current === attempt) {
				restoreAttempt.current = null;
				if (refreshDeferred.current) void refresh();
			}
		}
	}, [chatId, attach, cancelRestore, detach, dispatch, invalidateRestore, refresh, replaceThreads, takeInterruptedPassage]);
	const restorePanel = useCallback((identity: SideThreadIdentity, signal: AbortSignal) => restore(identity, signal, "panel"), [restore]);
	const restoreFloating = useCallback((identity: SideThreadIdentity, signal: AbortSignal, frame?: FloatingFrame) => restore(identity, signal, "popover", frame), [restore]);
	const open = useCallback(({ anchor, passage, sourceMessageId, questionCallId }: SideThreadOpenArgs) => {
		cancelRestore();
		const source = sourceMessageId ?? passage?.sourceMessageId ?? (questionCallId ? messagesRef.current.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === questionCallId))?.id : undefined);
		const segmentId = sideSegmentId(messagesRef.current, source);
		if (!segmentId) return;
		const thread = threadsRef.current.find((entry) => entry.anchor.messageId === segmentId);
		const current = stateRef.current;
		// A new selection in the same view must not abort its outgoing question.
		const threadId = thread?.id ?? `side_${segmentId}`;
		const keepConnection = current?.threadId === threadId &&
			(current.sending || (current.answering && current.optimisticQuestion));
		if (!keepConnection) detach();
		const interrupted = takeInterruptedPassage(threadId);
		dispatch({ type: "open", segmentId, anchor, passage: passage ?? interrupted, thread, mode: preferredSideThreadMode() });
		if (thread && !keepConnection) attach(thread);
		return stateRef.current;
	}, [attach, cancelRestore, detach, dispatch, takeInterruptedPassage]);
	const close = useCallback((expectedThreadId?: string) => {
		if (expectedThreadId && stateRef.current?.threadId !== expectedThreadId) return;
		cancelRestore(); detach();
		dispatch({ type: "close" });
	}, [cancelRestore, detach, dispatch]);
	const leave = useCallback(() => {
		if (stateRef.current) {
			refreshSerial.current++;
			detach(); dispatch({ type: "close" });
		}
		cancelRestore();
	}, [cancelRestore, detach, dispatch]);
	const changeMode = useCallback((mode: SideThreadState["mode"]) => {
		cancelRestore(); rememberSideThreadMode(mode); dispatch({ type: "mode", mode });
	}, [cancelRestore, dispatch]);
	const ask = useCallback(async (text: string, retry = false, expectedThreadId?: string): Promise<boolean> => {
		const current = stateRef.current;
		if (!current || chatRef.current !== chatId || (expectedThreadId && expectedThreadId !== current.threadId) || current.sending || current.answering || connection.current?.onDetach || (!text.trim() && !retry)) return false;
		cancelRestore();
		const passage = retry ? undefined : current.pendingPassage;
		const quote = passage ? serializeCitation({ version: 1, chatId, messageId: passage.sourceMessageId, text: passage.text,
			...(passage.selector ?? { start: 0, end: passage.text.length, prefix: "", suffix: "" }) }) : undefined;
		const key = threadKey(current.threadId);
		const operation = JSON.stringify([key, retry]);
		const previous = uncertain.current.get(operation);
		const requestId = previous?.text === text && previous.quote === quote ? previous.requestId : `ask_${randomHex(16)}`;
		uncertain.current.set(operation, { text, quote, requestId });
		const question: OptimisticSideQuestion | undefined = retry ? undefined : {
			message: { id: requestId, role: "user", text: text.trim(), at: new Date().toISOString(),
				...(passage && quote ? { quotes: [passage.text], quoteCitations: [quote] } : {}) }, passage,
		};
		detach();
		const controller = new AbortController(); const token = serial.current;
		const draft = drafts.current.get(key);
		const cleared = question && (!draft?.text || draft.text === text) ? { text: "" } : undefined;
		if (cleared) drafts.current.set(key, cleared);
		const restoreDraft = () => {
			if (!cleared) return;
			// As in the main composer, preserve both the refused submission and
			// anything typed during the round trip, including dictation.
			const newer = drafts.current.get(key)?.text ?? "";
			drafts.current.set(key, { text: restoreSubmittedText(text, newer) });
		};
		const request: SideThreadConnection = { controller, token, onDetach: () => {
			const view = stateRef.current;
			if (view?.threadId !== current.threadId || !view.sending) return;
			restoreDraft();
			if (view.pendingPassage) interruptedPassages.current.set(key, view.pendingPassage);
		} };
		connection.current = request;
		revision.current++;
		dispatch({ type: "start", threadId: current.threadId, question });
		try {
			const existing = threadsRef.current.some((thread) => thread.id === current.threadId);
			const working = current.segmentId === sideSegmentId(messagesRef.current) ? workingRef.current?.() : undefined;
			const response = await fetch(`/api/chats/${chatId}/side-chats`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ ...(existing ? { threadId: current.threadId } : { anchor: {
					messageId: current.segmentId, partId: `${current.segmentId}-t0`, blockIndex: 0, blockText: "This teaching segment and its question.",
				} }), text, quotes: passage ? [passage.text] : [], ...(quote ? { quoteCitations: [quote] } : {}), requestId, ...(retry ? { retry: true, threadId: current.threadId } : {}), ...(working ? { working } : {}) }),
			});
			if (!response.ok) { await consume(response, current.threadId, current.segmentId, token); return false; }
			// The successful response is durable; the optimistic card stays
			// visible until the stream/list supplies the same request ID.
			if (currentConnection(token)) {
				request.onDetach = undefined;
				uncertain.current.delete(operation);
				dispatch({ type: "accepted", threadId: current.threadId });
			}
			void consume(response, current.threadId, current.segmentId, token).catch((error) => {
				if (currentConnection(token)) {
					dispatch({ type: "error", threadId: current.threadId, error: String(error.message ?? error) }); void refresh();
				}
			});
			return true;
		} catch (error) {
			if (currentConnection(token)) {
				request.onDetach = undefined;
				if (stateRef.current?.sending) restoreDraft();
				dispatch({ type: "error", threadId: current.threadId, error: error instanceof Error ? error.message : String(error) });
			}
			return false;
		}
	}, [chatId, cancelRestore, consume, currentConnection, detach, dispatch, refresh, threadKey]);
	const stop = useCallback(() => {
		const current = stateRef.current;
		if (current) void fetch(`/api/chats/${chatId}/side-chats/${current.threadId}/stop`, { method: "POST" }).catch(() => {});
	}, [chatId]);
	const expand = useCallback(() => changeMode("panel"), [changeMode]);
	const float = useCallback(() => changeMode("popover"), [changeMode]);
	return { state, getState, threads, open, close, restorePanel, restoreFloating, leave, ask, stop, draftFor, saveDraft, currentSegmentId: sideSegmentId(messages),
		expand, float,
		hasHistory: (sourceMessageId: string) => {
			const segmentId = sideSegmentId(messages, sourceMessageId);
			return threads.some((thread) => thread.anchor.messageId === segmentId && thread.messages.length > 0);
		},
	};
}
