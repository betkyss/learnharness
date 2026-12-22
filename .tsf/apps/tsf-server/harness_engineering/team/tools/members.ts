// team_members: the roster. Every member, what it is doing now, its status line, its list in numbers, its tier, its
// cron entries on and its spend today.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { cardLine } from "./common.ts";

export function teamMembersTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_members",
    description:
      "The team's roster: each member's id, role, agent name and description, whether it is idle or working and on what, its status line, its list's label and counts, its tier, its cron entries on and its spend today.",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async () => {
      const lead = deps.team.lead;
      return toolText([`${deps.team.settings().name}, ${deps.team.cards().length} members, you are ${deps.member.id}.`, ...deps.team.cards().map((c) => cardLine(c, lead))].join("\n"));
    },
  });
}
