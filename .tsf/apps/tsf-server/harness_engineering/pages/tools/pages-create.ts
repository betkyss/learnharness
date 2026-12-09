// pages_create: add a page (a living HTML panel) or a folder to the list on the left.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { PageError, type PageOrigin } from "../../../src/factory/pages.ts";

/** The run writing a page right now, and the job run that asked for it: the page header shows its cost. */
export function pageOrigin(deps: FactoryDeps): PageOrigin | undefined {
  const origin = deps.agent().origin();
  return origin ? { runId: origin.runId, ...(origin.jobRunId !== undefined ? { jobRunId: origin.jobRunId } : {}) } : undefined;
}

const KINDS = ["page", "folder"] as const;

export function pagesCreateTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "pages_create",
    description:
      "Create a page (title and html: a panel the engineer sees in the center) or a folder (kind folder and title) in the list on the left. folder puts either inside a folder.",
    parameters: Type.Object({
      kind: Type.Optional(StringEnum(KINDS, { description: "page (default) or folder." })),
      title: Type.String({ description: "Short title, two or three words." }),
      html: Type.Optional(Type.String({ description: "page: body HTML using the kit. Required for a page." })),
      folder: Type.Optional(Type.String({ description: "The folder id to put it in. Leave out for the top of the list." })),
      id: Type.Optional(Type.String({ description: "Kebab-case id, unique across pages and folders. Made from the title when left out." })),
      focus: Type.Optional(Type.Boolean({ description: "page: open it on the engineer's screen. Default true." })),
      tag: Type.Optional(Type.String({ description: 'page: a one-word chip in the list, such as "daily" or "question".' })),
      headline: Type.Optional(Type.String({ description: "page: one line under the title in the list, the main finding." })),
    }),
    enums: { kind: KINDS },
    example: { title: "Build health", html: '<div class="grid"><div class="card stat"><div class="label">Tests</div><div class="value ok">212</div></div></div>' },
    execute: async (args) => {
      try {
        if (args.kind === "folder") {
          const folder = deps.pages.createFolder({ id: args.id, title: args.title, parent: args.folder }, "agent");
          return toolText(`Created folder "${folder.title}" (${folder.id}).`, { folder: folder.id });
        }
        if (!args.html) return toolError("A page needs html.");
        const page = deps.pages.create(
          { id: args.id, title: args.title, html: args.html, folder: args.folder, tag: args.tag, headline: args.headline, origin: pageOrigin(deps) },
          "agent",
        );
        if (args.focus !== false) deps.ui({ action: "focus", id: page.id });
        return toolText(`Created page "${page.title}" (${page.id}). The engineer sees it now.`, { page: page.id, version: page.version });
      } catch (error) {
        if (error instanceof PageError) return toolError(error.message);
        throw error;
      }
    },
  });
}
