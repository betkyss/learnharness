import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { assistantProseOf, failedOutputCallIds, type LhMessage } from "../core/native-messages.ts";

const reasonSchema = Type.Object({ reason: Type.Union([
	Type.Literal("clarification"), Type.Literal("plan_agreement"), Type.Literal("pause"), Type.Literal("lesson_complete"),
]) });

/** A successful terminal call is an explicit exception, not a prose heuristic. */
export const finishWithoutQuiz: AgentTool<typeof reasonSchema> = {
	name: "finish_without_quiz", label: "Finish without a quiz",
	description: "End a non-teaching reply after delivering the text. Never use to ask a question with a correct answer.",
	parameters: reasonSchema, executionMode: "sequential",
	async execute(_id, { reason }) {
		return { content: [{ type: "text", text: reason }], details: { reason }, terminate: true };
	},
};

export const QUIZ_STEP_RULE = `A lesson plan exists. End each teaching step with a valid quiz tool call, not a question in prose. Use predict before teaching, check after. A real choice about preferences or direction uses ask_user_question. Only when no teaching step is due, deliver your text and call finish_without_quiz with exactly one reason: clarification (a direct clarification only), plan_agreement (agreeing or revising the plan), pause (learner requested a pause), or lesson_complete (wrap-up). Never use an exception to pose a gradable question.`;

/** Only a clean, final prose response in THIS turn can be missing a card.
 * Tool batches, native/plugin questions, errors and explicit exceptions retain
 * their own completion, recovery and dismissal semantics. */
export function missingStepExplanation(turn: readonly LhMessage[]) {
	const end = turn.at(-1);
	if (end?.role !== "assistant" || end.stopReason !== "stop" || end.content.some(b => b.type === "toolCall")) return;
	// Include teaching delivered before a read or via send_to_user, never
	// learner answers, tool results, private reasoning or an earlier step.
	const boundary = turn.findLastIndex(m => m.role === "user" || (m.role === "toolResult" &&
		(m.toolName === "quiz" || m.toolName === "explain" || m.toolName === "ask_user_question" || !!m.lhQuestionOccurrence)));
	const step = turn.slice(boundary + 1);
	const failed = failedOutputCallIds(step);
	const text = step.flatMap(m => m.role === "assistant" && m.stopReason !== "aborted" && m.stopReason !== "error"
		? assistantProseOf(m, failed) : []).join("\n").trim();
	return text || undefined;
}
