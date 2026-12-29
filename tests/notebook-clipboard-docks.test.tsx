import React, { act, useReducer } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { Chat } from "../components/chat.tsx";
import { ChatSessionComposer } from "../components/composer.tsx";
import { PluginComposer } from "../components/plugin-composer.tsx";
import { LearnerImageStrip, useLearnerImageClipboard, type LearnerImageClipboard } from "../components/learner-image-clipboard.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ClipboardImageDraft } from "../components/clipboard-images.ts";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { SessionModel } from "../components/session-core.ts";
import { PluginSubmissionRunner } from "../components/plugin-submission-runner.ts";
import { builtinClipboardSubmission, submissionImages, type BuiltinSubmissionCapture, type CaptureClipboardSubmission, type RestoreClearedThinking } from "../components/plugin-submission-adapters.ts";
import { chatTextDraftKey } from "../components/text-draft-storage.ts";
import { buildAnswer, newUserMessage, pendingQuestionOf, toClientQuestion, validatePluginBuiltinSubmissionAnswer, type ChatInput, type LhMessage, type PluginSubmissionTarget, type QuizToolInput, type UserSteerInput } from "../src/core/index.ts";

// A small, ordinary 1x1 GIF; the DOM harness exercises native paste and the
// preparation/transport boundary, not browser image decoding or model quality.
const imageData = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const photoData = (shade = 0) => {
	const bytes = Buffer.from(imageData, "base64");
	bytes[13] = shade; // first color in the GIF palette; unchanged valid file shape
	return bytes.toString("base64");
};
const photo = (name: string, shade = 0) => new File([Buffer.from(photoData(shade), "base64")], name, { type: "image/gif" });
const image = (shade = 0) => ({ type: "image" as const, mimeType: "image/gif", data: photoData(shade) });
class FixtureFileReader {
	result: string | null = null;
	onloadend?: () => void;
	private cancelled = false;
	readAsDataURL(file: File) {
		void file.arrayBuffer().then(buffer => {
			if (this.cancelled) return;
			const data = file.name === "invalid.gif" ? "%" : Buffer.from(buffer).toString("base64");
			this.result = `data:${file.type};base64,${data}`;
			this.onloadend?.();
		});
	}
	abort() { this.cancelled = true; this.onloadend?.(); }
}

function memoryStorage() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		removeItem: (key: string) => values.delete(key),
	};
}

function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const storage = memoryStorage();
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, getComputedStyle: () => ({ lineHeight: "24px" }), FileReader: FixtureFileReader, localStorage: storage, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const host = document.getElementById("root")!;
	const root = createRoot(host);
	return {
		host, root, storage,
		async paste(field: Element, file: File | undefined, text = "") {
			const event = new dom.window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: file ? [file] : [], items: file ? [{ kind: "file", type: file.type, getAsFile: () => file }] : [], getData: (type: string) => type === "text/plain" ? text : "" } });
			await act(async () => { field.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, true);
		},
		async close() {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		},
	};
}

const quiz = (question: string): QuizToolInput => ({ type: "check", nodeId: "fixture", question, options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes is correct." });
const thumbLabels = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-testid="pending-images"] img')).map(img => img.getAttribute("alt"));
const editor = (host: HTMLElement) => host.querySelector('[data-file-path-input]')!;
const submitButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

test("select dock keeps mixed text, requires selection, and routes pasted work to thinking; optimistic sibling swap restores the refused draft", async () => {
	const f = fixture();
	const messages: LhMessage[] = [{ id: "question-batch", role: "assistant", content: [
		{ type: "toolCall", id: "a", name: "quiz", arguments: quiz("First?") },
		{ type: "toolCall", id: "b", name: "quiz", arguments: quiz("Second?") },
	], stopReason: "toolUse", timestamp: 1 } as unknown as LhMessage];
	let refuse!: (response: Response) => void;
	const response = new Promise<Response>(resolve => { refuse = resolve; });
	const model = new SessionModel({ chatId: "fixture", initialMessages: messages, fetch: async url => String(url) === "/api/chat" ? response : Response.json({ messages, turnInFlight: false }) });
	let capture: BuiltinSubmissionCapture | undefined;
	const render = () => {
		const pending = pendingQuestionOf(model.getState().nativeMessages);
		f.root.render(pending ? <QuestionDock key={pending.key} toolName="quiz" toolCallId={pending.toolCallId} input={pending.input as QuizToolInput} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("preparation required")}
			initialDraft={model.questionDraft(pending.key)?.form} onSaveDraft={form => model.saveQuestionDraft(pending.key, { form })} imageDraft={model.questionImageDraft(pending)} onPrepareSubmission={next => { capture = next; }} /> : null);
	};
	model.onChange = render;
	try {
		await act(async () => render());
		const pending = pendingQuestionOf(model.getState().nativeMessages)!;
		assert.equal(pending.key, "a");
		await f.paste(editor(f.host), photo("steps.gif"));
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(submitButton(f.host).disabled, true, "an image alone cannot answer a select question");
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.equal(capture, undefined);
		await f.paste(editor(f.host), photo("extra.gif"), "My reasoning");
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif", "extra.gif"]);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove extra.gif"]')!.click());
		assert.equal(submitButton(f.host).disabled, true);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[role="radio"]')!.click());
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const captured = capture as BuiltinSubmissionCapture;
		const target: PluginSubmissionTarget = { type: "answer", sessionId: "fixture", sessionKind: "teaching", sessionKindId: "teach", surfaceTarget: {} as never, channels: ["answer", "thinking"], question: { ...toClientQuestion(captured.question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], captured.isCurrent)!;
		const clipboard = captured.captureImages!();
		const prepared = await attempt.prepare(await attempt.finalize(() => builtinClipboardSubmission(captured.question, captured.capture(), undefined, clipboard, attempt.signal)), messages);
		assert.equal(prepared?.type, "answer");
		if (prepared?.type !== "answer") assert.fail("expected answer");
		const images = submissionImages(prepared, target.channels);
		assert.deepEqual(images, { thinking: [{ type: "image", mimeType: "image/gif", data: imageData }] });
		assert.equal(prepared.thinking.text, "My reasoning");
		const answer = buildAnswer(captured.question, { ...validatePluginBuiltinSubmissionAnswer(captured.question, prepared.answer), thinking: prepared.thinking.text }, pending.tool);
		attempt.deliver();
		let send!: Promise<boolean>;
		await act(async () => { send = model.send({ type: "answer", toolCallId: pending.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, images } }, () => { clipboard.accepted(); attempt.accepted(); }, pending.key, attempt.refused); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "b");
		assert.deepEqual(thumbLabels(f.host), [], "second question never inherits the first's attachments");
		await f.paste(editor(f.host), photo("second.gif"));
		await act(async () => { refuse(new Response("refused", { status: 400 })); assert.equal(await send, false); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "a");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.ok(f.host.querySelector('[role="radio"][aria-checked="true"]'));
	} finally { model.onChange = undefined; await f.close(); }
});

test("open native answer can send just the image on the answer channel", async () => {
	const f = fixture();
	let capture: BuiltinSubmissionCapture | undefined;
	try {
		await act(async () => f.root.render(<QuestionDock toolName="recall" toolCallId="recall" input={{ question: "Derive it", correctAnswer: "Proof" }} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={next => { capture = next; }} />));
		assert.equal(submitButton(f.host).disabled, true);
		await f.paste(editor(f.host), photo("proof.gif"));
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const next = capture as BuiltinSubmissionCapture;
		const prepared = await builtinClipboardSubmission(next.question, next.capture(), undefined, next.captureImages!(), new AbortController().signal);
		if (prepared.type !== "answer") assert.fail("expected answer");
		assert.doesNotThrow(() => validatePluginBuiltinSubmissionAnswer(next.question, prepared.answer));
		assert.deepEqual(submissionImages(prepared, ["answer", "thinking"]), { answer: [{ type: "image", mimeType: "image/gif", data: imageData }] });
	} finally { await f.close(); }
});

test("native practice restores optimistically cleared work on refusal and clears persistent text only on ACK", async () => {
	const f = fixture();
	const draftKey = chatTextDraftKey("fixture", "practice", "problem-pose");
	type ThinkingCapture = { text: () => string; captureImages: CaptureClipboardSubmission; clear(captured: string): RestoreClearedThinking | void; accepted?: () => void };
	let capture: ThinkingCapture | undefined;
	try {
		await act(async () => f.root.render(<PracticeDock problemCallId="problem" draftKey={draftKey} input={{ statement: "Work it out" }} expanded onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={(text, clear, captureImages, accepted) => { capture = { text, clear, captureImages: captureImages!, accepted }; }} />));
		const button = f.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!;
		assert.equal(button.disabled, true);
		await f.paste(editor(f.host), photo("first.gif"));
		assert.equal(button.disabled, false);
		await act(async () => button.click());
		assert.ok(capture);
		const next = capture as ThinkingCapture;
		const target: PluginSubmissionTarget = { type: "thinking", sessionId: "fixture", sessionKind: "practice", sessionKindId: "practice", surfaceTarget: {} as never, channels: ["content"], problem: { statement: "Work it out", occurrence: { messageId: "problem-pose", contentIndex: 0, toolCallId: "problem", toolName: "problem" } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], () => true)!;
		// A finalization-time edit must be captured, while a later edit must
		// not be silently cleared by this attempt's acknowledgement.
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove first.gif"]')!.click());
		await f.paste(editor(f.host), photo("final.gif", 1));
		const snapshot = next.captureImages();
		const text = next.text();
		const prepared = await attempt.prepare(await attempt.finalize(async () => ({ type: "thinking", content: { text, images: await snapshot.encode(attempt.signal) } })), []);
		assert.deepEqual(prepared, { type: "thinking", content: { text: "", images: [image(1)] } });
		await f.paste(editor(f.host), photo("newer.gif"), "new thinking");
		attempt.deliver();
		await act(async () => { next.clear(text); snapshot.hide(); });
		assert.deepEqual(thumbLabels(f.host), ["newer.gif"]);
		await act(async () => { next.accepted?.(); snapshot.accepted(); attempt.accepted(); });
		assert.deepEqual(thumbLabels(f.host), ["newer.gif"]);
		assert.equal(editor(f.host).textContent, "new thinking");
		assert.equal(f.storage.getItem(draftKey), "new thinking", "ACK must not erase a later edit");

		await act(async () => button.click());
		const retry = capture as ThinkingCapture;
		const retryClipboard = retry.captureImages();
		const retryText = retry.text();
		let restore: RestoreClearedThinking | void;
		await act(async () => { restore = retry.clear(retryText); retryClipboard.hide(); });
		assert.equal(editor(f.host).textContent, "");
		assert.deepEqual(thumbLabels(f.host), []);
		assert.equal(f.storage.getItem(draftKey), "new thinking", "optimistic clearing is UI-only until ACK");
		const field = editor(f.host);
		await f.paste(field, photo("next.gif"), "another thought ");
		let settled = false;
		await act(async () => {
			field.dispatchEvent(new window.Event("compositionstart"));
			field.textContent = "another thought 日本語";
			field.dispatchEvent(new window.Event("input"));
			restore?.(() => { settled = true; });
			retryClipboard.restore();
		});
		assert.equal(settled, false);
		assert.equal(field.textContent, "another thought 日本語");
		await act(async () => { field.dispatchEvent(new window.Event("compositionend")); });
		assert.equal(settled, true);
		const merged = "new thinking\n\nanother thought 日本語";
		assert.equal(field.textContent, merged);
		assert.deepEqual(thumbLabels(f.host), ["newer.gif", "next.gif"]);
		assert.equal(f.storage.getItem(draftKey), merged, "rollback persists the merged draft");

		await act(async () => button.click());
		const final = capture as ThinkingCapture;
		const finalClipboard = final.captureImages();
		await act(async () => { final.clear(final.text()); finalClipboard.hide(); });
		assert.equal(f.storage.getItem(draftKey), merged);
		const accepted = final.accepted;
		assert.ok(accepted, "the practice dock supplies a persistence ACK callback");
		await act(async () => { accepted(); finalClipboard.accepted(); });
		assert.equal(f.storage.getItem(draftKey), null);
		assert.deepEqual(thumbLabels(f.host), []);
	} finally { await f.close(); }
});

test("clipboard hook refreshes picker and opening previews and calls onRemove only for explicit removal", async () => {
	const f = fixture();
	const draft = new ClipboardImageDraft();
	let clipboard!: LearnerImageClipboard;
	const removals: string[][] = [];
	function Field() {
		clipboard = useLearnerImageClipboard(true, draft, () => removals.push(draft.images.map(value => value.name)));
		return <LearnerImageStrip clipboard={clipboard} />;
	}
	try {
		await act(async () => f.root.render(<Field />));
		await act(async () => clipboard.restoreOpening([image(1)]));
		await act(async () => { await clipboard.addPicked([photo("picked.gif", 2)]); });
		assert.deepEqual(thumbLabels(f.host), ["image-1", "picked.gif"]);
		const snapshot = clipboard.capture();
		assert.deepEqual(await snapshot.encode(new AbortController().signal), [image(1), image(2)]);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove image-1"]')!.click());
		assert.deepEqual(removals, [["picked.gif"]]);
		await act(async () => snapshot.accepted());
		assert.deepEqual(thumbLabels(f.host), []);
		assert.deepEqual(removals, [["picked.gif"]], "acceptance refreshes without calling the explicit removal callback");
	} finally { await f.close(); }
});

test("learner composers treat images as sendable content rather than Next or Stop; plugin composers stay text-only", async () => {
	const f = fixture();
	let sends = 0, stops = 0, advances = 0;
	function Session({ busy }: { busy: boolean }) {
		const clipboard = useLearnerImageClipboard(true);
		return <ChatSessionComposer value="" revision={0} onChange={() => {}} sendAllowed dictationActive={false} busy={busy} nextProblem={!busy} onNext={() => advances++} onSend={() => sends++} onStop={() => stops++} clipboard={clipboard} />;
	}
	const submit = async () => act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
	try {
		await act(async () => f.root.render(<Session busy={false} />));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Next problem");
		await f.paste(editor(f.host), photo("steps.gif"));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Send");
		await submit();
		assert.equal(sends, 1); assert.equal(advances, 0);
		await act(async () => f.root.render(<Session busy />));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Send");
		await submit(); assert.equal(sends, 2); assert.equal(stops, 0);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove steps.gif"]')!.click());
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Stop");
		await submit(); assert.equal(stops, 1);
		await act(async () => f.root.render(<PluginComposer value="" onChange={() => {}} onSend={() => assert.fail("text-only composer")} />));
		const pluginField = f.host.querySelector('[role="textbox"]'); assert.ok(pluginField);
		await f.paste(pluginField, photo("ignored.gif"));
		assert.deepEqual(thumbLabels(f.host), []);
		assert.equal(submitButton(f.host).disabled, true);
	} finally { await f.close(); }
});

for (const busy of [false, true]) test(`production Chat ${busy ? "steers" : "sends"} one ordered picker/paste queue, retaining refusal and newer edits`, async () => {
	const messages: LhMessage[] = [{ ...fauxAssistantMessage("A synthetic lesson"), id: "lesson" }];
	const posts: (ChatInput | UserSteerInput)[] = [];
	let settle!: (response: Response) => void;
	let disconnect!: (error: Error) => void;
	let stopped = 0;
	const storage = memoryStorage();
	const draftKey = chatTextDraftKey("one", "message");
	let streamWriter!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { streamWriter = controller; } });
	const model = { provider: "fixture", id: "fixture-model", name: "Fixture", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	const descriptors = new Map(Object.keys({ React, FileReader: FixtureFileReader, ResizeObserver: undefined }).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, FileReader: FixtureFileReader, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let mounted: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Clipboard fixture" initialMessages={messages} initiallyInFlight={busy} initialConfigured />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const changes = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: storage });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of changes) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages, turnInFlight: busy });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: busy });
				if (url === "/api/chats/one/stream") return new Response(stream);
				if (url === "/api/activity/abort") { stopped++; return Response.json({ ok: true }); }
				if (url === (busy ? "/api/chats/one/steer" : "/api/chat") && init?.method === "POST") {
					posts.push(JSON.parse(String(init.body)).input);
					return new Promise<Response>((resolve, reject) => { settle = resolve; disconnect = reject; });
				}
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const host = mounted.document.body as unknown as HTMLElement;
		const field = () => host.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
		const form = () => host.querySelector<HTMLElement>('[data-testid="composer"]')!;
		const paste = async (file?: File, text = "") => {
			const event = new window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: file ? [file] : [], items: [], getData: (type: string) => type === "text/plain" ? text : "" } });
			await act(async () => field().dispatchEvent(event));
		};
		const submit = async () => act(async () => form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		const picker = form().querySelector('[data-testid="mobile-attach-image-input"]')!;
		const pick = async (...files: File[]) => {
			Object.defineProperty(picker, "files", { configurable: true, value: files });
			await act(async () => picker.dispatchEvent(new window.Event("change", { bubbles: true })));
		};
		const remove = async (label: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Remove ${label}"]`)!.click());
		const draft = busy ? "" : "plain text still pastes";
		if (!busy) {
			await paste(undefined, draft);
			assert.equal(field().textContent, draft);
			assert.deepEqual(thumbLabels(host), []);
			await paste(photo("invalid.gif"));
			await submit();
			assert.equal(posts.length, 0);
			assert.equal(field().textContent, draft);
			assert.deepEqual(thumbLabels(host), ["invalid.gif"]);
			assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /native base64/);
			await remove("invalid.gif");
		}
		await paste(photo("first.gif", 1));
		await pick(photo("second.gif", 2));
		await paste(photo("third.gif", 3));
		await pick(photo("fourth.gif", 4), photo("picker-overflow.gif", 5));
		await paste(photo("clipboard-overflow.gif", 6));
		const labels = ["first.gif", "second.gif", "third.gif", "fourth.gif"];
		assert.deepEqual(thumbLabels(host), labels);
		assert.match(form().parentElement!.textContent!, /Up to 4 images/);
		assert.equal(form().querySelector('button[type="submit"]')?.getAttribute("aria-label"), "Send");
		await submit();
		assert.equal(posts.length, 1);
		const first = posts[0];
		assert.ok(first);
		assert.equal(first.type, busy ? "steer" : "text");
		if (first.type !== "text" && first.type !== "steer") assert.fail("expected native message");
		assert.equal(first.text, draft);
		assert.deepEqual(first.images, [1, 2, 3, 4].map(image));
		if (!busy) {
			// The POST is still held; the optimistic transcript and composer move together.
			const row = host.querySelector('[data-testid="user-message"]');
			assert.ok(row);
			assert.ok(row.textContent?.includes(draft));
			assert.ok(row.querySelector('[data-testid="submitted-images"] img'));
			assert.equal(field().textContent, "");
			assert.deepEqual(thumbLabels(host), []);
			assert.equal(storage.getItem(draftKey), draft);
		}
		await act(async () => settle(new Response("The selected model does not support images. Your input has been kept.", { status: 400 })));
		assert.equal(field().textContent, draft);
		assert.deepEqual(thumbLabels(host), labels);
		if (!busy) {
			// Leave room for an attachment added while the retry is unacknowledged.
			await remove("third.gif");
			await remove("fourth.gif");
		}
		await submit(); assert.equal(posts.length, 2);
		if (!busy) {
			await paste(photo("rollback.gif", 5), "Second draft");
			// No second turn can overtake an unacknowledged one. The existing
			// in-flight action is Stop, not another POST of these newer edits.
			assert.equal(form().querySelector('button[type="submit"]')?.getAttribute("aria-label"), "Stop");
			await submit();
			assert.equal(stopped, 1);
			assert.equal(posts.length, 2);
			await act(async () => disconnect(new Error("Synthetic network loss")));
			const merged = `${draft}\n\nSecond draft`;
			assert.equal(field().textContent, merged);
			assert.equal(storage.getItem(draftKey), merged);
			assert.deepEqual(thumbLabels(host), ["first.gif", "second.gif", "rollback.gif"]);
			assert.equal(posts.length, 2, "recovery never retries the send by itself");
			await submit();
			const images = [1, 2, 5].map(image);
			assert.deepEqual(posts[2], { type: "text", text: merged, images });
			assert.equal(storage.getItem(draftKey), merged, "retry still retains the persisted draft while waiting for ACK");
			messages.push(newUserMessage(merged, images));
		} else {
			await remove("second.gif");
		}
		await paste(photo("newer.gif"), "New draft");
		await act(async () => settle(Response.json({ ok: true })));
		assert.deepEqual(thumbLabels(host), ["newer.gif"]);
		assert.equal(field().textContent, "New draft");
		assert.equal(storage.getItem(draftKey), "New draft", "ACK does not erase newer persisted edits");
		if (busy) {
			await submit();
			assert.equal(posts.length, 3);
			const mixed = posts[2];
			if (mixed?.type !== "steer") assert.fail("expected a steer with text and an attachment");
			assert.equal(mixed.text, "New draft");
			assert.deepEqual(mixed.images, [image()]);
			assert.equal(storage.getItem(draftKey), "New draft");
			await act(async () => settle(Response.json({ ok: true })));
			assert.equal(storage.getItem(draftKey), null, "server ACK clears the matching persisted draft");
			assert.equal(field().textContent, "");
			assert.deepEqual(thumbLabels(host), []);
		}
	} finally {
		await mounted?.close();
		try { streamWriter.close(); } catch { /* stream already cancelled */ }
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});

test("native reading-thinking and graded work share four slots without mixing their image channels", async () => {
	const f = fixture();
	const draft = new ClipboardImageDraft();
	let capture: BuiltinSubmissionCapture | undefined;
	let reading = "";
	const input = quiz("Check?");
	function LinkedFields() {
		const [, refresh] = useReducer(revision => revision + 1, 0);
		return <>
			<ReadingThinkingField value="" revision={0} claim={false} imageDraft={draft} onImageDraftChange={refresh} onChange={value => { reading = value; }} />
			<QuestionDock toolName="quiz" toolCallId="check" input={input} expanded dictationClaim={false} imageDraft={draft} onImageDraftChange={refresh}
				onExpand={() => {}} onSubmit={() => assert.fail("prepare")} onPrepareSubmission={next => { capture = next; }} />
		</>;
	}
	try {
		await act(async () => f.root.render(<LinkedFields />));
		const fields = f.host.querySelectorAll('[data-file-path-input]');
		const [readingEditor, workEditor] = Array.from(fields);
		assert.ok(readingEditor && workEditor);
		await f.paste(readingEditor, photo("reading-1.gif", 1), "Text while reading");
		await f.paste(workEditor, photo("work.gif", 2), "Text for this check");
		await f.paste(readingEditor, photo("reading-2.gif", 3));
		await f.paste(readingEditor, photo("reading-3.gif", 4));
		await f.paste(workEditor, photo("over-limit.gif", 5));
		assert.match(f.host.querySelector("form [role=status]")?.textContent ?? "", /Up to 4 images/);
		await f.paste(readingEditor, photo("still-over-limit.gif", 5));
		assert.equal(f.host.querySelector("form [role=status]"), null, "moving the shared notice also refreshes the other field");
		assert.match(f.host.querySelector('[data-testid="reading-thinking-field"] [role=status]')?.textContent ?? "", /Up to 4 images/);
		assert.deepEqual(thumbLabels(f.host), ["reading-1.gif", "reading-2.gif", "reading-3.gif", "work.gif"]);
		assert.equal(submitButton(f.host).disabled, true, "reading and work images do not replace the graded choice");
		await act(async () => f.host.querySelector<HTMLButtonElement>('[role="radio"]')!.click());
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const next = capture as BuiltinSubmissionCapture;
		const snapshot = next.captureImages!();
		const prepared = await builtinClipboardSubmission(next.question, next.capture(), reading, snapshot, new AbortController().signal);
		assert.equal(prepared.type, "answer");
		if (prepared.type !== "answer") assert.fail("expected answer");
		assert.deepEqual(submissionImages(prepared, ["answer", "thinking", "readingThinking"]), {
			thinking: [image(2)], readingThinking: [1, 3, 4].map(image),
		});
		assert.equal(prepared.readingThinking.text, "Text while reading");
		assert.equal(prepared.thinking.text, "Text for this check");
		await f.paste(workEditor, photo("over-limit.gif", 5));
		assert.match(f.host.querySelector("form [role=status]")?.textContent ?? "", /Up to 4 images/);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Remove reading-1.gif"]')!.click());
		assert.equal(f.host.querySelector("form [role=status]"), null, "removal clears the shared notice in the sibling");
		await f.paste(readingEditor, photo("newer.gif", 5));
		await act(async () => snapshot.accepted());
		assert.deepEqual(thumbLabels(f.host), ["newer.gif"], "acceptance refreshes both strips but leaves attachments added after capture");
	} finally { await f.close(); }
});

test("question image owner follows only a verified live-to-saved pose, not a reused call id", () => {
	const live: LhMessage = { ...fauxAssistantMessage(""), id: "c_question", content: [{ type: "toolCall", id: "shared", name: "quiz", arguments: quiz("First?") }], stopReason: "toolUse" };
	const saved: LhMessage = { ...live, id: "saved-question" };
	const model = new SessionModel({ chatId: "fixture", initialMessages: [live] });
	const current = () => model.questionImageDraft(pendingQuestionOf(model.getState().nativeMessages)!);
	const attached = current();
	attached.add([photo("only-for-first.gif")], "readingThinking");
	model.setMessages([saved]);
	assert.equal(current(), attached, "a verified write-ahead copy retains work from the live dock");
	model.setMessages([{ ...saved, id: "later-question" }]);
	assert.deepEqual(current().images, [], "a snapshot without the previous pose still must not reuse its image draft");

	model.setMessages([live]);
	current().add([photo("second-draft.gif")]);
	model.setMessages([{ ...saved, content: [{ type: "toolCall", id: "shared", name: "quiz", arguments: quiz("Different?") }] } as LhMessage]);
	assert.deepEqual(current().images, [], "a changed saved pose is not a verified copy");
});
