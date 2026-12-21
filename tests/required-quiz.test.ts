import { test } from "node:test";
import assert from "node:assert/strict";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { finishWithoutQuiz, missingStepExplanation } from "../src/agent/quiz-step.ts";
import { inputAppends, parseChatInput } from "../src/core/input-events.ts";
import { pendingQuizRepair, newUserMessage, sanitizeMessagesForClient, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

const text = "Достаточно ли сообщения Lead или нужно ждать расписания?";
const plain = { ...fauxAssistantMessage(fauxText(text), { stopReason: "stop" }), id: "explanation" };
const compact: LhMessage = { role: "custom", customType: "compaction", id: "compact", timestamp: 1, content: "previous steps", details: {}, display: false };
const result = (toolName: string): LhMessage => ({ role: "toolResult", id: `result-${toolName}`, toolCallId: toolName,
	toolName, timestamp: 1, isError: false, details: null, content: [{ type: "text", text: "not for repair" }] });

test("post-compaction text after a read needs a quiz; never feed the old answer or read results to the repair", () => {
	const prior = { ...plain, id: "prior", content: [fauxText("old step")] };
	assert.equal(missingStepExplanation([prior, compact, result("quiz"), result("read"), plain]), text);
	assert.equal(missingStepExplanation([newUserMessage("unrelated"), { ...plain, content: [fauxText("No punctuation")] }]), "No punctuation");
	const delivered = { ...plain, id: "delivered", content: [fauxToolCall("send_to_user", { message: text })] };
	assert.equal(missingStepExplanation([delivered, result("send_to_user"), { ...plain, content: [] }]), text);
	for (const stopReason of ["error", "aborted", "length"] as const)
		assert.equal(missingStepExplanation([{ ...plain, stopReason }]), undefined);
	for (const name of ["quiz", "ask_user_question", "explain", "plugin_question"]) {
		const called = { ...plain, content: [fauxText(text), fauxToolCall(name, {})] };
		assert.equal(missingStepExplanation([called, result(name)]), undefined);
	}
});

test("only four explicit non-teaching reasons are accepted, and the internal tool stays out of the transcript", async () => {
	for (const reason of ["clarification", "plan_agreement", "pause", "lesson_complete"] as const) {
		assert.ok(Value.Check(finishWithoutQuiz.parameters, { reason }));
		const ack = await finishWithoutQuiz.execute("finish", { reason });
		assert.equal(ack.terminate, true);
		const called = { ...plain, content: [fauxText("Pause"), fauxToolCall(finishWithoutQuiz.name, { reason })] };
		const messages = [called, result(finishWithoutQuiz.name)];
		assert.equal(missingStepExplanation(messages), undefined);
		assert.doesNotMatch(JSON.stringify(projectView(messages)), /finish_without_quiz/);
	}
	assert.equal(Value.Check(finishWithoutQuiz.parameters, { reason: "teaching" }), false);
});

test("manual repair survives reload and compaction but is stale after a later input or card; no learner append", () => {
	const saved: LhMessage[] = [{ ...plain, lhQuizRequired: true }, compact];
	const reloaded = sanitizeMessagesForClient(JSON.parse(JSON.stringify(saved)));
	assert.equal(pendingQuizRepair(reloaded)?.id, plain.id);
	assert.doesNotMatch(JSON.stringify(toLlmMessages(saved)), /lhQuizRequired/);
	const request = parseChatInput({ type: "retry-quiz", messageId: plain.id });
	assert.deepEqual(inputAppends({ messages: saved }, request), []);
	assert.throws(() => parseChatInput({ type: "retry-quiz" }));
	assert.throws(() => inputAppends({ kind: "practice", messages: saved }, request));
	for (const next of [newUserMessage("move on"), { ...plain, id: "card", content: [fauxToolCall("quiz", {})] }]) {
		const messages = [...saved, next];
		assert.equal(pendingQuizRepair(messages), undefined);
		assert.throws(() => inputAppends({ messages }, request));
	}
});

test("a single bounded finalization precedes stream settlement; Stop still reaches it", async () => {
	for (const abort of [true, false]) {
		let emit!: (event: AgentEvent) => void;
		const agent = { state: { messages: [plain] }, subscribe(fn: typeof emit) { emit = fn; },
			async continue() { for (let i = 0; i < 2; i++) emit({ type: "agent_end", messages: [plain] }); },
			abort() {} } as unknown as Agent;
		const gate = Promise.withResolvers<void>();
		const finishes: boolean[] = [];
		let attempts = 0;
		const handle = runPiTurn({ agent, beforeFinish: async (_messages, signal) => {
			attempts++;
			signal.addEventListener("abort", () => gate.resolve());
			await gate.promise;
		}, onFinish: (_messages, stopped) => finishes.push(stopped) });
		const done = new Response(handle.subscribe()).text();
		assert.deepEqual(finishes, []);
		if (abort) handle.abort(); else gate.resolve();
		assert.match(await done, /\[DONE\]/);
		assert.equal(attempts, 1);
		assert.deepEqual(finishes, [abort]);
	}
});
