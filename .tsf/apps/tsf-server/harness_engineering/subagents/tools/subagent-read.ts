// subagent_read: one subagent's status, spend, time and answer, or the newest ones. It never waits: answers arrive as messages.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { subagentText } from "./subagent-run.ts";

export function subagentReadTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "subagent_read",
    description: "Read a subagent by id: its status, what it spent, how long it ran, and its answer. Without an id, the newest subagents.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "A subagent id, like sa-3." })),
    }),
    replay: "safe",
    execute: async (args) => {
      if (!args.id) {
        const list = deps.subagents.list(12);
        return toolText(list.length ? list.map((s) => subagentText(deps, s, false)).join("\n") : "No subagents yet.");
      }
      const info = deps.subagents.get(args.id);
      if (!info) return toolError(`No subagent "${args.id}".`, ["Call subagent_read without an id for the list."]);
      return toolText(subagentText(deps, info));
    },
  });
}
