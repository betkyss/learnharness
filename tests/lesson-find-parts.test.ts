import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonFindParts } from "../components/lesson-find-parts.ts";
import { serializeCitation } from "../src/core/citations.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";
import type { LhViewMessage, LhViewPart } from "../src/core/view.ts";

const assistant = (...parts: LhViewPart[]): LhViewMessage => ({ id: "a", role: "assistant", parts });
const learner = (...parts: LhViewPart[]): LhViewMessage => ({ id: "u", role: "user", parts });
const text = (text: string) => ({ type: "text" as const, text });
const md = (text: string) => ({ text, markdown: true });
const plain = (text: string) => ({ text, markdown: false });
const answered = (toolName: string, answer: Partial<QuestionAnswerData>, input?: unknown): LhViewPart => ({
	type: `tool-${toolName}`, state: "output-available", input,
	output: { kind: "quiz", questionText: "Saved question", dontKnow: false, answers: [], answeredAt: "timestamp", ...answer },
});

const code = '```js\n  const pending = tasks.filter(task => task.active)\n```';
const table = "|Роль|Задача|\n|---|---|\n|Лидер|Назначение|";
const prose = `### Урок\n\n${table}\n\n${code}`;

test("keeps assistant prose, tables and code as ordered Markdown, not traces", () => {
	assert.deepEqual(lessonFindParts(assistant(
		{ type: "step-start" }, { type: "reasoning", text: "private reasoning" }, text(prose),
		{ type: "tool-read", state: "output-available", input: { path: "tool path" }, result: {
			content: [{ type: "text", text: "tool result" }], details: { private: "tool details" }, isError: false,
		} },
		{ type: "data-plan-block", data: "plan metadata" }, text(" \n "), { type: "step-start" }, text("Next **step**"),
	)), [md(prose), md("Next **step**")]);
});

test("joins actual learner text literally and uses only the visible labels of chips", () => {
	const citation = serializeCitation({ version: 1, chatId: "private chat id", messageId: "m", text: "Private tail",
		start: 0, end: 12, prefix: "private prefix", suffix: "", comment: "My comment" });
	assert.deepEqual(lessonFindParts(learner(text("  **literal** <input>"), { type: "image", data: "image bytes" },
		text("`/private/path/notes.md` " + citation))), [plain("  **literal** <input>\nnotes.md My comment")]);
	assert.deepEqual(lessonFindParts(learner({ type: "image", data: "image bytes" })), []);
});

test("never treats marker content in a user-role row as learner prose", () => {
	const steer = { ...learner(text("teacher-facing steer")), metadata: { subagentResult: {} } };
	assert.deepEqual(lessonFindParts(steer), []);
	assert.deepEqual(lessonFindParts(learner(text("teacher-facing handoff"), { type: "data-probe-handoff" })), []);
	assert.deepEqual(lessonFindParts(learner({ type: "data-compaction", data: { content: "compaction summary" } })), []);
	assert.deepEqual(lessonFindParts(learner({ type: "data-practice-thinking", data: { text: "disclosed only by the UI" } })), []);
});

test("projects a settled quiz or probe from the display call and preserves saved option order", () => {
	const input = Object.freeze({
		question: "Что **делать**?", details: table, correctAnswer: "start-id", explanation: "hidden why", nodeId: "node-id",
		options: Object.freeze([{ label: "Ждать", value: "wait-id" }, { label: code, value: "start-id" }]),
	});
	const output = {
		options: [{ index: 1, label: "legacy label" }, { index: 2, label: "Ждать" }],
		answers: [{ index: 1, label: "selection snapshot", value: "start-id" }],
		correct: true, confidence: 75, correctIndices: [1], explanation: "hidden snapshot why",
		readingThinking: "hidden reading", thinking: "hidden thinking",
	};
	for (const name of ["quiz", "probe"]) {
		assert.deepEqual(lessonFindParts(assistant(text("Before"), answered(name, output, input), text("After"))),
			[md("Before"), md(input.question), md(table), md(code), md("Ждать"), md("After")]);
	}
	assert.equal(output.options[0]?.label, "legacy label");
});

test("projects rendered ask descriptions and literal submitted answers", () => {
	const input = { question: "Pick a scope", details: "Details", options: [
		{ label: "First", description: "*First detail*" }, { label: "Second", description: "*Second detail*" },
	] };
	assert.deepEqual(lessonFindParts(assistant(answered("ask_user_question", {
		kind: "ask", options: [{ index: 1, label: "First" }, { index: 2, label: "Second" }],
		other: "**my scope**", text: "  a\n  b",
	}, input))), [md("Pick a scope"), md("Details"), md("First"), md("*First detail*"), md("Second"), md("*Second detail*"),
		plain("**my scope**"), plain("  a\n  b")]);

	for (const tool of ["explain", "recall"]) {
		const escapedCode = JSON.stringify(code).slice(1, -1);
		assert.deepEqual(lessonFindParts(assistant(answered(tool, {
			kind: "explain", text: "My `literal` answer", committed: "hidden model answer", note: "hidden legacy thinking",
		}, { question: escapedCode, correctAnswer: "Committed model answer", details: "Not rendered for explain" }))),
		[md(code), plain("My `literal` answer")]);
	}
});

test("uses saved display text for legacy inputs and skips pending, failed, and dismissed cards", () => {
	const saved = answered("quiz", { options: [{ index: 1, label: "Saved option" }], explanation: "Tucked why" }, { question: "invalid input" });
	assert.deepEqual(lessonFindParts(assistant(saved, { ...saved, state: "input-available" },
		{ ...saved, state: "input-streaming" }, { ...saved, state: "output-error", errorText: "validator secret" },
		answered("quiz", { dismissed: true, questionText: "Tucked prompt" }))), [md("Saved question"), md("Saved option")]);
});

test("signals unsupported rows instead of exposing arbitrary metadata or partially indexing them", () => {
	const quiz = answered("quiz", {});
	assert.equal(lessonFindParts(assistant(text("prose"), { ...quiz, pluginQuestion: { status: "unreadable" } })), null);
	assert.equal(lessonFindParts(assistant(text("prose"), { ...quiz, output: { arbitrary: "unknown output schema" } })), null);
	assert.equal(lessonFindParts(assistant({ ...quiz, output: { kind: "quiz", answers: [], options: [null] } })), null);
	assert.equal(lessonFindParts(learner({ type: "data-plugin-problem-submission", data: {} })), null);
});

test("projects long fixture-style groups without inspecting large read/grep payloads", () => {
	const steps: LhViewPart[] = [{ type: "tool-plan_init", state: "output-available" }];
	const toolText = "function task() {}\n".repeat(1450);
	for (let i = 1; i <= 139; i++) {
		steps.push({ type: "step-start" }, { type: i % 2 ? "tool-read" : "tool-grep", state: "output-available",
			result: { content: [text(toolText)], isError: false, details: {} } }, text(prose),
			answered("quiz", { questionText: `Что сделать на этапе ${i}?`, options: [{ index: 1, label: "Начать" }],
				explanation: "Условие выполнено." }));
	}
	const parts = lessonFindParts(assistant(...steps));
	assert.equal(parts?.length, 139 * 3);
	assert.deepEqual(parts?.slice(-3), [md(prose), md("Что сделать на этапе 139?"), md("Начать")]);
});
