export const lessonBeforeQuiz = "Replace the placeholder before running the checks.";
export const lessonAfterQuiz = "The required command stays in the plan.";
export const quizDraftPreamble = "Wait — let me remove that duplicate prompt/meta-text at the end of my prose! I'll send the check as a tool call. Wait: let me check the quiz arguments carefully before calling!";

export const quizInput = {
	type: "check",
	nodeId: "inputs",
	toolSummary: "Check placeholder and template behavior",
	question: "What goes in `## Validation Commands`?\n\n```md\n<list commands>\n```",
	options: [{ value: "replace", label: "Use concrete checks" }, { value: "keep", label: "Keep the placeholder" }],
	explanation: "The placeholder is replaced by concrete checks.",
	correctAnswer: "replace",
};

// Reconstructed Markdown structure from the TAC 3 screenshots. All lesson
// and answer text here is synthetic, including the embedded code fence.
export const quizDraft = [
	"Arguments for `mcp_learnharness_quiz`:",
	"",
	'- `type`: `"check"`',
	'- `nodeId`: `"inputs"`',
	'- `toolSummary`: `"Check placeholder and template behavior"`',
	'- `question`: `"What goes in \\`## Validation Commands\\`?\\n\\n```md\\n<list commands>\\n```"`',
	"- `options`:",
	'  1. `value: "replace"`, `label`: `"Use concrete checks"`',
	'  2. `value: "keep"`, `label`: `"Keep the placeholder"`',
	'- `explanation`: `"The placeholder is replaced by concrete checks."`',
	'- `correctAnswer`: `"replace"`',
	"",
	"Let's call `mcp_learnharness_quiz` now.",
].join("\n");

export const quizExplanation = [
	"The `mcp_learnharness_quiz` tool accepts a `correctAnswer` field.",
	"Arguments for `mcp_learnharness_quiz`:",
	"",
	"- `question`: This field is what the learner sees.",
	"",
	"These are sample arguments for documentation:",
	"",
	quizDraft.slice(0, quizDraft.lastIndexOf("\n\n")),
	"",
	"Here is an example of the full draft format:",
	"",
	"~~~md",
	quizDraftPreamble,
	"",
	quizDraft,
	"~~~",
].join("\n");
