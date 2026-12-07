// tsf_settings: the agent's side of Settings. Read everything, or change the theme, the model grade, thinking, the model
// stack, tools, extensions, compaction, the workspace, hotkeys, animations, nav bars or the system prompt. Model changes apply from the agent's next
// request.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import {
  ANIMATION_SWITCHES,
  BAR_PULSES,
  GRADES,
  HOTKEY_ACTIONS,
  MODEL_PROVIDERS,
  NAV_BARS,
  NAV_ITEMS,
  NAV_WIDTHS,
  THINKING_DISPLAYS,
  THINKING_LEVELS,
  allThemes,
  hotkeyMap,
  providerOf,
  tierLabel,
  type Grade,
  type ModelProvider,
  type SettingsPatch,
  type StackModel,
  type Thinking,
} from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { AuthError } from "../../../src/factory/auth.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["read", "update"] as const;

/** The stack with each changed row applied; a grade that's not in the stack yet is added. */
function stackWith(stack: StackModel[], changes: { grade: Grade; provider?: ModelProvider; model?: string; thinking?: Thinking }[]): StackModel[] {
  const next = stack.map((row) => ({ ...row }));
  for (const change of changes) {
    const line = next.find((r) => r.grade === change.grade);
    if (line) {
      if (change.provider !== undefined) line.provider = change.provider;
      if (change.model) line.model = change.model;
      if (change.thinking) line.thinking = change.thinking;
    } else if (change.model) {
      next.push({
        grade: change.grade,
        ...(change.provider ? { provider: change.provider } : {}),
        model: change.model,
        thinking: change.thinking ?? "medium",
      });
    }
  }
  return next;
}
const names = Type.Optional(Type.Array(Type.String()));
const navBar = Type.Optional(
  Type.Array(
    Type.Object({
      id: StringEnum(NAV_ITEMS.map((n) => n.id)),
      width: Type.Optional(StringEnum(NAV_WIDTHS, { description: "small fits its content, half takes half the bar, full takes a row of its own. Default small." })),
      visible: Type.Optional(Type.Boolean({ description: "Default true." })),
    }),
  ),
);

export function settingsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_settings",
    description:
      "Read or change the factory's settings. read returns the theme, the model stack as tiers, thinking, tools, extensions, compaction, hotkeys, animations, nav bars and the system prompt template. update changes only the fields you pass, including rows of the model stack, hotkeys, animations and nav bars.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "read or update." }),
      theme: Type.Optional(Type.String({ description: "A theme id: built-in or custom. tsf_themes list shows them." })),
      model: Type.Optional(StringEnum(GRADES, { description: "The grade to run on: S+, S and S- (SOTA), A+ to B- (Workhorse), C+ and C (Lightweight)." })),
      thinking: Type.Optional(StringEnum(THINKING_LEVELS)),
      when_busy: Type.Optional(StringEnum(["followUp", "steer"] as const, { description: "What a message does while you work: queue (followUp) or join the run (steer)." })),
      workspace: Type.Optional(StringEnum(["root", "tsf"] as const, { description: "root: the codebase. tsf: only the .tsf directory." })),
      name: Type.Optional(Type.String({ description: "The factory's name in the top bar." })),
      show_models_as_tiers: Type.Optional(Type.Boolean()),
      show_cron_runs: Type.Optional(Type.Boolean({ description: "Show every scheduled run in the agent panel, the ones a gate skips too." })),
      thinking_display: Type.Optional(
        StringEnum(THINKING_DISPLAYS, { description: "How your thinking shows in the chat: full (every block open), entry (a closed Thinking entry) or hide." }),
      ),
      refresh_provider: Type.Optional(StringEnum(["antigravity"] as const, { description: "Refresh the signed-in account's model catalog." })),
      stack: Type.Optional(
        Type.Array(
          Type.Object({
            grade: StringEnum(GRADES),
            provider: Type.Optional(StringEnum(MODEL_PROVIDERS, { description: 'Provider: "openrouter" (default), "openai-codex", or "antigravity".' })),
            model: Type.Optional(Type.String({ description: "The model id this grade runs on its provider." })),
            thinking: Type.Optional(StringEnum(THINKING_LEVELS, { description: "The thinking level picked with this grade." })),
          }),
          { description: "Change rows of the model stack: provider, model and default thinking. Only change models when the engineer asks." },
        ),
      ),
      compaction: Type.Optional(
        Type.Object({ enabled: Type.Optional(Type.Boolean()), background: Type.Optional(Type.Integer()), force: Type.Optional(Type.Integer()) }),
      ),
      hotkeys: Type.Optional(
        Type.Array(
          Type.Object({
            action: StringEnum(HOTKEY_ACTIONS.map((a) => a.id)),
            combo: Type.String({ description: 'Modifiers mod, alt, shift in that order, then one key: "c", "shift+c", "mod+k". Empty puts the default back.' }),
          }),
          { description: "Change the engineer's hotkeys. Only when the engineer asks." },
        ),
      ),
      animations: Type.Optional(
        Type.Object(
          {
            ...Object.fromEntries(ANIMATION_SWITCHES.map((a) => [a.id, Type.Optional(Type.Boolean({ description: a.description }))])),
            bar_pulse: Type.Optional(
              StringEnum(
                BAR_PULSES.map((p) => p.id),
                { description: `How a panel's header shows an update. ${BAR_PULSES.map((p) => `${p.id}: ${p.description}`).join(" ")}` },
              ),
            ),
          },
          { description: "Settings > Animations. Only when the engineer asks." },
        ),
      ),
      nav_bars: Type.Optional(
        Type.Object(Object.fromEntries(NAV_BARS.map((b) => [b.id, navBar])) as Record<(typeof NAV_BARS)[number]["id"], typeof navBar>, {
          description:
            "What sits in each nav bar after its title, in order. A bar you pass is replaced; an item you place leaves the bar it was in; an item in no bar goes back to its home bar, hidden. spacer pushes what follows to the end and may repeat. Read first. Only when the engineer asks.",
        }),
      ),
      enable_tools: names,
      disable_tools: names,
      enable_extensions: names,
      disable_extensions: names,
      system_prompt: Type.Optional(Type.String({ description: "The whole new SYSTEM_PROMPT.md template. Read it first; keep its {{variables}}." })),
    }),
    enums: { action: ACTIONS },
    example: { action: "update", theme: "midnight" },
    execute: async (args) => {
      const agent = deps.agent();
      if (args.action === "read") {
        const s = deps.settings.get();
        const providers = await deps.auth.refresh();
        const prompt = await agent.prompt();
        const stack = s.models.stack.map((row) => {
          const m = agent.modelView(row);
          const provider = providerOf(row);
          const modelDesc = provider === "openrouter" ? row.model : `${provider}:${row.model}`;
          const billing =
            provider === "openai-codex"
              ? "Codex subscription"
              : provider === "antigravity"
                ? "Antigravity subscription"
                : `$${m.cost.input}/$${m.cost.output} per M tokens`;
          return `${tierLabel(row.grade)}${s.models.showAsTiers ? "" : ` = ${modelDesc}`}: ${provider}, ${m.available ? Math.round(m.contextWindow / 1000) + "k context" : "unavailable"}, ${billing}${row.grade === s.agent.model ? " (current)" : ""}`;
        });
        return toolText(
          [
            `name: ${s.name}`,
            `theme: ${s.theme} (themes: ${allThemes(s.customThemes).map((t) => t.id).join(", ")})`,
            `workspace: ${s.workspace} (${agent.info().cwd})`,
            `model: ${tierLabel(s.agent.model)}, thinking ${s.agent.thinking}, when busy ${s.agent.whenBusy}`,
            `thinking in the chat: ${s.models.thinkingDisplay}`,
            `show cron runs: ${s.showCronRuns ? "on" : "off"}`,
            `providers:\n${providers.map((p) =>
              `  ${p.id}: configured=${p.configured}, source=${p.source ?? "none"}${p.models ? ", models=" + p.models.map((m) => m.id).join(", ") : ""}`
            ).join("\n")}`,
            `model stack:\n${stack.map((l) => `  ${l}`).join("\n")}`,
            `compaction: ${s.agent.compaction.enabled ? "on" : "off"}, background at ${s.agent.compaction.background} tokens, force at ${s.agent.compaction.force}`,
            `extensions:\n${agent.extensions().map((e) => `  ${e.name} ${e.enabled ? "on" : "off"}${e.locked ? " (locked)" : ""}: ${e.tools.join(", ") || "prompt only"}`).join("\n")}`,
            `disabled tools: ${s.agent.disabledTools.join(", ") || "none"}`,
            `hotkeys: ${Object.entries(hotkeyMap(s.hotkeys)).map(([id, combo]) => `${id} ${combo}`).join(", ")}`,
            `animations: ${ANIMATION_SWITCHES.map((a) => `${a.id} ${s.animations[a.id] ? "on" : "off"}`).join(", ")}, bar pulse ${s.animations.barPulse}`,
            `nav bars (shown items with their width, then hidden ones):\n${NAV_BARS.map((b) => {
              const shown = s.navBars[b.id].filter((n) => n.visible).map((n) => `${n.id} ${n.width}`);
              const hidden = s.navBars[b.id].filter((n) => !n.visible).map((n) => n.id);
              return `  ${b.id}: ${shown.join(", ") || "empty"}${hidden.length ? `; hidden: ${hidden.join(", ")}` : ""}`;
            }).join("\n")}`,
            `system prompt template (${prompt.path}):\n${prompt.template}`,
          ].join("\n"),
        );
      }
      try {
        if (args.refresh_provider) {
          await deps.auth.refreshModels(args.refresh_provider);
          if (Object.keys(args).length === 2) return toolText("Refreshed Antigravity models.");
        }
        const s = deps.settings.get();
        const toggle = (list: string[], on?: string[], off?: string[]) => [...new Set([...list.filter((n) => !(on ?? []).includes(n)), ...(off ?? [])])];
        const known = new Set(agent.tools().map((t) => t.name));
        const unknown = [...(args.enable_tools ?? []), ...(args.disable_tools ?? [])].filter((n) => !known.has(n));
        if (unknown.length) return toolError(`Unknown tools: ${unknown.join(", ")}.`, [`Tools: ${[...known].join(", ")}`]);
        const patch: SettingsPatch = {
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.theme !== undefined ? { theme: args.theme } : {}),
          ...(args.workspace !== undefined ? { workspace: args.workspace } : {}),
          ...(args.hotkeys ? { hotkeys: Object.fromEntries(args.hotkeys.map((h) => [h.action, h.combo || null])) } : {}),
          ...(args.nav_bars ? { navBars: args.nav_bars } : {}),
          ...(args.animations
            ? {
                animations: {
                  ...Object.fromEntries(ANIMATION_SWITCHES.map((a) => [a.id, (args.animations as Record<string, unknown>)[a.id]]).filter(([, v]) => v !== undefined)),
                  ...(args.animations.bar_pulse !== undefined ? { barPulse: args.animations.bar_pulse } : {}),
                },
              }
            : {}),
          ...(args.show_cron_runs !== undefined ? { showCronRuns: args.show_cron_runs } : {}),
          ...(args.show_models_as_tiers !== undefined || args.thinking_display !== undefined || args.stack
            ? {
                models: {
                  ...(args.show_models_as_tiers !== undefined ? { showAsTiers: args.show_models_as_tiers } : {}),
                  ...(args.thinking_display !== undefined ? { thinkingDisplay: args.thinking_display } : {}),
                  ...(args.stack ? { stack: stackWith(s.models.stack, args.stack) } : {}),
                },
              }
            : {}),
          agent: {
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.thinking !== undefined ? { thinking: args.thinking } : {}),
            ...(args.when_busy !== undefined ? { whenBusy: args.when_busy } : {}),
            ...(args.compaction ? { compaction: args.compaction } : {}),
            ...(args.enable_tools || args.disable_tools ? { disabledTools: toggle(s.agent.disabledTools, args.enable_tools, args.disable_tools) } : {}),
            ...(args.enable_extensions || args.disable_extensions
              ? { disabledExtensions: toggle(s.agent.disabledExtensions, args.enable_extensions, args.disable_extensions) }
              : {}),
          },
        };
        if (args.model !== undefined && args.thinking === undefined) {
          const line = (patch.models?.stack ?? s.models.stack).find((r) => r.grade === args.model);
          if (line) patch.agent!.thinking = line.thinking;
        }
        await deps.patchSettings(patch);
        if (args.system_prompt !== undefined) agent.writePrompt(args.system_prompt);
        const changed = Object.keys(args).filter((k) => k !== "action");
        return toolText(`Updated ${changed.join(", ")}. Model, tool and prompt changes apply from your next request.`);
      } catch (exc) {
        if (exc instanceof SettingsError || exc instanceof AuthError || (exc as Error).name === "PromptError") return toolError((exc as Error).message);
        throw exc;
      }
    },
  });
}
