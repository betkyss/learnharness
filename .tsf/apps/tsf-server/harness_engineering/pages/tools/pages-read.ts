// pages_read: the list on the left as a tree of folders and pages with their ids, or one page's html.
import { Type } from "@earendil-works/pi-ai";
import { ago, type Folder, type PageMeta } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

/** Folders first, then pages, indented two spaces per level. */
function treeText(folders: Folder[], pages: PageMeta[], parent: string | null = null, depth = 0): string[] {
  const pad = "  ".repeat(depth);
  return [
    ...folders
      .filter((f) => f.parent === parent)
      .flatMap((f) => [`${pad}folder ${f.id}: ${f.title}`, ...treeText(folders, pages, f.id, depth + 1)]),
    ...pages
      .filter((p) => p.folder === parent)
      .map((p) => `${pad}page ${p.id}: ${p.title}${p.tag ? ` [${p.tag}]` : ""} (version ${p.version}, updated ${ago(p.updatedAt)})${p.headline ? `: ${p.headline}` : ""}`),
  ];
}

export function pagesReadTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "pages_read",
    description: "List every folder and page as a tree with their ids (no id), or read one page's html (a page id). Call it before updating or deleting a page you have not seen.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "A page id, to read its html." })),
    }),
    replay: "safe",
    execute: async (args) => {
      if (!args.id) {
        const { folders, pages } = deps.pages.tree();
        return toolText(folders.length || pages.length ? treeText(folders, pages).join("\n") : "The list is empty.");
      }
      const page = deps.pages.get(args.id);
      if (!page) return toolError(`No page "${args.id}".`, ["Call pages_read without id to see the list."]);
      return toolText(`${page.title} (${page.id}, version ${page.version})\n\n${page.html}`);
    },
  });
}
