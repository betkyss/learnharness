// The images extension: image_create and image_edit through OpenRouter's Images API, and the prompt section that says
// how to use them in pages and what they cost.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { fileSection } from "../section.ts";
import { imageCreateTool } from "./tools/image-create.ts";
import { imageEditTool } from "./tools/image-edit.ts";

export function imagesExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "images",
      tools: [imageCreateTool(deps), imageEditTool(deps)],
      sections: [fileSection("images", join(deps.config.harnessDir, "images", "prompt.md"), deps)],
    }),
    title: "Images",
    description: "image_create and image_edit: the agent generates and edits images through OpenRouter (GPT Image 2.5 Sunburst by default).",
  };
}
