// subagent_stop: stop a running subagent. What it said so far is kept as its answer.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SubagentError } from "../../../src/factory/subagents.ts";
import { subagentText } from "./subagent-run.ts";

export function subagentStopTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "subagent_stop",
    description: "Stop a running subagent by id. What it said so far is kept as its answer.",
    parameters: Type.Object({ id: Type.String({ description: "A subagent id, like sa-3." }) }),
    execute: async (args) => {
      try {
        return toolText(subagentText(deps, await deps.subagents.stop(args.id, "agent")));
      } catch (error) {
        if (error instanceof SubagentError) return toolError(error.message);
        throw error;
      }
    },
  });
}
