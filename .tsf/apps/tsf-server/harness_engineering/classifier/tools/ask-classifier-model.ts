// ask_classifier_model: the agent writes typed questions about a state (text, JSON or files) and gets typed answers back
// from the classifier model. The call's cost comes back as its usage, so the run that made it holds it.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { usd } from "@tsf/shared";
import { defineAppTool, toolError } from "#durable";
import { answerLine, type ClassifierQuestion } from "#classifier";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

const FILE_CHARS = 20_000;
const MAX_FILES = 12;

/** The tool's questions as the classifier takes them, or the fix for the first bad one. */
export function toQuestions(
  list: readonly { id: string; type: "noul" | "choice" | "score"; instructions: string; options?: Record<string, string>; levels?: string[] }[],
): Record<string, ClassifierQuestion> | string {
  const questions: Record<string, ClassifierQuestion> = {};
  for (const q of list) {
    if (questions[q.id]) return `Question id ${q.id} is used twice.`;
    if (q.type === "choice") {
      if (!q.options || Object.keys(q.options).length < 2) return `Question ${q.id}: a choice needs at least two options.`;
      questions[q.id] = { type: "choice", instructions: q.instructions, criteria: q.options };
    } else if (q.type === "score") {
      if (!q.levels || q.levels.length < 2 || q.levels.length > 10) return `Question ${q.id}: a score needs 2 to 10 levels, lowest first.`;
      questions[q.id] = { type: "score", instructions: q.instructions, criteria: q.levels };
    } else questions[q.id] = { type: "noul", instructions: q.instructions };
  }
  return questions;
}

export function askClassifierModelTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "ask_classifier_model",
    description:
      "Ask the classifier model, a fast typed classifier, up to 8 questions about one state. noul answers yes/no as a probability, choice picks one of your options, score places the state on your ordered levels. Returns answers with probabilities and the cost.",
    parameters: Type.Object({
      state: Type.Optional(Type.String({ description: "The evidence: text or a JSON document. Name its fields so questions can refer to them." })),
      paths: Type.Optional(Type.Array(Type.String(), { description: `Files to add to the state as files.<path> (each clipped to ${FILE_CHARS} characters).` })),
      questions: Type.Array(
        Type.Object({
          id: Type.String({ description: "A stable id for your code, like is_flaky." }),
          type: StringEnum(["noul", "choice", "score"] as const),
          instructions: Type.String({ description: "The one judgment, referring to state fields in backticks." }),
          options: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "choice: option id to when it applies." })),
          levels: Type.Optional(Type.Array(Type.String(), { description: "score: 2 to 10 situations, lowest first." })),
        }),
        { minItems: 1, maxItems: 8 },
      ),
    }),
    replay: "safe",
    execute: async (args, api, ctx) => {
      const questions = toQuestions(args.questions);
      if (typeof questions === "string") return toolError(questions);
      let parsed: unknown = args.state ?? "";
      if (args.state) {
        try {
          parsed = JSON.parse(args.state);
        } catch {}
      }
      const state: Record<string, unknown> = { state: parsed };
      if (args.paths?.length) {
        if (args.paths.length > MAX_FILES) return toolError(`At most ${MAX_FILES} files per call; call ask_classifier_model again for the rest.`);
        const cwd = (await api.agent(ctx)).cwd ?? deps.config.paths.rootDir;
        const files: Record<string, string> = {};
        for (const p of args.paths) {
          const file = isAbsolute(p) ? p : resolve(cwd, p);
          if (!existsSync(file) || !statSync(file).isFile()) return toolError(`No file ${p}.`);
          files[p] = readFileSync(file, "utf8").slice(0, FILE_CHARS);
        }
        state.files = files;
      }
      let result;
      try {
        result = await deps.classifier.ask(state, questions, { record: false });
      } catch (error) {
        return toolError((error as Error).message);
      }
      const lines = Object.entries(result.answers).map(([id, a]) => answerLine(id, a, questions[id]));
      return {
        output: [{ type: "text", text: `${lines.join("\n")}\n${result.model}, ${result.ms}ms, ${usd(result.cost)}` }],
        details: { answers: result.answers as never, model: result.model, cost: result.cost },
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: result.cost, output: 0, cacheRead: 0, cacheWrite: 0, total: result.cost },
        },
      };
    },
  });
}
