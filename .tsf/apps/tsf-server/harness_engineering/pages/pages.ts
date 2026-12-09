// The pages extension: the list on the left. Four tools to create, read, update and delete its folders and pages, and
// the prompt section that teaches the page kit.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { pagesCreateTool } from "./tools/pages-create.ts";
import { pagesDeleteTool } from "./tools/pages-delete.ts";
import { pagesReadTool } from "./tools/pages-read.ts";
import { pagesUpdateTool } from "./tools/pages-update.ts";
import { componentsStashTool } from "./tools/components-stash.ts";

export function pagesExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "pages",
      tools: [pagesReadTool(deps), pagesCreateTool(deps), pagesUpdateTool(deps), pagesDeleteTool(deps), componentsStashTool(deps)],
      sections: [fileSection("pages", join(deps.config.harnessDir, "pages", "prompt.md"), deps)],
    }),
    title: "Pages",
    description:
      "pages_read, pages_create, pages_update and pages_delete: the agent keeps the list on the left current. components_stash: the page-kit parts it reuses.",
  };
}
