import { strict as assert } from "node:assert";
import test from "node:test";
import { passageIndex, renderBounds, rowEstimate } from "../components/transcript-window.ts";
import type { LhViewMessage } from "../src/core/view.ts";

const messages: LhViewMessage[] = [
	{ id: "learner", role: "user", parts: [] },
	{ id: "group", role: "assistant", parts: [
		{ type: "step-start", sourceMessageId: "tool" },
		{ type: "text", id: "first-t0", text: "Introduction" },
		{ type: "text", id: "first-t1", text: "Passage" },
	] },
];

test("history locates source and later Plan paragraphs inside projected groups", () => {
	for (const id of ["group", "tool", "first", "plan:first-t1"]) assert.equal(passageIndex(messages, id), 1);
	assert.equal(passageIndex(messages, "missing"), -1);
	assert.ok(messages.every(m => rowEstimate(m) > 0));
});

test("history keeps the viewport and both neighbors, with no row-count limit on short rows", () => {
	const sizes = Array<number>(200).fill(50);
	assert.deepEqual(renderBounds(sizes, 30, 60, 1000), { start: 10, end: 90 });
	assert.deepEqual(renderBounds(sizes, 0, 0, 1000), { start: 0, end: 30 });
	assert.deepEqual(renderBounds(sizes, 199, 199, 1000), { start: 179, end: 199 });
	sizes.fill(5000);
	assert.deepEqual(renderBounds(sizes, 95, 95, 1000), { start: 94, end: 96 });
});
