// The preference tools: the agent's side of Settings > Preferences and of the thumbs in every page.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { PREFERENCE_WEIGHTS } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { PreferenceError } from "../../../src/factory/preferences.ts";

const LOADS = ["eager", "lazy"] as const;
const weight = (description: string) => Type.Integer({ minimum: -3, maximum: 3, description });

const fail = (error: unknown) => {
  if (error instanceof PreferenceError) return toolError(error.message);
  throw error;
};

export function createPreferenceTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "create_user_preference",
    description:
      "Save something the engineer wants more of (weight 1 to 3) or less of (-1 to -3), in words. eager (default) loads into your context every time one starts; lazy loads only when its condition applies. Save one when the engineer says they like or dislike something, or keeps correcting the same thing.",
    parameters: Type.Object({
      what: Type.String({ description: "What to repeat or avoid, specific enough to act on: \"Line charts with a 7-day average for daily metrics\"." }),
      weight: weight(`How strongly: ${PREFERENCE_WEIGHTS.join(", ")}. 3 is a must, 1 a lean.`),
      load: Type.Optional(StringEnum(LOADS, { description: "eager (always in context) or lazy (only when the condition applies). Default eager." })),
      condition: Type.Optional(Type.String({ description: "lazy: when it applies, like \"when building charts\"." })),
    }),
    enums: { load: LOADS },
    example: { what: "Lead every report with the one number that moved most", weight: 2 },
    execute: async (args) => {
      try {
        const p = deps.preferences.create({ text: args.what, weight: args.weight, load: args.load, condition: args.condition, source: "agent" });
        return toolText(
          `Saved ${p.id} (${p.load}). Follow it from now on. ${p.load === "eager" ? "It loads into your context at the next new context or compaction." : "Read it when its condition applies."}`,
        );
      } catch (error) {
        return fail(error);
      }
    },
  });
}

export function readPreferencesTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "read_user_preferences",
    description:
      "Read the engineer's preferences: every one, or the ones you name by id (lazy ones when their condition applies). load: true also reloads every eager preference into your context now.",
    parameters: Type.Object({
      ids: Type.Optional(Type.Array(Type.String(), { description: "Preference ids, like pref-3. Default: every preference." })),
      load: Type.Optional(Type.Boolean({ description: "Reload the eager preferences into your context now. Default false." })),
    }),
    replay: "safe",
    execute: async (args) => {
      const all = deps.preferences.list();
      const list = args.ids?.length ? all.filter((p) => args.ids!.includes(p.id)) : all;
      const missing = (args.ids ?? []).filter((id) => !all.some((p) => p.id === id));
      const loaded = args.load ? deps.preferences.load("agent") : undefined;
      return toolText(
        [
          ...(list.length ? deps.preferences.lines(list) : ["No preferences yet."]),
          ...(missing.length ? [`No preference ${missing.join(", ")}.`] : []),
          ...(loaded ? [`Reloaded ${loaded.eager} eager and ${loaded.lazy} lazy preferences into your context; they apply from your next request.`] : []),
        ].join("\n"),
      );
    },
  });
}

export function updatePreferenceTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "update_user_preference",
    description: "Change a preference by id: its words, its weight, or how it loads. Merge near duplicates into one instead of saving another.",
    parameters: Type.Object({
      id: Type.String(),
      what: Type.Optional(Type.String()),
      weight: Type.Optional(weight("-3 to 3, not 0.")),
      load: Type.Optional(StringEnum(LOADS)),
      condition: Type.Optional(Type.String()),
    }),
    enums: { load: LOADS },
    execute: async (args) => {
      try {
        const p = deps.preferences.update(args.id, { text: args.what, weight: args.weight, load: args.load, condition: args.condition });
        return toolText(`Updated: ${deps.preferences.lines([p])[0]}`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

export function deletePreferenceTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "delete_user_preference",
    description: "Delete a preference by id. Only when the engineer asks, or when you merged it into another.",
    parameters: Type.Object({ id: Type.String() }),
    execute: async (args) => {
      try {
        deps.preferences.delete(args.id);
        return toolText(`Deleted ${args.id}.`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}
