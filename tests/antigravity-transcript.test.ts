import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { acpPrompt, acpPromptByteLength, acpPromptChunks, MAX_ACP_PROMPT_BYTES } from "../src/agent/antigravity/transcript.ts";

test("MAX_ACP_PROMPT_BYTES stays strictly within 145 KiB UTF-8", () => {
	assert.equal(MAX_ACP_PROMPT_BYTES, 145 * 1024);
});

test("short transcripts under the budget emit a single unchanged prompt with zero wrapper overhead", () => {
	const messages: Message[] = [
		{ role: "user", content: "Explain recursion.", timestamp: 1 },
		{
			role: "assistant",
			api: "antigravity-acp",
			provider: "antigravity",
			model: "gemini-fixture-pro",
			stopReason: "stop",
			timestamp: 2,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "text", text: "A function calling itself." }],
		},
		{ role: "user", content: "Give an example.", timestamp: 3 },
	];
	const chunks = acpPromptChunks(messages);
	assert.equal(chunks.length, 1);
	assert.deepEqual(chunks[0], acpPrompt(messages));
});

test("multi-message replays over 191 KiB partition into <= 145 KiB chunks preserving order and tail answers verbatim", () => {
	const bigReadA = "A".repeat(90_000) + "\nEND_FILE_A";
	const bigReadB = "B".repeat(90_000) + "\nEND_FILE_B";
	const bigReadC = "C".repeat(60_000) + "\nEND_FILE_C";
	const messages: Message[] = [
		{ role: "user", content: "Start lesson AI3-1.", timestamp: 1 },
		{ role: "toolResult", toolCallId: "r1", toolName: "read", isError: false, timestamp: 2, content: [{ type: "text", text: bigReadA }] },
		{ role: "toolResult", toolCallId: "r2", toolName: "read", isError: false, timestamp: 3, content: [{ type: "text", text: bigReadB }] },
		{ role: "toolResult", toolCallId: "r3", toolName: "read", isError: false, timestamp: 4, content: [{ type: "text", text: bigReadC }] },
		{ role: "toolResult", toolCallId: "q1", toolName: "ask_user_question", isError: false, timestamp: 5, content: [{ type: "text", text: '{"answer":"My concrete goal is building reliable agents."}' }] },
	];

	const chunks = acpPromptChunks(messages);
	assert.ok(chunks.length >= 2, `expected >= 2 chunks, got ${chunks.length}`);
	for (const chunk of chunks) {
		assert.ok(acpPromptByteLength(chunk) <= MAX_ACP_PROMPT_BYTES, `chunk exceeded budget: ${acpPromptByteLength(chunk)}`);
		const firstText = chunk.find((block) => block.type === "text");
		assert.ok(firstText && !firstText.text.trimStart().startsWith("/"));
	}

	const serialized = chunks.map((chunk) => chunk.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
	// Seeding chunks instruct context-only + no tools; final chunk activates normal response.
	for (const seed of serialized.slice(0, -1)) {
		assert.match(seed, /do not call any tools/i);
	}
	assert.match(serialized.at(-1)!, /final part/i);

	// Every milestone survives in exact order without loss.
	const combined = serialized.join("\n");
	const markers = ["Start lesson AI3-1.", "END_FILE_A", "END_FILE_B", "END_FILE_C", "My concrete goal is building reliable agents."];
	let pos = -1;
	for (const marker of markers) {
		const next = combined.indexOf(marker, pos + 1);
		assert.ok(next > pos, `missing or out-of-order marker: ${marker}`);
		pos = next;
	}
});

test("single oversized text block over 145 KiB splits cleanly across chunks without losing UTF-8 or surrogate pairs", () => {
	// Mix ASCII, 2-byte Cyrillic, and 4-byte emoji (surrogate pairs in UTF-16).
	const unit = "Привет 🚀 line-data-0123456789\n";
	const huge = "BEGIN_HUGE\n" + unit.repeat(6_000) + "TAIL_HUGE_SENTINEL";
	assert.ok(Buffer.byteLength(huge, "utf8") > 200_000);
	const messages: Message[] = [{ role: "user", content: huge, timestamp: 1 }];

	const chunks = acpPromptChunks(messages);
	assert.ok(chunks.length >= 2);
	const reconstructed: string[] = [];
	for (const chunk of chunks) {
		assert.ok(acpPromptByteLength(chunk) <= MAX_ACP_PROMPT_BYTES);
		for (const block of chunk) {
			if (block.type !== "text") continue;
			// Ensure no unpaired UTF-16 surrogates.
			assert.equal(Buffer.from(block.text, "utf8").toString("utf8"), block.text);
			const match = /^\[Continued block part (\d+)\/(\d+)\]\n([\s\S]*)$/.exec(block.text);
			if (match) reconstructed.push(match[3]!);
		}
	}
	assert.equal(reconstructed.join(""), huge);
});

test("mixed text and images preserve exact order across chunk boundaries", () => {
	const img1 = { type: "image" as const, mimeType: "image/png", data: "AQID" };
	const img2 = { type: "image" as const, mimeType: "image/jpeg", data: "BAUG" };
	const messages: Message[] = [
		{ role: "user", timestamp: 1, content: [{ type: "text", text: "FIRST_" + "x".repeat(600) }, img1, { type: "text", text: "MIDDLE_" + "y".repeat(600) }] },
		{ role: "toolResult", toolCallId: "t1", toolName: "pdf_render", isError: false, timestamp: 2, content: [img2, { type: "text", text: "AFTER_IMG2_" + "z".repeat(600) }] },
	];

	const chunks = acpPromptChunks(messages, 1024);
	assert.ok(chunks.length >= 3);
	for (const chunk of chunks) {
		assert.ok(acpPromptByteLength(chunk) <= 1024);
	}

	const flat = chunks.flat();
	assert.deepEqual(flat.filter((b) => b.type === "image"), [img1, img2]);
	const serialized = JSON.stringify(flat);
	const order = ["FIRST_", img1.data, "MIDDLE_", img2.data, "AFTER_IMG2_"];
	let pos = -1;
	for (const marker of order) {
		const next = serialized.indexOf(marker, pos + 1);
		assert.ok(next > pos, `out of order: ${marker}`);
		pos = next;
	}
});
