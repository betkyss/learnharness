// team_status: set this member's one-line status. It shows on its switcher card, in the member chip and in
// team_members, and the Lead's catch-up job reads every change.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { MEMBER_STATES } from "@tsf/shared";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { guarded } from "./common.ts";

export function teamStatusTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_status",
    description:
      "Set your one-line status for the team: idle, working, waiting (on another member), needs-engineer, or done, with a short text. Set it at every milestone: when you start, when you wait, when you need the engineer, and when you are done.",
    parameters: Type.Object({
      state: StringEnum(MEMBER_STATES, { description: "idle, working, waiting, needs-engineer or done." }),
      text: Type.String({ description: "One short line: what you are doing or waiting on." }),
      conversation: Type.Optional(Type.String({ description: "The conversation (C-n) this is about." })),
    }),
    enums: { state: MEMBER_STATES },
    example: { state: "working", text: "Measuring mobile vs desktop at each checkout step", conversation: "C-4" },
    execute: async (args) =>
      guarded(() => {
        const line = deps.team.service.setStatus(deps.member.id, { state: args.state, text: args.text, conversationId: args.conversation });
        return toolText(`Status: ${line.state}, ${line.text}.`);
      }),
  });
}
