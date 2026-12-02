import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { normalizeContext, type Api, type AssistantMessageEvent, type Model, type SimpleStreamOptions, type ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { antigravityErrorCode } from "../src/agent/antigravity/errors.ts";
import { ANTIGRAVITY_IDLE_TIMEOUT_MS, streamAntigravity } from "../src/agent/antigravity/stream.ts";
import { acpPromptByteLength, MAX_ACP_PROMPT_BYTES } from "../src/agent/antigravity/transcript.ts";
import { LIVE_PROCESS_IDLE_TIMEOUT_MS } from "../src/agent/claude-code/live-processes.ts";
import { createWorkerRequestScope } from "../src/agent/worker-request-admission.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { quizInputSchema } from "../src/core/question-core.ts";
import { lessonBeforeQuiz, quizDraft, quizInput } from "./fixtures/quiz-draft.ts";

const model: Model<Api> = {
	id: "gemini-fixture-pro", name: "Fixture Gemini Pro", api: "antigravity-acp", provider: "antigravity", baseUrl: "",
	input: ["text", "image"], reasoning: true, contextWindow: 0, maxTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const question = normalizeContext({ messages: [{ role: "user", content: "What is two plus two?", timestamp: 0 }] });

function useFixture(t: TestContext, settings: object = {}) {
	const dir = mkdtempSync(join(tmpdir(), "lh-acp-stream-"));
	const binary = join(dir, "agy.mjs");
	const promptLog = join(dir, "prompts.jsonl");
	const lifecycleLog = join(dir, "lifecycle.jsonl");
	const configure = (next: object) => writeFileSync(binary + ".json", JSON.stringify({ ...next, promptLog, lifecycleLog }));
	copyFileSync(new URL("./fixtures/antigravity-acp.mjs", import.meta.url), binary);
	chmodSync(binary, 0o700);
	writeFileSync(promptLog, "");
	writeFileSync(lifecycleLog, "");
	configure(settings);
	const previous = process.env.LH_ANTIGRAVITY_BIN;
	process.env.LH_ANTIGRAVITY_BIN = binary;
	t.after(() => {
		if (previous === undefined) delete process.env.LH_ANTIGRAVITY_BIN;
		else process.env.LH_ANTIGRAVITY_BIN = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	const rows = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
	return { configure, log: () => rows(promptLog), lifecycle: () => rows(lifecycleLog) };
}

test("Gemini streams a Pi text block and dispatches one prompt after admission", async t => {
	const fixture = useFixture(t);
	let dispatches = 0;
	const stream = streamAntigravity(model, question, { reasoning: "high" }, () => {
		assert.equal(fixture.log().length, 0);
		dispatches++;
	});
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	const message = await stream.result();
	assert.equal(message.stopReason, "stop", message.errorMessage);
	assert.equal(dispatches, 1);
	assert.deepEqual(fixture.log().filter(row => row.prompt).map(row => [row.model, row.effort, row.prompt]), [
		[model.id, "high", [{ type: "text", text: "What is two plus two?" }]],
	]);
	assert.deepEqual(message.content, [{ type: "text", text: "Fixture Gemini response" }]);
	assert.deepEqual(events.filter(event => event.type !== "text_delta").map(event => event.type), ["start", "text_start", "text_end", "done"]);
	assert.equal(events.flatMap(event => event.type === "text_delta" ? [event.delta] : []).join(""), "Fixture Gemini response");
});

test("thoughts and text stream in separate blocks and the last Pi message carries ACP usage and the length stop", async t => {
	useFixture(t, {
		thought: "Add the ones.", reply: "Four.", stopReason: "max_tokens",
		usage: { inputTokens: 13, outputTokens: 7, thoughtTokens: 3, cachedReadTokens: 2, cachedWriteTokens: 1, totalTokens: 23 },
	});
	const stream = streamAntigravity(model, question);
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	const message = await stream.result();
	assert.equal(message.stopReason, "length", message.errorMessage);
	assert.deepEqual(message.content, [{ type: "thinking", thinking: "Add the ones." }, { type: "text", text: "Four." }]);
	assert.deepEqual(events.filter(e => "contentIndex" in e).map(e => [e.type, e.contentIndex]), [
		["thinking_start", 0], ["thinking_delta", 0], ["thinking_end", 0], ["text_start", 1], ["text_delta", 1], ["text_end", 1],
	]);
	assert.deepEqual(message.usage, { input: 13, output: 7, reasoning: 3, cacheRead: 2, cacheWrite: 1, totalTokens: 23,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
});

test("ACP text chunks keep the quiz draft in the native reply and pose the quiz separately", async t => {
	const beforeToolText = [lessonBeforeQuiz + "\n\n", ...quizDraft.split(/(?<=\n)/)];
	const beforeToolUpdates = beforeToolText.map(text => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }));
	beforeToolUpdates.splice(-1, 0, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Prepare the structured check." } });
	useFixture(t, { beforeToolUpdates, toolCall: { name: "quiz", args: quizInput } });
	const controller = new AbortController();
	t.after(() => controller.abort());
	const stream = streamAntigravity(model, normalizeContext({
		...question, tools: [{ name: "quiz", description: "Check understanding.", parameters: quizInputSchema }],
	}), { signal: controller.signal });
	const chunks: string[] = [];
	for await (const event of stream) if (event.type === "text_delta") chunks.push(event.delta);
	const reply = await stream.result();
	assert.deepEqual(chunks, beforeToolText);
	assert.equal(reply.stopReason, "toolUse", reply.errorMessage);
	assert.deepEqual(reply.content.map(block => block.type), ["text", "thinking", "text", "toolCall"]);
	assert.equal(reply.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""), beforeToolText.join(""));
	const parts = projectView([{ ...reply, id: "acp-check" }]).flatMap(message => message.parts);
	assert.deepEqual(parts.filter(part => part.type === "text").map(part => part.text?.trim()), [lessonBeforeQuiz]);
	assert.equal(parts.find(part => part.type === "tool-quiz")?.state, "input-available");
});

const square = { name: "square", description: "Square a number.", parameters: Type.Object({ value: Type.Integer() }) };
const mcpCall = { name: "square", args: { value: 7 } };
const toolQuestion = normalizeContext({ systemPrompt: "Teach multiplication.", tools: [square], messages: question.messages });

async function parkedTool(t: TestContext, options: SimpleStreamOptions = {}, settings: object = {}) {
	const fixture = useFixture(t, { toolCall: mcpCall, ...settings });
	const controller = new AbortController();
	t.after(() => controller.abort());
	const assistant = await streamAntigravity(model, toolQuestion, { ...options, signal: controller.signal }).result();
	assert.equal(assistant.stopReason, "toolUse", assistant.errorMessage);
	const call = assistant.content.find(block => block.type === "toolCall");
	assert.ok(call);
	const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name,
		content: [{ type: "text", text: "Result for the held call." }], isError: false, timestamp: 1 };
	return { fixture, assistant, call, result, controller };
}

test("Pi executes the declared lesson tool once and its actual result reaches the waiting MCP client", async t => {
	const fixture = useFixture(t, { toolCall: mcpCall });
	let dispatches = 0;
	const calls: string[] = [];
	const agent = new Agent({
		initialState: { model, systemPrompt: "Teach multiplication.", thinkingLevel: "high", tools: [{
			...square, label: "Square", async execute(id, { value }) {
				calls.push(id);
				fixture.configure({ reply: "Started another prompt." });
				return { content: [{ type: "text", text: String(value * value) }], details: {} };
			},
		}] },
		streamFn: (model, context, options) => streamAntigravity(model, context, options, () => { dispatches++; }),
	});
	t.after(() => agent.abort());
	await agent.prompt("Square seven.");
	assert.equal(calls.length, 1);
	assert.equal(dispatches, 2);
	assert.equal(fixture.log().filter(row => row.prompt).length, 1);
	assert.deepEqual(fixture.log().find(row => row.toolResult)?.toolResult.content, [{ type: "text", text: "49" }]);
	const answer = agent.state.messages.at(-1);
	assert.ok(answer?.role === "assistant");
	assert.equal(answer.stopReason, "stop", answer.errorMessage);
	assert.deepEqual(answer.content, [{ type: "text", text: "49" }]);
});

test("fresh replay preserves text around each image and omits prior thinking, signatures and tool details", async t => {
	const fixture = useFixture(t);
	const previous = await streamAntigravity(model, question).result();
	const image = { type: "image" as const, data: "AQID", mimeType: "image/png" };
	const toolImage = { type: "image" as const, data: "BAUG", mimeType: "image/jpeg" };
	const toolResult: ToolResultMessage = {
		role: "toolResult", toolName: square.name, toolCallId: "historical", isError: true, timestamp: 1,
		content: [toolImage, { type: "text", text: "Tool caption." }], details: "private tool record",
	};
	const history = normalizeContext({ systemPrompt: "System instructions stay in session setup.", messages: [
		{ role: "user", timestamp: 1, content: [
			{ type: "text", text: "First caption." }, image, { type: "text", text: "Second caption.", textSignature: "private signature" },
		] },
		{ ...previous, content: [
			{ type: "thinking", thinking: "private thought", thinkingSignature: "private signature" },
			{ type: "text", text: "Prior answer.", textSignature: "private signature" },
			{ type: "toolCall", name: square.name, id: "historical", arguments: { value: 7 }, thoughtSignature: "private signature" },
		] },
		toolResult, { role: "user", timestamp: 2, content: "Compare the images." },
	] });
	const replay = await streamAntigravity(model, history).result();
	assert.equal(replay.stopReason, "stop", replay.errorMessage);
	const wire = fixture.log().at(-1).prompt;
	assert.deepEqual(wire.filter((block: { type: string }) => block.type === "image"), [image, toolImage]);
	const data = JSON.stringify(wire);
	const order = ["First caption.", image.data, "Second caption.", "Prior answer.", square.name, "isError", toolImage.data, "Tool caption.", "Compare the images."];
	let position = -1;
	for (const value of order) {
		const next = data.indexOf(value, position + 1);
		assert.ok(next > position, `missing or out of order: ${value}`);
		position = next;
	}
	assert.doesNotMatch(data, /private (signature|thought|tool record)|System instructions stay/);
});

test("a learner's leading slash command reaches ACP as quoted lesson text", async t => {
	const fixture = useFixture(t);
	const text = "  /plan a lesson about fractions";
	const prompt = normalizeContext({ messages: [{ role: "user", timestamp: 1, content: text }] });
	const answer = await streamAntigravity(model, prompt).result();
	assert.equal(answer.stopReason, "stop", answer.errorMessage);
	const sent = fixture.log()[0].prompt;
	assert.equal(sent.length, 1);
	assert.equal(sent[0].type, "text");
	assert.ok(!sent[0].text.trimStart().startsWith("/"));
	assert.equal(JSON.parse(sent[0].text).text, text);
});

test("an empty answer with only a thought and a stdout tool intention ends in a visible error", async t => {
	useFixture(t, { reply: "", thought: "Consider the question.", stdoutToolOnly: true });
	const message = await streamAntigravity(model, toolQuestion).result();
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage!, /without an answer/i);
	assert.ok(message.content.every(block => block.type !== "toolCall"));
});

test("an empty ACP end_turn is valid after the waiting MCP client receives a successful tool result", async t => {
	const { fixture, assistant, result } = await parkedTool(t, {}, { reply: "" });
	const continued = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	const end = await streamAntigravity(model, continued).result();
	assert.equal(end.stopReason, "stop", end.errorMessage);
	assert.deepEqual(fixture.log().find(row => row.toolResult)?.toolResult.content, result.content);
});

test("a tool error delivered to MCP cannot turn an empty response into a successful answer", async t => {
	const { fixture, assistant, result } = await parkedTool(t, {}, { reply: "" });
	const failed = { ...result, isError: true };
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant, failed] });
	const message = await streamAntigravity(model, context).result();
	assert.equal(fixture.log().find(row => row.toolResult)?.toolResult.isError, true);
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage!, /without an answer/i);
});

test("a refused image in the held MCP result never reaches a text-only ACP session", async t => {
	const { fixture, assistant, result } = await parkedTool(t, {}, { image: false });
	result.content = [{ type: "image", mimeType: "image/png", data: "AQID" }];
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	let dispatches = 0;
	const message = await streamAntigravity(model, context, {}, () => { dispatches++; }).result();
	assert.equal(message.stopReason, "error");
	assert.equal(dispatches, 0);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
});

test("continuation dispatch uses the validated tool result even if a lifecycle subscriber changes the transcript", async t => {
	const { fixture, assistant, result } = await parkedTool(t);
	const original = [{ type: "text" as const, text: "Result for the held call." }];
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	const answer = await streamAntigravity(model, context, {}, () => {
		result.content[0] = { type: "text", text: "Subscriber edited the transcript." };
	}).result();
	assert.deepEqual(answer.content, original, answer.errorMessage);
	assert.deepEqual(fixture.log().find(row => row.toolResult)?.toolResult.content, original);
});

test("a withdrawn assistant tool turn cannot resume the held MCP call even with its genuine id and arguments", async t => {
	const { fixture, assistant, result } = await parkedTool(t, { sessionId: "lesson" });
	fixture.configure({ reply: "Replayed." });
	const changed = normalizeContext({ messages: [...toolQuestion.messages, { ...assistant, stopReason: "aborted" }, result] });
	const answer = await streamAntigravity(model, changed, { sessionId: "lesson" }).result();
	assert.deepEqual(answer.content, [{ type: "text", text: "Replayed." }]);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
	assert.equal(fixture.log().filter(row => row.prompt).length, 2);
});

test("an undeclared tool, a disabled tool and a stdout-only tool notification yield no Pi call", async t => {
	const fixture = useFixture(t, { toolCall: { name: "not_selected" }, stdoutToolOnly: true });
	const first = await streamAntigravity(model, toolQuestion).result();
	assert.equal(first.stopReason, "stop", first.errorMessage);
	assert.deepEqual(first.content, [{ type: "text", text: "Fixture Gemini response" }]);
	fixture.configure({ toolCall: mcpCall, stdoutToolOnly: true });
	const disabled = await streamAntigravity(model, toolQuestion, { toolChoice: "none" }).result();
	assert.equal(disabled.stopReason, "stop", disabled.errorMessage);
	assert.deepEqual(fixture.log().at(-1).mcpServers, []);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
});

test("a missing image capability rejects the request before inference", async t => {
	const fixture = useFixture(t, { image: false });
	const image = { type: "image" as const, data: "AQID", mimeType: "image/png" };
	const context = normalizeContext({ messages: [{ role: "user", content: [image], timestamp: 0 }] });
	let dispatches = 0;
	const request = () => { dispatches++; };
	const unavailable = await streamAntigravity(model, context, {}, request).result();
	assert.equal(unavailable.stopReason, "error");
	fixture.configure({ image: true });
	const textOnly = await streamAntigravity({ ...model, input: ["text"] }, context, {}, request).result();
	assert.equal(textOnly.stopReason, "error");
	assert.equal(dispatches, 0);
	assert.equal(fixture.log().length, 0);
});

test("denial at the continuation dispatch boundary withholds the tool result and retires its ACP session", async t => {
	const { fixture, assistant, result } = await parkedTool(t, {}, { parallelToolCalls: [mcpCall, mcpCall] });
	const continued = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	let attempts = 0;
	const denied = await streamAntigravity(model, continued, {}, () => {
		attempts++;
		throw Error("private denial detail");
	}).result();
	assert.equal(denied.stopReason, "error");
	assert.equal(attempts, 1);
	assert.deepEqual(denied.content, []);
	assert.doesNotMatch(denied.errorMessage!, /private denial detail/);
	fixture.configure({ reply: "Fresh after approval." });
	const later = await streamAntigravity(model, continued).result();
	assert.deepEqual(later.content, [{ type: "text", text: "Fresh after approval." }]);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
});

test("a typed error from another module instance keeps its code and only exposes the safe message on resume", async t => {
	const { assistant, result, fixture } = await parkedTool(t);
	const otherModule = new URL("../src/agent/antigravity/errors.ts?route=other", import.meta.url);
	const { AntigravityError } = await import(otherModule.href) as typeof import("../src/agent/antigravity/errors.ts");
	const error = new AntigravityError("auth_required");
	error.message = "private diagnostic from a different bundle";
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	const message = await streamAntigravity(model, context, {}, () => { throw error; }).result();
	assert.equal(message.stopReason, "error");
	assert.equal(antigravityErrorCode(message), "auth_required");
	assert.match(message.errorMessage!, /sign in/i);
	assert.doesNotMatch(message.errorMessage!, /private diagnostic/);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
});

function workerWithConsent(consentSignal: AbortSignal, release: () => void) {
	return createWorkerRequestScope((model, context, options) => {
		const workerSignal = options!.signal!;
		return streamAntigravity(model, context, { ...options, signal: AbortSignal.any([workerSignal, consentSignal]) }, undefined, {
			workerSignal, consentSignal, release,
		});
	});
}

test("worker handoff keeps an MCP call alive after request cleanup and releases its consent subscription on resume", async t => {
	const fixture = useFixture(t, { toolCall: mcpCall });
	let releases = 0;
	const consent = new AbortController();
	const scope = workerWithConsent(consent.signal, () => { releases++; });
	t.after(() => scope.close());
	const first = scope.streamFn(model, toolQuestion);
	for await (const _event of first) { /* consume the worker's terminal toolUse event */ }
	const assistant = await first.result();
	const call = assistant.content.find(block => block.type === "toolCall");
	assert.ok(call, assistant.errorMessage);
	assert.equal(releases, 0);
	fixture.configure({ reply: "Fresh worker." });
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant,
		{ role: "toolResult", toolName: call.name, toolCallId: call.id, timestamp: 1, isError: true,
			content: [{ type: "text", text: "The exercise needs another number." }] },
	] });
	const message = await scope.streamFn(model, context).result();
	assert.deepEqual(message.content, [{ type: "text", text: "The exercise needs another number." }]);
	assert.equal(fixture.log().find(row => row.toolResult)?.toolResult.isError, true);
	assert.equal(fixture.log().filter(row => row.prompt).length, 1);
	assert.equal(releases, 2);
});

test("revoking consent while the worker owns a parked client retires it before consent can be granted again", async t => {
	const fixture = useFixture(t, { toolCall: mcpCall });
	const consent = new AbortController();
	let released = false;
	const scope = workerWithConsent(consent.signal, () => { released = true; });
	t.after(() => scope.close());
	const first = scope.streamFn(model, toolQuestion);
	for await (const _event of first) { /* hand off the request to the worker */ }
	const assistant = await first.result();
	const call = assistant.content.find(block => block.type === "toolCall");
	assert.ok(call, assistant.errorMessage);
	assert.equal(released, false);
	consent.abort();
	assert.equal(released, true);
	fixture.configure({ reply: "Granted again." });
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant,
		{ role: "toolResult", toolName: call.name, toolCallId: call.id, timestamp: 1, isError: false, content: [{ type: "text", text: "Retired result." }] },
	] });
	const permitted = await streamAntigravity(model, context).result();
	assert.deepEqual(permitted.content, [{ type: "text", text: "Granted again." }], permitted.errorMessage);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
});

test("cancel and timeout each end a stalled inference with their own terminal reason", async t => {
	useFixture(t, { stallPrompt: true });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const reason of ["aborted", "timeout", "caller deadline"] as const) {
		const controller = new AbortController();
		let admit!: () => void;
		const admitted = new Promise<void>(resolve => { admit = resolve; });
		const stream = streamAntigravity(model, question, { signal: controller.signal, timeoutMs: 20_000 }, admit);
		await Promise.race([admitted, stream.result().then(message => assert.fail(message.errorMessage ?? "Expected an admitted prompt"))]);
		if (reason === "aborted") controller.abort();
		else if (reason === "caller deadline") controller.abort(new DOMException("Caller timed out", "TimeoutError"));
		else t.mock.timers.tick(20_000);
		const message = await stream.result();
		assert.equal(message.stopReason, reason === "aborted" ? "aborted" : "error");
		assert.match(message.errorMessage!, reason === "aborted" ? /cancelled/i : /timed out/i);
	}
});

test("the thirty-second setup deadline prevents prompt dispatch even with a longer inference timeout", async t => {
	const fixture = useFixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let dispatches = 0;
	const stream = streamAntigravity(model, question, { timeoutMs: 5 * 60_000 }, () => { dispatches++; });
	t.mock.timers.tick(30_000);
	const message = await stream.result();
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage!, /timed out/i);
	assert.equal(dispatches, 0);
	assert.equal(fixture.log().length, 0);
});

test("a parked MCP call stays alive past ten minutes and expires after thirty minutes without changing Claude Code's timeout", async t => {
	assert.equal(LIVE_PROCESS_IDLE_TIMEOUT_MS, 10 * 60_000);
	assert.equal(ANTIGRAVITY_IDLE_TIMEOUT_MS, 30 * 60_000);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stillLive = await parkedTool(t);
	t.mock.timers.tick(10 * 60_000 + 1);
	stillLive.fixture.configure({ reply: "Replayed too early." });
	const resumedContext = normalizeContext({ messages: [...toolQuestion.messages, stillLive.assistant, stillLive.result] });
	const resumed = await streamAntigravity(model, resumedContext).result();
	assert.deepEqual(resumed.content, [{ type: "text", text: "Result for the held call." }]);
	assert.equal(stillLive.fixture.log().filter(row => row.toolResult).length, 1);

	const expired = await parkedTool(t);
	t.mock.timers.tick(30 * 60_000);
	expired.fixture.configure({ reply: "Fresh after idle." });
	const expiredContext = normalizeContext({ messages: [...toolQuestion.messages, expired.assistant, expired.result] });
	const message = await streamAntigravity(model, expiredContext).result();
	assert.deepEqual(message.content, [{ type: "text", text: "Fresh after idle." }]);
	assert.equal(expired.fixture.log().filter(row => row.toolResult).length, 0);
});

for (const changed of ["session id", "arguments", "history", "reasoning", "tool schema"] as const) {
	test(`changing ${changed} closes the old ACP process before replay`, async t => {
		const initial = { sessionId: "lesson-a", reasoning: "high" } as const;
		const { fixture, assistant, result, call } = await parkedTool(t, initial);
		const pid = fixture.lifecycle().find(row => row.method === "session/prompt")?.pid;
		assert.ok(pid);
		fixture.configure({ reply: "Fresh lesson." });
		const revised = normalizeContext({ messages: [
			...toolQuestion.messages,
			...(changed === "history" ? [{ role: "user" as const, content: "New input.", timestamp: 1 }] : []),
			changed === "arguments" ? { ...assistant, content: [{ ...call, arguments: { value: 8 } }] } : assistant,
			result,
			...(changed === "tool schema" ? [{ role: "system" as const, content: "", timestamp: 2,
				toolsAdded: [{ ...square, parameters: Type.Object({ alternative: Type.String() }) }] }] : []),
		] });
		const resumed = await streamAntigravity(model, revised, {
			sessionId: changed === "session id" ? "lesson-b" : initial.sessionId,
			reasoning: changed === "reasoning" ? "low" : initial.reasoning,
		}).result();
		assert.deepEqual(resumed.content, [{ type: "text", text: "Fresh lesson." }], resumed.errorMessage);
		assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
		assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	});
}

test("parallel requests to the same MCP tool retain distinct Pi ids and each client request gets its own result", async t => {
	const fixture = useFixture(t, { parallelToolCalls: [mcpCall, { ...mcpCall, args: { value: 8 } }] });
	const ids: string[] = [];
	const agent = new Agent({
		streamFn: streamAntigravity,
		initialState: { model, systemPrompt: "Teach multiplication.", tools: [{ ...square, label: "Square", async execute(id, { value }) {
			ids.push(id);
			fixture.configure({ reply: "Fresh after mismatch." });
			return { content: [{ type: "text", text: String(value * value) }], details: {} };
		} }] },
	});
	await agent.prompt("Square seven and eight.");
	assert.equal(ids.length, 2);
	assert.equal(new Set(ids).size, 2);
	assert.equal(fixture.log().filter(row => row.toolResult).length, 2);
	const reply = agent.state.messages.at(-1);
	assert.ok(reply?.role === "assistant");
	assert.deepEqual(reply.content, [{ type: "text", text: "49 64" }], reply.errorMessage);
});

test("resuming a waiting call installs the new turn's timeout and detaches the previous request signal", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { assistant, result, controller } = await parkedTool(t, {}, { stallAfterToolResult: true });
	t.mock.timers.tick(5 * 60_000 + 1); // Pi can wait for an answer beyond the inference timeout.
	const context = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	let dispatches = 0;
	const stream = streamAntigravity(model, context, { timeoutMs: 25 }, () => { dispatches++; });
	controller.abort();
	t.mock.timers.tick(25);
	const message = await stream.result();
	assert.equal(dispatches, 1);
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage!, /timed out/i);
});

test("multi-chunk replay over 191 KiB seeds silently at low reasoning, blocks tools during seeding, and restores xhigh for the final chunk", async t => {
	const fixture = useFixture(t, {
		seedingThought: "Hidden seeding thought that must never leak.",
		seedingReply: "Hidden seeding reply that must never leak.",
		seedingToolCall: mcpCall,
		thought: "Visible final thought.",
		reply: "Visible final answer.",
	});
	const bigA = "A".repeat(95_000);
	const bigB = "B".repeat(95_000);
	const bigC = "C".repeat(50_000);
	const largeContext = normalizeContext({
		systemPrompt: "Teach AI engineering.",
		tools: [square],
		messages: [
			{ role: "user", content: "Start lesson.", timestamp: 1 },
			{ role: "toolResult", toolCallId: "r1", toolName: "read", isError: false, timestamp: 2, content: [{ type: "text", text: bigA }] },
			{ role: "toolResult", toolCallId: "r2", toolName: "read", isError: false, timestamp: 3, content: [{ type: "text", text: bigB }] },
			{ role: "toolResult", toolCallId: "r3", toolName: "read", isError: false, timestamp: 4, content: [{ type: "text", text: bigC }] },
			{ role: "toolResult", toolCallId: "q1", toolName: "ask_user_question", isError: false, timestamp: 5, content: [{ type: "text", text: "TAIL_LEARNER_GOAL" }] },
		],
	});

	let dispatches = 0;
	const stream = streamAntigravity(model, largeContext, { reasoning: "xhigh" }, () => { dispatches++; });
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	const reply = await stream.result();

	assert.equal(reply.stopReason, "stop", reply.errorMessage);
	assert.equal(dispatches, 1);
	assert.deepEqual(reply.content, [
		{ type: "thinking", thinking: "Visible final thought." },
		{ type: "text", text: "Visible final answer." },
	]);
	const allDeltas = events.filter((e): e is Extract<AssistantMessageEvent, { delta: string }> => "delta" in e).map(e => e.delta).join("");
	assert.doesNotMatch(allDeltas, /Hidden seeding/);

	const promptRows = fixture.log().filter(row => row.prompt);
	assert.ok(promptRows.length >= 2, `expected multi-chunk prompt turns, got ${promptRows.length}`);
	for (const row of promptRows) {
		assert.ok(acpPromptByteLength(row.prompt) <= MAX_ACP_PROMPT_BYTES);
	}
	for (const seed of promptRows.slice(0, -1)) {
		assert.equal(seed.effort, "low", "seeding turns should temporarily switch thought_level to low");
	}
	assert.equal(promptRows.at(-1).effort, "xhigh", "final active chunk should restore requested xhigh thought_level");
	assert.match(JSON.stringify(promptRows.at(-1).prompt), /TAIL_LEARNER_GOAL/);
	// Tool attempted during seeding must be denied by AcpPermissions and never admitted to Pi.
	assert.ok(fixture.log().some(row => row.permissionDenied === "square"));
	assert.equal(fixture.log().filter(row => row.toolResult).length, 0);
	// All chunks stayed inside a single ACP session process.
	assert.equal(fixture.lifecycle().filter(row => row.method === "session/new").length, 1);
});

test("multi-chunk replay hard-blocks direct MCP bridge tool calls during seeding even if permissions are bypassed", async t => {
	const fixture = useFixture(t, {
		seedingToolCall: { ...mcpCall, bypassPermission: true },
		reply: "Completed cleanly after blocked seeding call.",
	});
	const hugeContext = normalizeContext({
		tools: [square],
		messages: [{ role: "user", content: "X".repeat(200_000) + "\nTAIL_OK", timestamp: 1 }],
	});
	const reply = await streamAntigravity(model, hugeContext, { reasoning: "low" }).result();
	assert.equal(reply.stopReason, "stop", reply.errorMessage);
	assert.deepEqual(reply.content, [{ type: "text", text: "Completed cleanly after blocked seeding call." }]);
	const toolResults = fixture.log().filter(row => row.toolResult);
	assert.ok(toolResults.length >= 1 && toolResults.every(row => row.toolResult.isError === true));
});

test("cancelling during multi-chunk seeding aborts immediately without dispatching later chunks", async t => {
	const fixture = useFixture(t, { stallPromptIndex: 0 });
	const controller = new AbortController();
	const hugeContext = normalizeContext({
		messages: [{ role: "user", content: "Y".repeat(310_000), timestamp: 1 }],
	});
	const stream = streamAntigravity(model, hugeContext, { reasoning: "xhigh", signal: controller.signal });
	const deadline = Date.now() + 15_000;
	while (fixture.log().filter(row => row.prompt).length < 1 && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, 20));
	}
	assert.equal(fixture.log().filter(row => row.prompt).length, 1);
	controller.abort();
	const reply = await stream.result();
	assert.equal(reply.stopReason, "aborted");
	assert.equal(fixture.log().filter(row => row.prompt).length, 1, "must not dispatch chunk 2+ after cancellation");
});

test("usage_update populates per-step usage and cliContextWindow on toolUse turns and preserves detailed usage on end_turn", async t => {
	const { fixture, assistant, result } = await parkedTool(t, {}, {
		contextWindowSize: 1_048_576,
		usageUpdate: { used: 42_500, size: 1_048_576 },
		afterToolUsageUpdate: { used: 44_000, size: 1_048_576 },
		usage: { inputTokens: 86_500, outputTokens: 210, cachedReadTokens: 40_000, cachedWriteTokens: 0, thoughtTokens: 120, totalTokens: 86_710 },
	});
	const toolTurn = assistant as typeof assistant & Pick<LhMessage, "cliContextWindow">;
	assert.equal(toolTurn.cliContextWindow, 1_048_576);
	assert.equal(toolTurn.usage.input, 42_500);
	assert.equal(toolTurn.usage.totalTokens, 42_500);

	const continued = normalizeContext({ messages: [...toolQuestion.messages, assistant, result] });
	const final = await streamAntigravity(model, continued).result() as typeof assistant & Pick<LhMessage, "cliContextWindow">;
	assert.equal(final.stopReason, "stop", final.errorMessage);
	assert.equal(final.cliContextWindow, 1_048_576);
	assert.deepEqual(final.usage, {
		input: 86_500, output: 210, cacheRead: 40_000, cacheWrite: 0, reasoning: 120, totalTokens: 86_710,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	});
	assert.equal(fixture.log().filter(row => row.prompt).length, 1);
});
