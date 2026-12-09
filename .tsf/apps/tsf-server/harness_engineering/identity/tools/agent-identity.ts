// agent_identity: the agent's side of the Name field in Settings > Agent settings. Read its name, or set it.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["read", "set"] as const;

export function agentIdentityTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "agent_identity",
    description:
      "Your own name. read returns it; set changes it (one to three words, at most 40 characters). Set it when the engineer names you or asks you to name yourself. An empty name clears it.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "read or set." }),
      name: Type.Optional(Type.String({ description: "set: the new name." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "set", name: "Forge" },
    execute: async (args) => {
      if (args.action === "read") {
        const name = deps.settings.get().agentName;
        return toolText(name ? `Your name is ${name}.` : "You have no name yet.");
      }
      if (args.name === undefined) return toolError("set needs name.");
      try {
        const name = deps.settings.patch({ agentName: args.name }).agentName;
        return toolText(name ? `Your name is now ${name}. It shows in the agent panel, the message box and the top bar.` : "Your name is cleared.");
      } catch (error) {
        if (error instanceof SettingsError) return toolError(error.message);
        throw error;
      }
    },
  });
}
