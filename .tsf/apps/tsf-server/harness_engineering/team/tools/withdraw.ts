// team_withdraw (the Lead): take back a decision card you asked with team_ask when it no longer matters: the work moved
// on, someone else settled it, or the engineer answered it another way. The card closes with your reasoning, so the
// engineer sees why it went away. It wakes nobody.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { guarded } from "./common.ts";

export function teamWithdrawTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_withdraw",
    description:
      "Withdraw a decision card you asked with team_ask that no longer matters: the work moved on, a member settled it, or the engineer answered it another way. The card closes and shows your reasoning. Only while it still waits, and only a card you asked. Wakes nobody.",
    parameters: Type.Object({
      message: Type.String({ description: "The decision's message id, M-n (team_ask returned it; team_conversations read shows it)." }),
      reasoning: Type.String({ description: "One line on why it no longer matters, for the engineer." }),
    }),
    replay: "safe",
    example: { message: "M-14", reasoning: "The Engineer's retry worked, so there is nothing left to decide." },
    execute: async (args) =>
      guarded(() => {
        const message = deps.team.service.withdraw(args.message, deps.member.id, args.reasoning);
        return toolText(`Withdrew ${message.id} in ${message.conversationId}: "${message.decision?.question}". The card shows your reasoning.`, {
          conversation: message.conversationId,
          message: message.id,
        });
      }, ["team_conversations read <C-n> shows the decision ids."]),
  });
}
