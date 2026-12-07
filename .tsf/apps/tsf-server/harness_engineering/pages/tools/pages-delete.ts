// pages_delete: remove a page, or a folder with everything inside it.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { PageError } from "../../../src/factory/pages.ts";

export function pagesDeleteTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "pages_delete",
    description: "Delete a page by id, or a folder by id together with every folder and page inside it.",
    parameters: Type.Object({
      id: Type.String({ description: "The page or folder id." }),
    }),
    example: { id: "build-health" },
    execute: async (args) => {
      try {
        if (deps.pages.folder(args.id)) {
          const removed = deps.pages.deleteFolder(args.id);
          return toolText(`Deleted folder ${args.id}, ${removed.folders.length - 1} folders and ${removed.pages.length} pages inside it.`);
        }
        deps.pages.delete(args.id);
        return toolText(`Deleted page ${args.id}.`);
      } catch (error) {
        if (error instanceof PageError) return toolError(error.message, ["Call pages_read to see the list."]);
        throw error;
      }
    },
  });
}
