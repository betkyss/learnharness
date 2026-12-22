import {
	answerForPresentation, citationLabel, filePathLabel, parseAskInput, parseComposerTokens, parseQuizInput,
	repairMathForDisplay, type LhViewMessage, type LhViewPart, type QuestionAnswerData,
} from "@/src/core";
import { isSubagentSteer } from "./transcript-rows";

type FindPart = { text: string; markdown: boolean };

// PathText renders these tokens as chip labels, not paths or citation payloads.
function learnerText(text: string): string {
	return parseComposerTokens(text).map(part => part.kind === "text" ? part.text
		: part.kind === "path" ? filePathLabel(part.path) : citationLabel(part.citation)).join("");
}

function pushText(parts: FindPart[], text: string | undefined, markdown: boolean) {
	if (text?.trim()) parts.push({ text, markdown });
}

/** A settled native card uses saved option order and learner text, with
 * model-authored prose recovered from the original call when possible. */
function appendAnswered(parts: FindPart[], part: LhViewPart): boolean {
	const saved = part.output as Partial<QuestionAnswerData> | null | undefined;
	if (!saved || (saved.kind !== "quiz" && saved.kind !== "ask" && saved.kind !== "explain")) return false;
	// The whole dismissed card lives behind a disclosure, not just its answer.
	if (saved.dismissed) return true;
	if (!Array.isArray(saved.answers) || saved.answers.some(answer => !answer)
		|| (saved.options != null && (!Array.isArray(saved.options)
			|| saved.options.some(option => !option || typeof option.label !== "string" || typeof option.index !== "number")))
		|| (saved.other != null && typeof saved.other !== "string")
		|| (saved.text != null && typeof saved.text !== "string")) return false;

	const answer = answerForPresentation(saved as QuestionAnswerData, part.input);
	if (typeof answer.questionText !== "string") return false;
	const ask = answer.kind === "ask" ? parseAskInput(part.input) : undefined;
	const details = ask?.details ?? (answer.kind === "quiz" ? parseQuizInput(part.input)?.details : undefined);
	// ToolContentResponse repairs legacy tool text before rendering Markdown.
	const markdown = (text?: string) => pushText(parts, text && repairMathForDisplay(text), true);
	markdown(answer.questionText);
	markdown(details);
	for (const option of answer.options ?? []) {
		markdown(option.label);
		markdown(ask?.options?.[option.index - 1]?.description);
	}
	if (answer.other) pushText(parts, learnerText(answer.other), false);
	if (answer.text) pushText(parts, learnerText(answer.text), false);
	// Why/Answer and both thinking channels depend on disclosure state, which
	// isn't in the view. Do not copy their saved bodies into the history index.
	return true;
}

/** Searchable lesson content in transcript order, without mounting a row.
 * `[]` means no in-scope text; `null` means a renderer/record needs a fallback.
 * The Markdown consumer must extract visible text, not search raw source. */
export function lessonFindParts(m: LhViewMessage): { text: string; markdown: boolean }[] | null {
	const parts: FindPart[] = [];
	if (m.role === "user") {
		if (isSubagentSteer(m) || m.parts.some(part => part.type === "data-probe-handoff"
			|| part.type === "data-subagent-artifact" || part.type === "data-subagent-aborted")) return parts;
		if (m.parts.length && m.parts.every(part => part.type.startsWith("data-"))) {
			// Unlike scaffolding markers, this can render a plugin-owned learner submission.
			return m.parts.some(part => part.type === "data-plugin-problem-submission") ? null : parts;
		}
		const text = m.parts.filter(part => part.type === "text").map(part => part.text).join("\n");
		pushText(parts, learnerText(text), false);
		return parts;
	}

	for (const part of m.parts) {
		// The renderer checks these annotations before native tool names. Their
		// content cannot be inferred safely from a raw tool input or result.
		if (part.pluginQuestion || part.pluginProblem) return null;
		switch (part.type) {
			case "text":
				pushText(parts, part.text, true);
				break;
			case "tool-quiz":
			case "tool-probe":
			case "tool-ask_user_question":
			case "tool-explain":
			case "tool-recall":
				// Pending questions belong to the dock; errors/retries are chrome.
				if (part.state === "output-available" && !appendAnswered(parts, part)) return null;
				break;
			// Reasoning, structural parts, plan/graph artifacts, and ordinary
			// tool traces are outside the searchable lesson content.
		}
	}
	return parts;
}
