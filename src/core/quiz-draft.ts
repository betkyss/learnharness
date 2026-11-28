import type { AssistantMessage } from "@earendil-works/pi-ai";

const QUIZ_TOOL_LABELS = ["`mcp_learnharness_quiz`", "mcp_learnharness_quiz"];
const HEADERS = QUIZ_TOOL_LABELS.map(tool => `Arguments for ${tool}:`);
const CLOSERS = QUIZ_TOOL_LABELS.map(tool => `Let's call ${tool} now.`);
const PREAMBLE_START = "Wait — let me remove that duplicate prompt/meta-text at the end of my prose!";
const PREAMBLE_END = "let me check the quiz arguments carefully before calling!";

const field = (name: string, value = "\\S") => new RegExp(`^ {0,3}[-*+] +(?:\`${name}\`|${name}):[ \\t]*${value}`);
const FIELDS_BEFORE_CHOICES = [
	field("type", '(?:`"check"`|"check"|check)[ \\t]*$'),
	field("nodeId"),
	field("toolSummary"),
	field("question"),
	field("options", "$"),
];
const CHOICE = /^[ \t]+\d+\. +`?value`?:[ \t]*.+?,[ \t]+`?label`?:[ \t]*\S/;
const EXPLANATION = field("explanation");
const CORRECT_ANSWER = field("correctAnswer", "");

type DraftTextState = "streaming" | "interrupted" | "complete" | "no-call";

export function settledDraftTextState(assistant: AssistantMessage): DraftTextState {
	const stop = assistant.stopReason;
	if (stop === "aborted" || stop === "error" || stop === "length") return "interrupted";
	return Array.isArray(assistant.content) && assistant.content.some(block => block?.type === "toolCall" && block.name === "quiz") ? "complete" : "no-call";
}

function skipBlankLines(lines: readonly string[], start: number): number {
	while (start < lines.length && !lines[start]!.trim()) start++;
	return start;
}

/** The observed draft is an ordered Markdown field list with nested choices.
 * During a stream, hold a candidate at the tail until a complete line rules
 * it out. A completed message needs the closing sentence. An interrupted
 * message can end inside the draft after the choices establish the format. */
function draftEnd(lines: readonly string[], start: number, state: DraftTextState): number | null {
	const end = lines.length;
	const streaming = state === "streaming";
	let next = skipBlankLines(lines, start + 1);
	for (const pattern of FIELDS_BEFORE_CHOICES) {
		if (!pattern.test(lines[next] ?? "")) return streaming && next >= end - 1 ? end : null;
		next = skipBlankLines(lines, next + 1);
	}
	const firstChoice = next;
	while (CHOICE.test(lines[next] ?? "")) next = skipBlankLines(lines, next + 1);
	const holdTail = streaming || (state === "interrupted" && next > firstChoice);
	if (next === firstChoice || !EXPLANATION.test(lines[next] ?? "")) {
		return holdTail && next >= end - 1 ? end : null;
	}
	next = skipBlankLines(lines, next + 1);
	if (!CORRECT_ANSWER.test(lines[next] ?? "")) return holdTail && next >= end - 1 ? end : null;

	next = skipBlankLines(lines, next + 1);
	const closer = lines[next]?.trim() ?? "";
	if (CLOSERS.includes(closer)) {
		const after = skipBlankLines(lines, next + 1);
		// A prose-only explanation can show the full example followed by a
		// discussion. The structured quiz corroborates a draft mid-lesson.
		return state === "no-call" && after < end ? null : after;
	}
	if (holdTail && next >= end - 1 && CLOSERS.some(label => label.startsWith(closer))) return end;
	return null;
}

interface TextRange { start: number; end: number }

function draftRanges(text: string, state: DraftTextState): TextRange[] {
	const streaming = state === "streaming";
	const lastLine = text.slice(text.lastIndexOf("\n") + 1).trim();
	const partialMarker = streaming && lastLine && (PREAMBLE_START.startsWith(lastLine) || HEADERS.some(header => header.startsWith(lastLine)));
	if (!text.includes("Arguments for") && !text.includes(PREAMBLE_START) && !partialMarker) return [];
	const offsets = [0];
	const lines = text.split("\n").map((line, i) => {
		offsets.push(offsets[i]! + line.length + 1);
		return line.replace(/\r$/, "");
	});
	const ranges: TextRange[] = [];
	let fence: string | undefined;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
		if (fence) {
			if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]) fence = undefined;
		} else if (marker && (marker[1]![0] === "~" || !marker[2]!.includes("`"))) {
			fence = marker[1];
		} else if (!/^(?: {4}|\t)/.test(line)) {
			const label = line.trim();
			// The stored TAC 3 turn includes this separate paragraph before the arguments.
			// Only join it to a verified draft, or hold it provisionally at the live tail.
			const paragraphStart = index === 0 || !lines[index - 1]!.trim();
			const startsPreamble = paragraphStart && label.startsWith(PREAMBLE_START);
			const next = startsPreamble ? skipBlankLines(lines, index + 1) : index;
			const headerIndex = startsPreamble && label.endsWith(PREAMBLE_END) ? next : index;
			const header = lines[headerIndex]?.trim() ?? "";
			if (HEADERS.includes(header)) {
				const end = draftEnd(lines, headerIndex, state);
				if (end !== null) {
					ranges.push({ start: offsets[index]!, end: offsets[end]! });
					index = end - 1;
					continue;
				}
			} else if (streaming && (
				headerIndex === lines.length - 1 && header && HEADERS.some(value => value.startsWith(header))
				|| startsPreamble && next === lines.length
				|| index === lines.length - 1 && paragraphStart && label && PREAMBLE_START.startsWith(label)
			)) {
				ranges.push({ start: offsets[index]!, end: text.length });
				break;
			}
		}
	}
	return ranges;
}

function omitRanges(text: string, ranges: readonly TextRange[], offset: number): string {
	let retained = "";
	let cursor = 0;
	for (const range of ranges) {
		if (range.end <= offset) continue;
		const start = Math.max(0, range.start - offset);
		if (start >= text.length) break;
		retained += text.slice(cursor, start);
		cursor = range.end - offset;
	}
	return retained + text.slice(cursor);
}

/** Filter a single delivered prose string, including legacy saved records. */
export function withoutQuizDraft(text: string, state: DraftTextState = "complete"): string {
	return omitRanges(text, draftRanges(text, state), 0);
}

/** A thought update can split a provider's prose between any two characters.
 * Read through those breaks, then map omissions back to the original text
 * blocks so transcript ids and all native blocks retain their positions. */
export function quizDraftTextParts(assistant: AssistantMessage, streaming = false): ReadonlyMap<number, string> {
	const changed = new Map<number, string>();
	let text = "";
	let blocks: Array<{ index: number; offset: number; text: string }> = [];
	const settled = settledDraftTextState(assistant);
	const flush = (state: DraftTextState) => {
		if (blocks.length === 0) return;
		const ranges = draftRanges(text, state);
		if (ranges.length > 0) for (const block of blocks) {
			const visible = omitRanges(block.text, ranges, block.offset);
			if (visible !== block.text) changed.set(block.index, visible);
		}
		blocks = [];
		text = "";
	};
	for (const [index, block] of assistant.content.entries()) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "toolCall") flush(settled);
		if (block.type !== "text") continue;
		if (text && !text.endsWith("\n")) {
			const firstLine = block.text.split("\n", 1)[0]!.trim();
			const previousLine = text.slice(text.lastIndexOf("\n") + 1).trim();
			if (HEADERS.includes(firstLine) || CLOSERS.includes(firstLine) || CLOSERS.includes(previousLine)) text += "\n";
		}
		blocks.push({ index, offset: text.length, text: block.text });
		text += block.text;
	}
	flush(streaming ? "streaming" : settled);
	return changed;
}
