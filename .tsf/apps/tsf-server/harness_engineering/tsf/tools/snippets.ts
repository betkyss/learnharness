// tsf_snippets: the agent's side of Settings > System prompt > Snippets. List, create, update (including turning one on
// or off) and delete the pieces of the system prompt appended after SYSTEM_PROMPT.md.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["list", "create", "update", "delete"] as const;

export function snippetsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_snippets",
    description:
      "System prompt snippets: markdown appended after the system prompt while enabled. list shows every snippet with its text; create needs title and text; update changes title, text or enabled (on or off) by id; delete removes one. Changes apply from your next request.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "list, create, update or delete." }),
      id: Type.Optional(Type.String({ description: "The snippet's id (update, delete). create makes one from the title." })),
      title: Type.Optional(Type.String({ description: "A short name for the settings list." })),
      text: Type.Optional(Type.String({ description: "Markdown appended as is. May use the prompt's {{variables}}." })),
      enabled: Type.Optional(Type.Boolean({ description: "Whether it is appended. Default true on create." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "create", title: "Release rules", text: "## Release rules\n\nNever tag a release on a Friday." },
    execute: async (args) => {
      try {
        if (args.action === "list") {
          const snippets = deps.snippets.list();
          return toolText(
            snippets.length
              ? snippets.map((s) => `${s.id} (${s.enabled ? "on" : "off"}): ${s.title}\n${s.text}`).join("\n\n---\n\n")
              : "No snippets.",
          );
        }
        if (args.action === "create") {
          if (!args.title || !args.text) return toolError("create needs title and text.");
          const s = deps.snippets.create({ title: args.title, text: args.text, enabled: args.enabled });
          return toolText(`Created snippet ${s.id} (${s.enabled ? "on" : "off"}). It applies from your next request.`);
        }
        if (!args.id) return toolError(`${args.action} needs the snippet id.`, ["Call tsf_snippets with action list."]);
        if (args.action === "delete") {
          deps.snippets.delete(args.id);
          return toolText(`Deleted snippet ${args.id}.`);
        }
        if (args.title === undefined && args.text === undefined && args.enabled === undefined) return toolError("update needs title, text or enabled.");
        const s = deps.snippets.update(args.id, { title: args.title, text: args.text, enabled: args.enabled });
        return toolText(`Updated snippet ${s.id} (${s.enabled ? "on" : "off"}). It applies from your next request.`);
      } catch (error) {
        if (error instanceof SettingsError || (error as Error).name === "PromptError") return toolError((error as Error).message);
        throw error;
      }
    },
  });
}
