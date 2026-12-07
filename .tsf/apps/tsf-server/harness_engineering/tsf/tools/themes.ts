// tsf_themes: the agent's side of Settings > Theme. List every theme, and create, update or delete custom ones. A new
// theme starts from an existing one and overrides only what it names. Switching themes is tsf_settings theme, or apply.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { THEME_COLORS } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["list", "create", "update", "delete"] as const;

export function themesTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_themes",
    description:
      "Themes restyle the whole factory and every page. list shows built-in and custom themes with their colors; create makes a custom theme from base (default: the current theme) plus the fields you pass; update changes a custom theme; delete removes one. apply switches to the new theme.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "list, create, update or delete." }),
      id: Type.Optional(Type.String({ description: "The custom theme's id (update, delete). create makes one from the name." })),
      name: Type.Optional(Type.String()),
      base: Type.Optional(Type.String({ description: "create: the theme to start from. Default: the current theme." })),
      mode: Type.Optional(StringEnum(["dark", "light"] as const)),
      colors: Type.Optional(
        Type.Object(Object.fromEntries(THEME_COLORS.map((k) => [k, Type.Optional(Type.String())])), {
          description: `Hex colors to set, any of: ${THEME_COLORS.join(", ")}. accentSoft is a quiet tint of accent; onAccent is text on accent.`,
        }),
      ),
      radius: Type.Optional(Type.Number({ description: "Corner radius in pixels, 0 to 24." })),
      font: Type.Optional(StringEnum(["sans", "mono"] as const)),
      apply: Type.Optional(Type.Boolean({ description: "create: switch to it now. Only when the engineer asks." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "create", name: "Forest", base: "midnight", colors: { bg: "#0f1a14", panel: "#14231a", accent: "#7bd88f" } },
    execute: async (args) => {
      try {
        if (args.action === "list") {
          const { current, builtIn, custom } = deps.themes.list();
          return toolText(
            [
              `current: ${current}`,
              `built-in: ${builtIn.map((t) => `${t.id} (${t.mode})`).join(", ")}`,
              custom.length
                ? `custom:\n${custom.map((t) => `  ${t.id}: ${t.name}, ${t.mode}, radius ${t.radius}, font ${t.font}, ${JSON.stringify(t.colors)}`).join("\n")}`
                : "custom: none",
            ].join("\n"),
          );
        }
        const fields = { name: args.name, mode: args.mode, colors: args.colors as Record<string, string> | undefined, radius: args.radius, font: args.font };
        if (args.action === "create") {
          const t = deps.themes.create({ ...fields, id: args.id, base: args.base, apply: args.apply });
          return toolText(`Created theme ${t.id}${args.apply ? " and switched to it" : ""}. Switch with tsf_settings theme "${t.id}".`);
        }
        if (!args.id) return toolError(`${args.action} needs the custom theme's id.`, ["Call tsf_themes with action list."]);
        if (args.action === "delete") {
          deps.themes.delete(args.id);
          return toolText(`Deleted theme ${args.id}.`);
        }
        const t = deps.themes.update(args.id, fields);
        return toolText(`Updated theme ${t.id}.`);
      } catch (error) {
        if (error instanceof SettingsError) return toolError(error.message);
        throw error;
      }
    },
  });
}
