// tsf_context: the agent's side of the context window. Compact the conversation into a summary, or start a new context.
// Both land at the next turn boundary, so a call in the middle of a run finishes the run first.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

const ACTIONS = ["compact", "reset"] as const;

export function contextTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_context",
    description:
      "Manage your context window. compact summarizes the conversation in the background and places the summary at the next turn boundary. reset starts a new context after this turn: you forget this conversation, and it stays stored in traces. Reset only when the engineer asks.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "compact or reset." }),
      instructions: Type.Optional(Type.String({ description: "compact: what the summary must keep." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "compact", instructions: "Keep the open TODOs and the page ids." },
    execute: async (args) => {
      const agent = deps.agent();
      if (args.action === "compact") {
        const taskId = await agent.compact(args.instructions);
        return toolText(`Compacting in the background (task ${taskId}). The summary lands at the next turn boundary.`);
      }
      await agent.reset();
      return toolText("A new context starts after this turn. This conversation stays stored in traces.");
    },
  });
}
