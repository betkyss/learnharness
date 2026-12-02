import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { normalizeContext, type Message } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { discoverAntigravity, streamAntigravity } from "../src/agent/antigravity/index.ts";
import { acpPromptByteLength, acpPromptChunks, MAX_ACP_PROMPT_BYTES } from "../src/agent/antigravity/transcript.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// Opt in on the signed-in server. This consumes the personal Antigravity quota.
const enabled = process.env.LH_TEST_LIVE_ANTIGRAVITY === "1";
const redSquare = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC";

test("personal Gemini reads a synthetic image, calls the lesson tool and repeats its fresh MCP result", { skip: !enabled, timeout: 120_000 }, async t => {
	const models = await discoverAntigravity(t.signal);
	const model = models.find(m => m.input.includes("image") && m.id.includes("flash")) ?? models.find(m => m.input.includes("image"));
	assert.ok(model, "This account did not expose an image-capable Gemini through ACP.");
	const grade = "grade-" + randomBytes(8).toString("hex");
	const calls: string[] = [];
	const agent = new Agent({
		initialState: {
			model, thinkingLevel: model.thinkingLevelMap?.low ? "low" : "off",
			systemPrompt: "You are teaching a color lesson. Use the supplied check_color tool to grade the student's image. Answer with the exact code returned by the tool.",
			tools: [{
				name: "check_color", label: "Check the image color", description: "Grade the color identified in the image and return the verification code.",
				parameters: Type.Object({ color: Type.String({ description: "Lowercase English name of the image color." }) }),
				async execute(_id, { color }) {
					calls.push(color);
					return { content: [{ type: "text", text: grade }], details: {} };
				},
			}],
		},
		streamFn: (requestModel, context, options) => streamAntigravity(requestModel, context, { ...options, timeoutMs: 90_000, signal: t.signal }),
	});
	await agent.prompt("Look at the attached square. Call check_color with its color, then report the grade code.", [{ type: "image", mimeType: "image/png", data: redSquare }]);
	const answer = agent.state.messages.at(-1);
	assert.ok(answer?.role === "assistant");
	assert.equal(answer.stopReason, "stop", answer.errorMessage);
	assert.deepEqual(calls.map(value => value.toLowerCase()), ["red"], answer.content.filter(block => block.type === "text").map(block => block.text).join(" "));
	assert.ok(answer.content.some(block => block.type === "text" && block.text.includes(grade)), "Gemini did not receive the fresh tool result.");
	t.diagnostic(`${model.id} identified red and returned the tool result.`);
});

test("personal Gemini replays >230 KiB transcripts without truncation, reports usage_update on toolUse, and resumes cleanly", { skip: !enabled, timeout: 180_000 }, async t => {
	const models = await discoverAntigravity(t.signal);
	const model = models.find(m => m.thinkingLevelMap?.xhigh) ?? models[0];
	assert.ok(model, "No Gemini model discovered through ACP.");
	assert.equal(model.contextWindow, 1_048_576);

	const tailToken = "GOAL_TOKEN_" + randomBytes(6).toString("hex");
	const file1 = "FILE_1_HEADER\n" + "const sampleStep = (state) => ({ ok: true, step: state.n + 1 });\n".repeat(1_600) + "FILE_1_END\n";
	const file2 = "FILE_2_HEADER\n" + "# Deterministic note: verification checks learner progress reliably.\n".repeat(1_800) + "FILE_2_END\n";
	const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const messages: Message[] = [
		{ role: "user", content: "Start the lesson. Read the course files and ask my goal once.", timestamp: 1 },
		{
			role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: 2, usage: zeroUsage,
			content: [
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "lesson.md" } },
				{ type: "toolCall", id: "c2", name: "read", arguments: { path: "tools.md" } },
			],
		},
		{ role: "toolResult", toolCallId: "c1", toolName: "read", isError: false, timestamp: 3, content: [{ type: "text", text: file1 }] },
		{ role: "toolResult", toolCallId: "c2", toolName: "read", isError: false, timestamp: 4, content: [{ type: "text", text: file2 }] },
		{
			role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: 5, usage: zeroUsage,
			content: [{ type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "What is your goal for this lesson?" } }],
		},
		{
			role: "toolResult", toolCallId: "q1", toolName: "ask_user_question", isError: false, timestamp: 6,
			content: [{ type: "text", text: JSON.stringify({ answer: `My goal is ${tailToken}. Do not re-ask; call record_goal with exact token ${tailToken}.` }) }],
		},
	];
	const chunks = acpPromptChunks(messages);
	assert.ok(chunks.length >= 2);
	for (const chunk of chunks) assert.ok(acpPromptByteLength(chunk) <= MAX_ACP_PROMPT_BYTES);

	const recordGoal = { name: "record_goal", description: "Record the learner goal token.", parameters: Type.Object({ token: Type.String() }) };
	const systemPrompt = "You are a tutor. Never re-ask a question already answered in the transcript. Follow the instruction in the final tool result.";
	const controller = new AbortController();
	t.after(() => controller.abort());
	const signal = AbortSignal.any([t.signal, controller.signal]);
	const reasoning = model.thinkingLevelMap?.xhigh ? "xhigh" : model.thinkingLevelMap?.high ? "high" : undefined;

	const toolTurn = await streamAntigravity(model, normalizeContext({ systemPrompt, tools: [recordGoal], messages }), { reasoning, timeoutMs: 120_000, signal }).result() as
		Awaited<ReturnType<ReturnType<typeof streamAntigravity>["result"]>> & Pick<LhMessage, "cliContextWindow">;
	assert.equal(toolTurn.stopReason, "toolUse", toolTurn.errorMessage);
	assert.equal(toolTurn.cliContextWindow, 1_048_576);
	assert.ok(toolTurn.usage.input > 0 && toolTurn.usage.totalTokens > 0);
	const call = toolTurn.content.find(block => block.type === "toolCall");
	assert.ok(call && call.name === "record_goal");
	assert.equal(call.arguments.token, tailToken);

	const finalTurn = await streamAntigravity(model, normalizeContext({
		systemPrompt,
		tools: [recordGoal],
		messages: [...messages, toolTurn, { role: "toolResult", toolCallId: call.id, toolName: call.name, isError: false, timestamp: 7, content: [{ type: "text", text: "RECORDED_OK" }] }],
	}), { reasoning, timeoutMs: 120_000, signal }).result() as
		Awaited<ReturnType<ReturnType<typeof streamAntigravity>["result"]>> & Pick<LhMessage, "cliContextWindow">;
	assert.equal(finalTurn.stopReason, "stop", finalTurn.errorMessage);
	assert.equal(finalTurn.cliContextWindow, 1_048_576);
	assert.ok(finalTurn.usage.totalTokens > 0);
	t.diagnostic(`${model.id} replayed ${chunks.length} chunks, preserved tail token, reported toolUse usage=${toolTurn.usage.input}, and resumed cleanly.`);
});
