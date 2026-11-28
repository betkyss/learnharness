import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { discoverAntigravity, streamAntigravity } from "../src/agent/antigravity/index.ts";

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
