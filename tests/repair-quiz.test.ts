import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
	createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, getCurrentTools,
	type FauxResponseStep, type ToolCall, type Usage,
} from "@earendil-works/pi-ai";
import type { PlanTree } from "../src/core/contracts.ts";

const data = mkdtempSync(join(tmpdir(), "lh-repair-quiz-"));
process.env.LH_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));

const { repairQuiz } = await import("../src/agent/repair-quiz.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { newUserMessage, pendingQuestionOf } = await import("../src/core/native-messages.ts");
const { acquireNativeWorkerRequest, configureWorkerRequestAdmission } = await import("../src/agent/worker-request-admission.ts");

const explanation = "У синуса $\\sin(2x)$ внутренний аргумент меняется вдвое быстрее $x$. По цепному правилу внешний наклон умножается на 2.";
const tree: PlanTree = {
	nodes: [{ id: "chain-rule", title: "Цепное правило" }, { id: "derivatives", title: "Производные" }],
	edges: [{ from: "derivatives", to: "chain-rule" }],
	version: 1,
};
const quiz = {
	type: "check",
	nodeId: "chain-rule",
	question: "Чему равна производная $\\sin(2x)$ по $x$?",
	options: [{ label: "$2\\cos(2x)$", value: "double" }, { label: "$\\cos(2x)$", value: "single" }],
	correctAnswer: "double",
	explanation: "Производная внутреннего аргумента $2x$ равна двум.",
};
const quizTurn = (args: ToolCall["arguments"] = quiz) =>
	fauxAssistantMessage(fauxToolCall("quiz", args, { id: "reused-provider-call" }), { stopReason: "toolUse" });

function fixture(step: FauxResponseStep, plan: PlanTree | null = tree) {
	const chatId = chatStore.createChat("TITLE_NOT_FOR_REPAIR").id;
	const old = newUserMessage("HISTORY_NOT_FOR_REPAIR");
	chatStore.saveMessages(chatId, [old]);
	if (plan) chatStore.saveTree(chatId, plan);
	const faux = createFauxCore({ models: [{ id: "session-model" }], tokenSize: { min: 64, max: 64 } });
	faux.setResponses([step, quizTurn()]);
	const usage: Usage[] = [];
	const controller = new AbortController();
	return {
		chatId, old, faux, usage, controller,
		opts: { chatId, chatStore, explanation, engine: { model: faux.getModel(), streamFn: faux.streamSimple },
			signal: controller.signal, onUsage: (u: Usage) => usage.push(u) },
	};
}

test("isolated repair produces one clean, pending native quiz from a TSF-like lesson", async () => {
	const f = fixture((context, _options, _state, model) => {
		assert.equal(model.id, "session-model");
		assert.deepEqual(getCurrentTools(context.messages).map(tool => tool.name), ["quiz"]);
		const inputs = context.messages.filter(message => message.role !== "system");
		assert.equal(inputs.length, 1);
		assert.equal(inputs[0]?.role, "user");
		assert.deepEqual(JSON.parse(inputs[0].content as string), { explanation, nodes: tree.nodes });
		return fauxAssistantMessage([
			fauxThinking("Private reasoning that must not be persisted"),
			fauxText("Surplus response prose"),
			{ ...fauxToolCall("quiz", { ...quiz, aside: "extra prose", options: [
				{ ...quiz.options[0]!, description: "leaks the answer" }, quiz.options[1]!,
			] }, { id: "reused-provider-call" }), thoughtSignature: "private signature" },
		], { stopReason: "toolUse", responseId: "isolated-provider-response" });
	});
	// Occupy the entire worker lane. Foreground repair must still dispatch.
	configureWorkerRequestAdmission(() => 1);
	const release = await acquireNativeWorkerRequest(f.controller.signal);
	try {
		const repaired = await repairQuiz({ ...f.opts, signal: AbortSignal.timeout(2_000) });
		assert.ok(repaired);
		assert.equal(repaired.role, "assistant");
		assert.equal(repaired.stopReason, "toolUse");
		assert.equal(repaired.model, "session-model");
		assert.equal(repaired.responseId, undefined);
		assert.notEqual(repaired.id, f.old.id);
		assert.equal(repaired.content.length, 1);
		const call = repaired.content[0];
		assert.equal(call?.type, "toolCall");
		assert.notEqual(call.id, "reused-provider-call");
		assert.deepEqual(call, { type: "toolCall", id: call.id, name: "quiz", arguments: quiz });
		assert.equal(pendingQuestionOf([f.old, repaired])?.toolCallId, call.id);
		assert.deepEqual(chatStore.getChat(f.chatId)?.messages, [f.old]);
		assert.equal(f.faux.state.callCount, 1);
		assert.deepEqual(f.usage, [repaired.usage]);

		const second = await repairQuiz(f.opts);
		assert.ok(second);
		assert.notEqual(second.id, repaired.id);
		assert.notEqual(pendingQuestionOf([second])?.toolCallId, call.id);
		assert.equal(f.faux.state.callCount, 2);
	} finally {
		release();
		configureWorkerRequestAdmission(() => 8);
	}
});

test("repair prompt bounds the explanation and plan context without truncating ids", async () => {
	const f = fixture(context => {
		const input = context.messages.find(message => message.role === "user");
		const data = JSON.parse(input?.content as string);
		assert.ok(data.explanation.endsWith(explanation));
		assert.ok(data.explanation.length < 20_000);
		assert.ok(data.nodes.length < 100);
		assert.deepEqual(data.nodes[0], tree.nodes[0]);
		assert.ok(data.nodes[1].title.length < 500);
		assert.ok(data.nodes.every((node: { id: string }) => node.id === quiz.nodeId || /^node-\d+$/.test(node.id)));
		return quizTurn();
	}, { ...tree, nodes: [tree.nodes[0]!, { id: "not-an-id-to-truncate".repeat(100), title: "Omitted" },
		...Array.from({ length: 100 }, (_, i) => ({ id: `node-${i}`, title: "T".repeat(2_000) }))] });
	assert.ok(await repairQuiz({ ...f.opts, explanation: "x".repeat(40_000) + explanation }));
});

const invalidTurns: [string, FauxResponseStep][] = [
	["missing required input", quizTurn({ ...quiz, explanation: null })],
	["non-schema input even if coerced by the tool", quizTurn({ ...quiz, options: JSON.stringify(quiz.options) })],
	["wrong correct answer key", quizTurn({ ...quiz, correctAnswer: "missing" })],
	["duplicate option values", quizTurn({ ...quiz, options: [quiz.options[0]!, { label: "Other", value: "double" }] })],
	["unknown live node", quizTurn({ ...quiz, nodeId: "missing" })],
	["blank question", quizTurn({ ...quiz, question: "   " })],
	["prose instead of a call", fauxAssistantMessage("No quiz emitted.")],
	["an unregistered tool", fauxAssistantMessage(fauxToolCall("plan_init", {}), { stopReason: "toolUse" })],
	["a quiz alongside an unregistered tool", fauxAssistantMessage([fauxToolCall("quiz", quiz), fauxToolCall("plan_init", {})], { stopReason: "toolUse" })],
	["duplicate quiz calls", fauxAssistantMessage([fauxToolCall("quiz", quiz, { id: "duplicate" }), fauxToolCall("quiz", quiz, { id: "duplicate" })], { stopReason: "toolUse" })],
	["truncated generation with a complete-looking call", { ...quizTurn(), stopReason: "length" }],
	["provider failure with a complete-looking call", { ...quizTurn(), stopReason: "error", errorMessage: "offline failure" }],
];
for (const [label, step] of invalidTurns) test(`repair drops ${label} without retrying`, async () => {
	const f = fixture(step);
	assert.equal(await repairQuiz(f.opts), undefined);
	assert.equal(f.faux.state.callCount, 1);
	assert.deepEqual(chatStore.getChat(f.chatId)?.messages, [f.old]);
});

test("a node removed after prompt construction cannot be used", async () => {
	const f = fixture(() => {
		chatStore.saveTree(f.chatId, { ...tree, edges: [], nodes: [tree.nodes[1]!] });
		return quizTurn();
	});
	assert.equal(await repairQuiz(f.opts), undefined);
	assert.equal(f.faux.state.callCount, 1);
});

test("no plan or an already aborted signal skips dispatch", async () => {
	const unplanned = fixture(quizTurn(), null);
	const cancelled = fixture(quizTurn());
	cancelled.controller.abort();
	for (const f of [unplanned, cancelled]) {
		assert.equal(await repairQuiz(f.opts), undefined);
		assert.equal(f.faux.state.callCount, 0);
		assert.deepEqual(f.usage, []);
	}
});

test("abort reaches an in-flight model request and never publishes or retries", async () => {
	let modelSignal: AbortSignal | undefined;
	const f = fixture((_context, options) => {
		modelSignal = options?.signal;
		f.controller.abort();
		return quizTurn();
	});
	assert.equal(await repairQuiz(f.opts), undefined);
	assert.ok(modelSignal?.aborted);
	assert.equal(f.faux.state.callCount, 1);
	assert.deepEqual(chatStore.getChat(f.chatId)?.messages, [f.old]);
});
