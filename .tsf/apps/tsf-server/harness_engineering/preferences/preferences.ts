// The preferences extension: agents that learn. Four tools to create, read, update and delete what the engineer wants
// more or less of, the section that teaches them, and the section that carries the eager preferences loaded when this
// context started (see src/factory/preferences.ts for when it reloads).
import { join } from "node:path";
import { defineExtension, section } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { createPreferenceTool, deletePreferenceTool, readPreferencesTool, updatePreferenceTool } from "./tools/preferences.ts";

export function preferencesExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "preferences",
      tools: [createPreferenceTool(deps), readPreferencesTool(deps), updatePreferenceTool(deps), deletePreferenceTool(deps)],
      sections: [
        fileSection("preferences", join(deps.config.harnessDir, "preferences", "prompt.md"), deps),
        section("preferences-loaded", () => deps.preferences.section(), { tag: false }),
      ],
    }),
    title: "User preferences",
    description:
      "create_user_preference, read_user_preferences, update_user_preference and delete_user_preference: what the engineer wants more or less of, weighted 1x to 3x, loaded into the agent's context.",
  };
}
