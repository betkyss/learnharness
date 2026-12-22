// team_ask (the Lead): ask the engineer to decide. The message carries a decision the conversation's center shows as
// a card with its own answer controls: yes or no, one of a few options, several options, or an amount on a slider, each
// with Other for the engineer's own words. It returns at once; the answer comes back as the engineer's message.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { DECISION_KINDS, engineerName } from "@tsf/shared";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { TeamError } from "../../../src/team/settings.ts";
import { guarded } from "./common.ts";
import { refsSchema } from "./send.ts";

export function teamAskTool(deps: FactoryDeps) {
  const human = () => engineerName(deps.team.settings()) || "the engineer";
  return defineAppTool({
    name: "team_ask",
    description:
      "Ask the engineer to decide, as a decision card in the conversation: pick the kind that fits the answer you need. yes-no for a go or no-go, choice for one of 2 to 8 options, multi when several options can be picked, amount for a number on a slider (min, max, step, default, unit). The engineer can always answer Other in their own words. `text` gives the context in a few lines (numbers, what each answer leads to); `question` is the one question on the card. Continue a conversation with `conversation`, or start one with a title. Returns at once: the answer arrives later as the engineer's message, so end your turn.",
    parameters: Type.Object({
      question: Type.String({ description: "The one question the engineer answers, in a sentence." }),
      kind: StringEnum(DECISION_KINDS, { description: "yes-no, choice, multi or amount." }),
      text: Type.String({ description: "The context above the card, in markdown: what you found, and what each answer leads to. Short." }),
      options: Type.Optional(Type.Array(Type.String(), { description: "choice and multi: 2 to 8 short options." })),
      min: Type.Optional(Type.Number({ description: "amount: the slider's lowest value. Default 0." })),
      max: Type.Optional(Type.Number({ description: "amount: the slider's highest value. Default 100." })),
      step: Type.Optional(Type.Number({ description: "amount: the precision, like 1, 0.5 or 5. Default 1." })),
      default: Type.Optional(Type.Number({ description: "amount: where the slider starts, your suggestion. Default min." })),
      unit: Type.Optional(Type.String({ description: 'amount: the unit it shows, like "%", "$" or "days".' })),
      blocking: Type.Optional(Type.Boolean({ description: "Default true: you wait on the answer, and if the engineer closes the card unanswered you are told. False when you can go on without it: closing it then tells you nothing." })),
      conversation: Type.Optional(Type.String({ description: "Ask in this conversation (C-n). Leave out to start a new one." })),
      title: Type.Optional(Type.String({ description: "A new conversation's title: a few words for the decision." })),
      refs: refsSchema,
    }),
    replay: "safe",
    example: { conversation: "C-1", kind: "yes-no", question: "Hand the slow generations to the Engineer?", text: "Analytics confirmed it: median generation time is up 55% in 7 days." },
    execute: async (args, api) =>
      guarded(() => {
        const done = args.conversation ? deps.team.service.get(args.conversation) : undefined;
        if (done?.status === "done") throw new TeamError(`${done.id} is done. Reopen it first (team_conversations reopen), or ask in a new conversation.`);
        const { conversation, message, duplicate } = deps.team.service.send({
          from: deps.member.id,
          to: ["engineer"],
          text: args.text,
          conversationId: args.conversation,
          title: args.title,
          refs: args.refs,
          requestId: `tool:${deps.member.id}:${api.taskId}`,
          decision: { kind: args.kind, question: args.question, options: args.options, min: args.min, max: args.max, step: args.step, default: args.default, unit: args.unit, blocking: args.blocking },
        });
        return toolText(
          `${duplicate ? "Already asked" : "Asked"} ${human()} to decide in ${conversation.id} "${conversation.title}" (${message.id}): "${message.decision?.question}". The answer arrives as their message; end your turn and do not wait.`,
          { conversation: conversation.id, message: message.id },
        );
      }, ["team_conversations list shows the open conversations."]),
  });
}
