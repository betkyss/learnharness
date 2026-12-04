// ops: an example extension. A bundle of tools, a prompt section that teaches them, and an optional hook.
// Copy to .tsf/apps/tsf-server/harness_engineering/<name>/<name>.ts with the template prompt.md next to it and the
// tools in ./tools/, then add `opsExtension(deps)` to createExtensions() in harness_engineering/index.ts.
import { join } from "node:path";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { statusPageTool } from "./tools/status-page.ts";

export function opsExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      // kebab-case, unique. Settings > Harness and settings.agent.disabledExtensions use it.
      name: "ops",
      tools: [statusPageTool(deps)],
      // Read from prompt.md before every request: edit the file and the next request sees it.
      sections: [fileSection("ops", join(deps.config.harnessDir, "ops", "prompt.md"), deps)],
      // Hooks see every tool call of the agents that select this extension. This one blocks pushes to main.
      hooks: [
        hook(ToolTask, {
          beforeTool: (call) => {
            if (call.name !== "bash") return undefined;
            const command = String((call.arguments as { command?: unknown }).command ?? "");
            return /git\s+push\b.*\bmain\b/.test(command) ? { block: "ops: pushing to main is not allowed from the factory" } : undefined;
          },
        }),
      ],
    }),
    title: "Ops",
    description: "status_page and a guard against pushing to main.",
  };
}
