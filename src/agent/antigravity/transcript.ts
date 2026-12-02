import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import { conversationForReuse } from "../claude-code/reuse-context.ts";
import type { AcpContent } from "./session.ts";

// agy acp truncates any single session/prompt payload at 191,583 bytes.
// Keep every dispatched prompt strictly within 145 KiB UTF-8 for safety margin.
export const MAX_ACP_PROMPT_BYTES = 145 * 1024;
const BLOCK_JOIN_OVERHEAD_BYTES = 2;
const PART_LABEL_RESERVE_BYTES = Buffer.byteLength("[Continued block part 999999/999999]\n", "utf8");

function seedHeader(part: number, total: number): string {
	return `[LearnHarness replay part ${part}/${total} — context only. Do NOT answer the user, do NOT summarize, and do NOT call any tools yet. More parts follow.]`;
}

function seedFooter(part: number, total: number): string {
	return `[End of part ${part}/${total}. Reply with "OK" only and wait for the remaining parts without calling any tools.]`;
}

function finalHeader(total: number): string {
	return `[LearnHarness replay part ${total}/${total} — final part of the conversation/input above.]`;
}

function finalFooter(total: number): string {
	return `[End of part ${total}/${total}. All earlier parts (1 through ${total - 1}) and this final part together form the complete conversation/input in exact order. Now continue normally and respond, calling tools if appropriate.]`;
}

const CHUNK_WRAPPER_RESERVE_BYTES = Math.max(
	Buffer.byteLength(seedHeader(999999, 999999), "utf8") + Buffer.byteLength(seedFooter(999999, 999999), "utf8"),
	Buffer.byteLength(finalHeader(999999), "utf8") + Buffer.byteLength(finalFooter(999999), "utf8"),
) + BLOCK_JOIN_OVERHEAD_BYTES * 2;

export function acpPromptByteLength(content: readonly AcpContent[]): number {
	let bytes = 0;
	let textBlocks = 0;
	for (const block of content) {
		if (block.type !== "text") continue;
		bytes += Buffer.byteLength(block.text, "utf8");
		textBlocks++;
	}
	return bytes + Math.max(0, textBlocks - 1) * BLOCK_JOIN_OVERHEAD_BYTES;
}

function isHighSurrogate(codeUnit: number): boolean {
	return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function splitUtf8(text: string, maxBytes: number): string[] {
	const pieces: string[] = [];
	let start = 0;
	while (start < text.length) {
		let low = start + 1;
		let high = text.length;
		let best = start + 1;
		while (low <= high) {
			const mid = (low + high) >>> 1;
			let candidate = mid;
			if (candidate < text.length && isHighSurrogate(text.charCodeAt(candidate - 1))) candidate--;
			if (candidate <= start) {
				low = mid + 1;
				continue;
			}
			if (Buffer.byteLength(text.slice(start, candidate), "utf8") <= maxBytes) {
				best = candidate;
				low = mid + 1;
			} else {
				high = mid - 1;
			}
		}
		if (best < text.length && isHighSurrogate(text.charCodeAt(best - 1))) best--;
		if (best <= start) {
			best = start + (isHighSurrogate(text.charCodeAt(start)) ? 2 : 1);
		}
		if (best < text.length) {
			const searchFrom = Math.max(start + Math.floor((best - start) / 2), best - 1024);
			const nl = text.lastIndexOf("\n", best - 1);
			if (nl >= searchFrom) best = nl + 1;
		}
		pieces.push(text.slice(start, best));
		start = best;
	}
	return pieces;
}

function contentBlocks(content: string | (TextContent | ImageContent)[]): AcpContent[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return content.map(block => block.type === "text"
		? { type: "text", text: block.text }
		: { type: "image", mimeType: block.mimeType, data: block.data });
}

// ACP receives one user prompt. Encode historical roles/arguments as data so
// newlines in learner text cannot introduce another transcript record.
export function acpPrompt(messages: Message[]): AcpContent[] {
	const conversation = messages.filter(message => message.role !== "system");
	if (conversation.length === 1 && conversation[0]?.role === "user") {
		return contentBlocks(conversation[0].content).map(block => {
			if (block.type === "text" && block.text.trimStart().startsWith("/")) {
				return { type: "text", text: JSON.stringify({ role: "user", ...block }) };
			}
			return block;
		});
	}

	const prompt: AcpContent[] = [];
	const appendRecord = (entry: object) => prompt.push({ type: "text", text: JSON.stringify(entry) });
	for (const message of conversation) {
		if (message.role === "assistant") {
			// Pi also drops abandoned generations when preparing provider messages.
			if (message.stopReason === "error" || message.stopReason === "aborted") continue;
			for (const block of message.content) {
				if (block.type === "text") appendRecord({ role: "assistant", type: "text", text: block.text });
				if (block.type === "toolCall") appendRecord({ role: "assistant", type: "toolCall", id: block.id, name: block.name, arguments: block.arguments });
			}
			continue;
		}
		const label = message.role === "toolResult"
			? { role: message.role, toolCallId: message.toolCallId, toolName: message.toolName, isError: message.isError }
			: { role: message.role };
		const blocks = contentBlocks(message.content);
		if (blocks.length === 0) appendRecord({ ...label, content: [] });
		for (const block of blocks) {
			if (block.type === "text") appendRecord({ ...label, type: "text", text: block.text });
			else {
				appendRecord({ ...label, type: "image" });
				prompt.push(block);
			}
		}
	}
	return prompt;
}

export function acpPromptChunks(messages: Message[], maxBytes = MAX_ACP_PROMPT_BYTES): AcpContent[][] {
	const blocks = acpPrompt(messages);
	if (acpPromptByteLength(blocks) <= maxBytes) return [blocks];

	const payloadBudget = maxBytes - CHUNK_WRAPPER_RESERVE_BYTES;
	const pieceBudget = payloadBudget - PART_LABEL_RESERVE_BYTES;
	if (pieceBudget < 64) throw new RangeError(`ACP chunk byte limit too small: ${maxBytes}`);

	const rawChunks: AcpContent[][] = [];
	let current: AcpContent[] = [];
	let currentBytes = 0;
	let currentTextCount = 0;

	const flush = () => {
		if (!current.length) return;
		rawChunks.push(current);
		current = [];
		currentBytes = 0;
		currentTextCount = 0;
	};

	for (const block of blocks) {
		if (block.type === "image") {
			current.push(block);
			continue;
		}
		const blockBytes = Buffer.byteLength(block.text, "utf8");
		const joinBytes = currentTextCount > 0 ? BLOCK_JOIN_OVERHEAD_BYTES : 0;
		if (currentBytes + joinBytes + blockBytes <= payloadBudget) {
			current.push(block);
			currentBytes += joinBytes + blockBytes;
			currentTextCount++;
			continue;
		}
		if (blockBytes <= payloadBudget) {
			flush();
			current.push(block);
			currentBytes = blockBytes;
			currentTextCount = 1;
			continue;
		}
		flush();
		const pieces = splitUtf8(block.text, pieceBudget);
		for (let i = 0; i < pieces.length; i++) {
			const labeled: AcpContent = { type: "text", text: `[Continued block part ${i + 1}/${pieces.length}]\n${pieces[i]!}` };
			const labeledBytes = Buffer.byteLength(labeled.text, "utf8");
			if (i < pieces.length - 1) {
				rawChunks.push([labeled]);
			} else {
				current.push(labeled);
				currentBytes = labeledBytes;
				currentTextCount = 1;
			}
		}
	}
	flush();

	const total = rawChunks.length;
	return rawChunks.map((chunk, index) => {
		const isFinal = index === total - 1;
		return [
			{ type: "text", text: isFinal ? finalHeader(total) : seedHeader(index + 1, total) },
			...chunk,
			{ type: "text", text: isFinal ? finalFooter(total) : seedFooter(index + 1, total) },
		];
	});
}

export function acpHistory(messages: Message[]): unknown[] {
	return messages.flatMap((message): unknown[] => message.role === "assistant"
		? [{ role: message.role, api: message.api, provider: message.provider, model: message.model,
			stopReason: message.stopReason, content: message.content }]
		: conversationForReuse([message]));
}
