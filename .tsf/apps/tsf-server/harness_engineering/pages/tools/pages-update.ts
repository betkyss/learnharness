// pages_update: change a page's title or html, rename a folder, or move either one.
import { Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { PageError } from "../../../src/factory/pages.ts";
import { pageOrigin } from "./pages-create.ts";

export function pagesUpdateTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "pages_update",
    description:
      'Change a page or a folder by id. Pages: a new title, the whole html, or exact edits. Both: move with folder (a folder id, or "" for the top of the list) and position (0 is first).',
    parameters: Type.Object({
      id: Type.String({ description: "The page or folder id." }),
      title: Type.Optional(Type.String()),
      html: Type.Optional(Type.String({ description: "page: replaces the whole body." })),
      edits: Type.Optional(
        Type.Array(Type.Object({ find: Type.String(), replace: Type.String() }), {
          description: "page: exact text replacements instead of the whole html. Each find must match once.",
        }),
      ),
      folder: Type.Optional(Type.String({ description: 'Move into this folder id, or "" for the top of the list.' })),
      position: Type.Optional(Type.Number({ description: "Order among its siblings, 0 is first." })),
      focus: Type.Optional(Type.Boolean({ description: "page: open it on the engineer's screen. Default false." })),
      tag: Type.Optional(Type.String({ description: 'page: the chip in the list; "" removes it.' })),
      headline: Type.Optional(Type.String({ description: 'page: the line under the title in the list; "" removes it.' })),
    }),
    example: { id: "build-health", edits: [{ find: "212", replace: "214" }] },
    execute: async (args) => {
      try {
        if (deps.pages.folder(args.id)) {
          if (args.html !== undefined || args.edits?.length) return toolError(`${args.id} is a folder; only pages have html.`);
          const folder = deps.pages.updateFolder(args.id, { title: args.title, parent: args.folder, position: args.position }, "agent");
          return toolText(`Updated folder "${folder.title}" (${folder.id}).`, { folder: folder.id });
        }
        if (args.html === undefined && !args.edits?.length && !args.title && args.folder === undefined && args.position === undefined && args.tag === undefined && args.headline === undefined)
          return toolError("Nothing to change: pass title, html, edits, folder, position, tag or headline.");
        const page = deps.pages.update(
          args.id,
          { title: args.title, html: args.html, edits: args.edits, folder: args.folder, position: args.position, tag: args.tag, headline: args.headline, origin: pageOrigin(deps) },
          "agent",
        );
        if (args.focus) deps.ui({ action: "focus", id: page.id });
        return toolText(`Updated page "${page.title}" (${page.id}) to version ${page.version}.`, { page: page.id, version: page.version });
      } catch (error) {
        if (error instanceof PageError) return toolError(error.message, ["Call pages_read to see the list."]);
        throw error;
      }
    },
  });
}
