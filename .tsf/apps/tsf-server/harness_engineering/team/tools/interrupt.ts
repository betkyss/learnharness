// team_interrupt (the Lead): stop a member's run, or steer it with a message that joins the run it is in.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { guarded, who } from "./common.ts";
import { refsSchema } from "./send.ts";

const ACTIONS = ["abort", "steer"] as const;

export function teamInterruptTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_interrupt",
    description:
      "Interrupt a member. abort stops its run now (text, when given, follows as a team message saying why). steer sends a team message that joins its current run instead of waiting for it to end. Use it when a member works on the wrong thing or the plan changed.",
    parameters: Type.Object({
      member: Type.String({ description: "The member id." }),
      action: StringEnum(ACTIONS, { description: "abort or steer." }),
      text: Type.Optional(Type.String({ description: "steer: the message. abort: why, sent after the stop." })),
      conversation: Type.Optional(Type.String({ description: "Post it in this conversation (C-n)." })),
      title: Type.Optional(Type.String({ description: "A new conversation's title, when there is no conversation." })),
      refs: refsSchema,
    }),
    enums: { action: ACTIONS },
    example: { member: "member-1", action: "steer", text: "Stop the page redesign. The engineer wants the numbers first.", conversation: "C-2" },
    execute: async (args, api) =>
      guarded(async () => {
        if (args.member === deps.member.id) return toolError("team_interrupt is for another member.");
        const m = deps.team.member(args.member);
        if (args.action === "steer" && !args.text?.trim()) return toolError("steer needs text: what it should do instead.");
        if (args.action === "abort") await deps.team.abort(args.member);
        if (!args.text?.trim()) return toolText(`Stopped ${who(deps, args.member)}'s run.`);
        const sent = deps.team.service.send({
          from: deps.member.id,
          to: [args.member],
          text: args.text,
          conversationId: args.conversation,
          title: args.title ?? (args.conversation ? undefined : `${args.action === "abort" ? "Stopped" : "Steer"}: ${m.entry.role}`),
          refs: args.refs,
          requestId: `tool:${deps.member.id}:${api.taskId}`,
          mode: args.action === "steer" ? "steer" : "followUp",
        });
        return toolText(
          `${args.action === "abort" ? "Stopped its run and told" : "Steered"} ${who(deps, args.member)} with ${sent.message.id} in ${sent.conversation.id}.`,
          { conversation: sent.conversation.id, message: sent.message.id },
        );
      }),
  });
}
