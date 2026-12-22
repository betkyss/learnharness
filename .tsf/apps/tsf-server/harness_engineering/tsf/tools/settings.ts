// tsf_settings: the agent's side of Settings. Read everything, or change the theme, the model grade, thinking, the model
// stack, tools, extensions, compaction, the workspace, hotkeys, animations, nav bars or the system prompt. Model changes apply from the agent's next
// request.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import {
  ANIMATION_SWITCHES,
  BAR_PULSES,
  GRADES,
  HOTKEY_ACTIONS,
  NAV_BARS,
  NAV_ITEMS,
  NAV_WIDTHS,
  THINKING_DISPLAYS,
  THINKING_LEVELS,
  TOOL_SUMMARY_LINES_MAX,
  allThemes,
  hotkeyMap,
  providerLabel,
  providerOf,
  qualifiedModelId,
  tierLabel,
  type Grade,
  type ModelProvider,
  type SettingsPatch,
  type StackModel,
  type Thinking,
} from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import { AuthError } from "../../../src/factory/auth.ts";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["read", "update"] as const;

/** The stack with each changed row applied; a grade that is not in the stack yet is added. */
function stackWith(
  stack: StackModel[],
  changes: { grade: Grade; provider?: ModelProvider; model?: string; thinking?: Thinking; openrouter_provider?: string }[],
): StackModel[] {
  const next = stack.map((row) => ({ ...row }));
  for (const change of changes) {
    const row = next.find((r) => r.grade === change.grade);
    if (row) {
      const nextProvider = change.provider ?? providerOf(row);
      // A new model or non-OpenRouter provider drops the old endpoint pin unless the change names one.
      if (nextProvider !== "openrouter" || (change.model && change.model !== row.model)) delete row.openrouterProvider;
      if (change.provider !== undefined) {
        if (change.provider === "openrouter") delete row.provider;
        else row.provider = change.provider;
      }
      Object.assign(row, change.model ? { model: change.model } : {}, change.thinking ? { thinking: change.thinking } : {});
      if (change.openrouter_provider !== undefined) {
        if (change.openrouter_provider) row.openrouterProvider = change.openrouter_provider;
        else delete row.openrouterProvider;
      }
    } else if (change.model) {
      const provider = change.provider && change.provider !== "openrouter" ? change.provider : undefined;
      next.push({
        grade: change.grade,
        ...(provider ? { provider } : {}),
        model: change.model,
        thinking: change.thinking ?? "medium",
        ...(change.openrouter_provider ? { openrouterProvider: change.openrouter_provider } : {}),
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
      "Read or change the factory's settings. read returns the theme, the model stack as tiers, thinking, tools, extensions, compaction, subagent defaults, tool summary, hotkeys, animations, nav bars and the system prompt template. update changes only the fields you pass, including rows of the model stack, subagent defaults, tool summary, hotkeys, animations and nav bars.",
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
      stack: Type.Optional(
        Type.Array(
          Type.Object({
            grade: StringEnum(GRADES),
            provider: Type.Optional(Type.String({ description: 'Provider: "openrouter" (default), "openai-codex", "antigravity", or a configured relay id from settings.json providers.' })),
            model: Type.Optional(Type.String({ description: "The model id this grade runs on its provider." })),
            thinking: Type.Optional(StringEnum(THINKING_LEVELS, { description: "The thinking level picked with this grade." })),
            openrouter_provider: Type.Optional(
              Type.String({ description: 'Pin one OpenRouter endpoint by its tag, such as "azure/eu" (OpenRouter rows only). "" removes the pin.' }),
            ),
          }),
          { description: "Change rows of the model stack: provider, model, default thinking and optional OpenRouter endpoint pin. Only change models when the engineer asks." },
        ),
      ),
      refresh_provider: Type.Optional(
        Type.String({ description: 'Refresh a dynamic provider model catalog ("antigravity" or a configured relay id).' }),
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
      engineer_name: Type.Optional(
        Type.String({ description: "The human engineer's name: how the team and the UI refer to them (Settings > Collaboration). The team's, like the theme. Empty clears it. Only when the engineer asks." }),
      ),
      engineer_colors: Type.Optional(
        Type.Object(
          { primary: Type.Optional(Type.String()), secondary: Type.Optional(Type.String()) },
          { description: 'The engineer\'s two colors when they are @mentioned and when a decision waits on them, hex like "#e5357f". The team\'s. Only when the engineer asks.' },
        ),
      ),
      conversation_prompt: Type.Optional(
        Type.String({ description: "The whole new conversation prompt: how the team talks, in every member's prompt. The team's, like the theme. Read it first. Only when the engineer asks." }),
      ),
      subagents: Type.Optional(
        Type.Object(
          {
            model: Type.Optional(StringEnum(GRADES)),
            thinking: Type.Optional(StringEnum(THINKING_LEVELS)),
            max_spend: Type.Optional(Type.Number({ description: "Dollars per subagent." })),
            max_minutes: Type.Optional(Type.Integer({ description: "Minutes per subagent." })),
            max_running: Type.Optional(Type.Integer({ description: "How many run at once." })),
          },
          { description: "Defaults for subagents a call leaves a field out of (Settings > Subagents)." },
        ),
      ),
      tool_summary: Type.Optional(
        Type.Object(
          {
            every: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, description: "Sum up every N tool calls in one line." })),
            model: Type.Optional(StringEnum(GRADES, { description: "The grade that writes the summaries. Lightweight C+ by default." })),
            thinking: Type.Optional(StringEnum(THINKING_LEVELS, { description: "Thinking per summary. Low by default." })),
            lines: Type.Optional(Type.Integer({ minimum: 1, maximum: TOOL_SUMMARY_LINES_MAX, description: "Lines a summary shows in the agent panel before it is cut off. 2 by default." })),
            prompt: Type.Optional(Type.String({ description: 'The one custom prompt for the summarizer. Saving one also runs it unless custom says otherwise; "" deletes it and runs the default.' })),
            custom: Type.Optional(Type.Boolean({ description: "true runs the custom prompt, false runs the default one. The custom prompt is kept either way." })),
          },
          { description: "The Tool Summary extension (Settings > Tool Summary). Turn it on or off with enable_extensions or disable_extensions tool-summary." },
        ),
      ),
      pages: Type.Optional(
        Type.Object(
          {
            label: Type.Optional(Type.String({ description: 'The list\'s plural name: "Pages", or "Reports" in a factory that writes reports.' })),
            folders: Type.Optional(Type.Boolean({ description: "Whether the list has folders." })),
          },
          { description: "The list on the left." },
        ),
      ),
      member_theme: Type.Optional(
        Type.Object(
          {
            accent: Type.Optional(Type.String({ description: "A hex color, or a palette slot of the team theme: slot-1 to slot-4." })),
            tint: Type.Optional(Type.Number({ description: "How far your surfaces lean toward the accent, 0 to 0.1. Default 0.05." })),
          },
          { description: "Your subtle variant of the team theme, so the engineer tells your factory apart. Only when the engineer asks." },
        ),
      ),
      brand: Type.Optional(
        Type.Object(
          {
            icon: Type.Optional(Type.String({ description: 'The product\'s icon as SVG markup, shown after the factory\'s mark. "" removes it.' })),
            favicon: Type.Optional(Type.String({ description: 'The browser tab\'s icon as SVG markup. "" keeps the factory\'s own.' })),
          },
          { description: "The product the factory works on." },
        ),
      ),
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
          const modelDesc = qualifiedModelId(row.model, provider);
          const billing =
            provider === "openai-codex"
              ? "Codex subscription"
              : provider === "antigravity"
                ? "Antigravity subscription"
                : `$${m.cost.input}/$${m.cost.output} per M tokens`;
          const pin = row.openrouterProvider ? `, endpoint ${row.openrouterProvider}` : "";
          return `${tierLabel(row.grade)}${s.models.showAsTiers ? "" : ` = ${modelDesc}`}: ${provider}, ${m.available ? Math.round(m.contextWindow / 1000) + "k context" : "unavailable"}, ${billing}${pin}${row.grade === s.agent.model ? " (current)" : ""}`;
        });
        return toolText(
          [
            `name: ${s.name}`,
            `theme: ${s.theme} (themes: ${allThemes(s.customThemes).map((t) => t.id).join(", ")})`,
            `workspace: ${s.workspace} (${agent.info().cwd})`,
            `model: ${tierLabel(s.agent.model)}, thinking ${s.agent.thinking}, when busy ${s.agent.whenBusy}`,
            `thinking in the chat: ${s.models.thinkingDisplay}`,
            `show cron runs: ${s.showCronRuns ? "on" : "off"}`,
            `providers:\n${providers
              .map(
                (p) =>
                  `  ${p.id}: configured=${p.configured}, source=${p.source ?? "none"}${p.status ? `, status=${p.status}${p.reason ? ` (${p.reason})` : ""}` : ""}${p.models ? ", models=" + p.models.map((m) => m.id).join(", ") : ""}`,
              )
              .join("\n")}`,
            `model stack:\n${stack.map((l) => `  ${l}`).join("\n")}`,
            `compaction: ${s.agent.compaction.enabled ? "on" : "off"}, background at ${s.agent.compaction.background} tokens, force at ${s.agent.compaction.force}`,
            `extensions:\n${agent.extensions().map((e) => `  ${e.name} ${e.enabled ? "on" : "off"}${e.locked ? " (locked)" : ""}: ${e.tools.join(", ") || "prompt only"}`).join("\n")}`,
            `disabled tools: ${s.agent.disabledTools.join(", ") || "none"}`,
            `your name: ${s.agentName || "none yet"} (agent_identity changes it)`,
            `subagent defaults: ${tierLabel(s.subagents.model)}, thinking ${s.subagents.thinking}, $${s.subagents.maxSpend} and ${s.subagents.maxMinutes} minutes each, up to ${s.subagents.maxRunning} at once`,
            `list: "${s.pages.label}", folders ${s.pages.folders ? "on" : "off"}`,
            `brand: product icon ${s.brand.icon ? "set" : "none"}, tab icon ${s.brand.favicon ? "set" : "the factory's"}`,
            `member theme: accent ${s.memberTheme.accent}, tint ${s.memberTheme.tint} (theme, custom themes, brand, animations and hotkeys are the team's: changing them changes every member)`,
            `tool summary: every ${s.toolSummary.every} tool calls on ${tierLabel(s.toolSummary.model)}, thinking ${s.toolSummary.thinking}, ${s.toolSummary.lines} lines in the panel, ${s.toolSummary.custom ? "the custom prompt" : s.toolSummary.prompt.trim() ? "the default prompt (a custom one is saved)" : "the default prompt"}, ${s.agent.disabledExtensions.includes("tool-summary") ? "off" : "on"}`,
            `hotkeys: ${Object.entries(hotkeyMap(s.hotkeys)).map(([id, combo]) => `${id} ${combo}`).join(", ")}`,
            `animations: ${ANIMATION_SWITCHES.map((a) => `${a.id} ${s.animations[a.id] ? "on" : "off"}`).join(", ")}, bar pulse ${s.animations.barPulse}`,
            `nav bars (shown items with their width, then hidden ones):\n${NAV_BARS.map((b) => {
              const shown = s.navBars[b.id].filter((n) => n.visible).map((n) => `${n.id} ${n.width}`);
              const hidden = s.navBars[b.id].filter((n) => !n.visible).map((n) => n.id);
              return `  ${b.id}: ${shown.join(", ") || "empty"}${hidden.length ? `; hidden: ${hidden.join(", ")}` : ""}`;
            }).join("\n")}`,
            `system prompt template (${prompt.path}):\n${prompt.template}`,
            `conversation prompt, the team's (${deps.team.conversationPrompt().path}):\n${deps.team.conversationPrompt().template}`,
          ].join("\n"),
        );
      }
      try {
        if (args.refresh_provider) {
          await deps.auth.refreshModels(args.refresh_provider);
          const hasOther = Object.entries(args).some(([k, v]) => k !== "action" && k !== "refresh_provider" && v !== undefined);
          if (!hasOther) return toolText(`Refreshed ${providerLabel(args.refresh_provider)} models.`);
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
          ...(args.subagents
            ? {
                subagents: {
                  ...(args.subagents.model !== undefined ? { model: args.subagents.model } : {}),
                  ...(args.subagents.thinking !== undefined ? { thinking: args.subagents.thinking } : {}),
                  ...(args.subagents.max_spend !== undefined ? { maxSpend: args.subagents.max_spend } : {}),
                  ...(args.subagents.max_minutes !== undefined ? { maxMinutes: args.subagents.max_minutes } : {}),
                  ...(args.subagents.max_running !== undefined ? { maxRunning: args.subagents.max_running } : {}),
                },
              }
            : {}),
          ...(args.tool_summary
            ? {
                toolSummary: {
                  ...(args.tool_summary.every !== undefined ? { every: args.tool_summary.every } : {}),
                  ...(args.tool_summary.model !== undefined ? { model: args.tool_summary.model } : {}),
                  ...(args.tool_summary.thinking !== undefined ? { thinking: args.tool_summary.thinking } : {}),
                  ...(args.tool_summary.lines !== undefined ? { lines: args.tool_summary.lines } : {}),
                  ...(args.tool_summary.prompt !== undefined ? { prompt: args.tool_summary.prompt, custom: args.tool_summary.prompt.trim() !== "" } : {}),
                  ...(args.tool_summary.custom !== undefined ? { custom: args.tool_summary.custom } : {}),
                },
              }
            : {}),
          ...(args.pages ? { pages: args.pages } : {}),
          ...(args.brand ? { brand: args.brand } : {}),
          ...(args.member_theme ? { memberTheme: args.member_theme } : {}),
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
          const row = (patch.models?.stack ?? s.models.stack).find((r) => r.grade === args.model);
          if (row) patch.agent!.thinking = row.thinking;
        }
        await deps.patchSettings(patch);
        if (args.system_prompt !== undefined) agent.writePrompt(args.system_prompt);
        if (args.conversation_prompt !== undefined) deps.team.setConversationPrompt(args.conversation_prompt);
        if (args.engineer_name !== undefined) deps.team.patchTeam({ engineerName: args.engineer_name });
        if (args.engineer_colors !== undefined) deps.team.patchTeam({ engineerColors: args.engineer_colors });
        const changed = Object.keys(args).filter((k) => k !== "action");
        return toolText(`Updated ${changed.join(", ")}. Model, tool and prompt changes apply from your next request.`);
      } catch (error) {
        if (error instanceof SettingsError || error instanceof AuthError || ["PromptError", "TeamError"].includes((error as Error).name)) return toolError((error as Error).message);
        throw error;
      }
    },
  });
}
