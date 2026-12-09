// The identity extension: the factory agent's own name. One tool to read or set it, and the section that tells the agent
// who it is. The name shows in the agent panel, the message box and the top bar.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { agentIdentityTool } from "./tools/agent-identity.ts";

export function identityExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "identity",
      tools: [agentIdentityTool(deps)],
      sections: [fileSection("identity", join(deps.config.harnessDir, "identity", "prompt.md"), deps)],
    }),
    title: "Agent identity",
    description: "agent_identity: the agent reads or sets its own name, and names itself when you ask it to.",
  };
}
