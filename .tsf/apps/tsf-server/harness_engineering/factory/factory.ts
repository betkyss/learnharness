// The factory extension: the agent's identity and mission, from prompt_engineering/agents/factory/SYSTEM_PROMPT.md, then
// every enabled snippet from settings.json. Always on. Everything the agent can do comes from the other extensions.
import { join } from "node:path";
import { defineExtension, section } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";

export function factoryExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "factory",
      sections: [
        fileSection("factory", join(deps.config.promptsDir, "agents", "factory", "SYSTEM_PROMPT.md"), deps),
        // Rendered on every request; nothing while no snippet is enabled. A broken snippet is logged and left out.
        section(
          "snippets",
          () => {
            try {
              return deps.snippets.render();
            } catch (error) {
              deps.log.warn("prompt.snippet_failed", { error: String(error) });
              return undefined;
            }
          },
          { tag: false },
        ),
      ],
    }),
    title: "Factory",
    description: "The agent's identity, mission and workspace, from SYSTEM_PROMPT.md, plus enabled snippets. Always on.",
    locked: true,
  };
}
