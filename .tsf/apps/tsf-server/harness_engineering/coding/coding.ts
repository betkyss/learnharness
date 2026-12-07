// The coding extension: pi's default tools (read, write, edit, bash) from pi-durable, running in the agent's workspace.
// A bash call cut off by a restart comes back as interrupted instead of running twice.
import { CodingTools } from "@earendil-works/pi-durable/tools";
import type { ExtensionEntry } from "../../src/factory/deps.ts";

export function codingExtension(): ExtensionEntry {
  return {
    extension: CodingTools,
    title: "Coding tools",
    description: "pi's default tools: read, write, edit and bash, in the agent's workspace.",
  };
}
