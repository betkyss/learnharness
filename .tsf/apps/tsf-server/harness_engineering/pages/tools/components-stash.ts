// components_stash: the page-kit parts the agent reuses. Built-in ones ship with the pages extension; the agent saves
// its own when a part works (the engineer rated it up), so the next page starts from proven parts.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { PageError } from "../../../src/factory/pages.ts";

const ACTIONS = ["list", "read", "save", "delete"] as const;

export function componentsStashTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "components_stash",
    description:
      "The component stash: page-kit parts with [[slot]] placeholders. list shows every part with its description; read returns one's html; save stores a part (name, description, html), replacing one of the same name; delete removes a stashed part.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "list, read, save or delete." }),
      name: Type.Optional(Type.String({ description: "Kebab-case name. read, save and delete." })),
      description: Type.Optional(Type.String({ description: "save: one line, what it shows and when to use it." })),
      html: Type.Optional(Type.String({ description: "save: page-kit html with [[slot]] placeholders, data-rate on the part." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "list" },
    execute: async (args) => {
      try {
        if (args.action === "list") {
          const all = deps.components.list();
          return toolText(all.map((c) => `${c.name}${c.builtIn ? " (built in)" : ""}: ${c.description}`).join("\n") || "The stash is empty.");
        }
        if (!args.name) return toolError(`${args.action} needs name.`, ['Call components_stash with action "list" for the names.']);
        if (args.action === "read") {
          const c = deps.components.get(args.name);
          if (!c) return toolError(`No component "${args.name}".`, ['Call components_stash with action "list".']);
          return toolText(`${c.name}: ${c.description}\n\n${c.html}`);
        }
        if (args.action === "save") {
          const c = deps.components.save({ name: args.name, description: args.description ?? "", html: args.html ?? "" }, "agent");
          return toolText(`Stashed "${c.name}". Reuse it with components_stash read.`);
        }
        deps.components.delete(args.name);
        return toolText(`Deleted "${args.name}" from the stash.`);
      } catch (error) {
        if (error instanceof PageError) return toolError(error.message);
        throw error;
      }
    },
  });
}
