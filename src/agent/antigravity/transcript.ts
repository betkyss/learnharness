import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import { conversationForReuse } from "../claude-code/reuse-context.ts";
import type { AcpContent } from "./session.ts";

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

export function acpHistory(messages: Message[]): unknown[] {
	return messages.flatMap((message): unknown[] => message.role === "assistant"
		? [{ role: message.role, api: message.api, provider: message.provider, model: message.model,
			stopReason: message.stopReason, content: message.content }]
		: conversationForReuse([message]));
}
