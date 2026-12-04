// The tsf extension: agentic access parity. Everything the engineer can do in the interface, the agent can do with these
// tools: cron, settings, the context window, the screen, and traces.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { contextTool } from "./tools/context.ts";
import { cronTool } from "./tools/cron.ts";
import { settingsTool } from "./tools/settings.ts";
import { snippetsTool } from "./tools/snippets.ts";
import { themesTool } from "./tools/themes.ts";
import { tracesTool } from "./tools/traces.ts";
import { uiTool } from "./tools/ui.ts";

export function tsfExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "tsf",
      tools: [cronTool(deps), settingsTool(deps), snippetsTool(deps), themesTool(deps), contextTool(deps), uiTool(deps), tracesTool(deps)],
      sections: [fileSection("tsf", join(deps.config.harnessDir, "tsf", "prompt.md"), deps)],
    }),
    title: "Factory control",
    description: "tsf_cron, tsf_settings, tsf_snippets, tsf_themes, tsf_context, tsf_ui and tsf_traces: the agent can do anything you can do in this interface.",
  };
}
