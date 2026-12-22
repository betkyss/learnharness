// team_settings (the Lead): change another member's settings, everything its own tsf_settings, tsf_cron and extension
// toggles can change. After each change the member gets a team message saying what changed, from what, and why, so
// it is never surprised by its own settings.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { GRADES, THINKING_LEVELS, describeCron, tierLabel, type Settings, type SettingsPatch } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { guarded, who } from "./common.ts";

const names = Type.Optional(Type.Array(Type.String()));

/** Every setting that differs, as "model from SOTA S to Workhorse B". */
function changes(before: Settings, after: Settings): string[] {
  const out: string[] = [];
  const add = (label: string, a: unknown, b: unknown, show: (v: never) => string = (v) => String(v)) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${label} from ${show(a as never) || "none"} to ${show(b as never) || "none"}`);
  };
  add("model", before.agent.model, after.agent.model, (g) => tierLabel(g));
  add("thinking", before.agent.thinking, after.agent.thinking);
  add("when busy", before.agent.whenBusy, after.agent.whenBusy);
  const on = (list: string[]) => list.join(", ");
  add("tools off", before.agent.disabledTools, after.agent.disabledTools, on);
  add("extensions off", before.agent.disabledExtensions, after.agent.disabledExtensions, on);
  add("subagent model", before.subagents.model, after.subagents.model, (g) => tierLabel(g));
  add("subagent thinking", before.subagents.thinking, after.subagents.thinking);
  add("subagent spend limit", before.subagents.maxSpend, after.subagents.maxSpend, (n) => `$${n}`);
  add("subagent minutes", before.subagents.maxMinutes, after.subagents.maxMinutes);
  add("subagents at once", before.subagents.maxRunning, after.subagents.maxRunning);
  add("agent name", before.agentName, after.agentName);
  add("list label", before.pages.label, after.pages.label);
  add("member theme accent", before.memberTheme.accent, after.memberTheme.accent);
  add("member theme tint", before.memberTheme.tint, after.memberTheme.tint);
  return out;
}

export function teamSettingsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_settings",
    description:
      "Change another member's settings: model grade, thinking, when busy, tools and extensions on or off, cron entries on, off or rescheduled, subagent defaults, its agent name, its list's label, its member theme. Pass only what changes, and always the reason. The member gets a team message: what changed, from what, to what, and why.",
    parameters: Type.Object({
      member: Type.String({ description: "The member id. team_members lists them." }),
      reason: Type.String({ description: "Why, in a few words. The member reads it." }),
      model: Type.Optional(StringEnum(GRADES, { description: "The grade it runs on: S+, S and S- (SOTA), A+ to B- (Workhorse), C+ and C (Lightweight)." })),
      thinking: Type.Optional(StringEnum(THINKING_LEVELS)),
      when_busy: Type.Optional(StringEnum(["followUp", "steer"] as const)),
      enable_tools: names,
      disable_tools: names,
      enable_extensions: names,
      disable_extensions: names,
      cron: Type.Optional(
        Type.Array(
          Type.Object({
            id: Type.String({ description: "The cron entry's id. team_read cron lists them." }),
            enabled: Type.Optional(Type.Boolean()),
            schedule: Type.Optional(Type.String({ description: "A five-field cron schedule." })),
          }),
          { description: "Turn cron entries on or off, or reschedule them." },
        ),
      ),
      subagents: Type.Optional(
        Type.Object({
          model: Type.Optional(StringEnum(GRADES)),
          thinking: Type.Optional(StringEnum(THINKING_LEVELS)),
          max_spend: Type.Optional(Type.Number({ description: "Dollars per subagent." })),
          max_minutes: Type.Optional(Type.Integer()),
          max_running: Type.Optional(Type.Integer()),
        }),
      ),
      agent_name: Type.Optional(Type.String({ description: "The member agent's own name." })),
      list_label: Type.Optional(Type.String({ description: 'Its list\'s plural name, such as "Reports". Pages lists only.' })),
      member_theme: Type.Optional(
        Type.Object(
          {
            accent: Type.Optional(Type.String({ description: "A hex color or a palette slot: slot-1 to slot-4." })),
            tint: Type.Optional(Type.Number({ description: "How far its surfaces lean toward the accent, 0 to 0.1." })),
          },
          { description: "Its subtle variant of the team theme." },
        ),
      ),
    }),
    enums: { model: GRADES, thinking: THINKING_LEVELS },
    example: { member: "member-2", reason: "the engineer wants it cheaper", model: "B", subagents: { model: "C" } },
    execute: async (args, api) =>
      guarded(() => {
        if (["developer", "analyst"].includes(args.member)) return toolError("Only the engineer changes LearnHarness member settings.");
        if (args.member === deps.member.id) return toolError("team_settings changes another member. Change your own settings with tsf_settings.");
        const m = deps.team.member(args.member);
        if (!args.reason?.trim()) return toolError("Give the reason: the member reads it.");
        const before = m.settings();
        const state = m.state();
        const tools = new Set(state.tools.map((t) => t.name));
        const exts = new Set(state.extensions.map((e) => e.name));
        const badTools = [...(args.enable_tools ?? []), ...(args.disable_tools ?? [])].filter((t) => !tools.has(t));
        if (badTools.length) return toolError(`${m.entry.role} has no tools ${badTools.join(", ")}.`, [`Its tools: ${[...tools].join(", ")}`]);
        const badExts = [...(args.enable_extensions ?? []), ...(args.disable_extensions ?? [])].filter((e) => !exts.has(e));
        if (badExts.length) return toolError(`${m.entry.role} has no extensions ${badExts.join(", ")}.`, [`Its extensions: ${[...exts].join(", ")}`]);
        const toggle = (list: string[], on?: string[], off?: string[]) => [...new Set([...list.filter((n) => !(on ?? []).includes(n)), ...(off ?? [])])];
        const s = args.subagents;
        const patch: SettingsPatch = {
          agent: {
            ...(args.model !== undefined ? { model: args.model, ...(args.thinking === undefined ? { thinking: before.models.stack.find((r) => r.grade === args.model)?.thinking } : {}) } : {}),
            ...(args.thinking !== undefined ? { thinking: args.thinking } : {}),
            ...(args.when_busy !== undefined ? { whenBusy: args.when_busy } : {}),
            ...(args.enable_tools || args.disable_tools ? { disabledTools: toggle(before.agent.disabledTools, args.enable_tools, args.disable_tools) } : {}),
            ...(args.enable_extensions || args.disable_extensions ? { disabledExtensions: toggle(before.agent.disabledExtensions, args.enable_extensions, args.disable_extensions) } : {}),
          },
          ...(s
            ? {
                subagents: {
                  ...(s.model !== undefined ? { model: s.model } : {}),
                  ...(s.thinking !== undefined ? { thinking: s.thinking } : {}),
                  ...(s.max_spend !== undefined ? { maxSpend: s.max_spend } : {}),
                  ...(s.max_minutes !== undefined ? { maxMinutes: s.max_minutes } : {}),
                  ...(s.max_running !== undefined ? { maxRunning: s.max_running } : {}),
                },
              }
            : {}),
          ...(args.agent_name !== undefined ? { agentName: args.agent_name } : {}),
          ...(args.list_label !== undefined ? { pages: { label: args.list_label } } : {}),
          ...(args.member_theme ? { memberTheme: args.member_theme } : {}),
        };
        const after = deps.team.patchSettings(args.member, patch);
        const changed = changes(before, after);
        for (const c of args.cron ?? []) {
          const was = m.cron().find((x) => x.id === c.id);
          if (!was) return toolError(`${m.entry.role} has no cron entry "${c.id}".`, [`Its entries: ${m.cron().map((x) => x.id).join(", ") || "none"}`]);
          const now = deps.team.updateCron(args.member, c.id, { enabled: c.enabled, schedule: c.schedule });
          if (was.enabled !== now.enabled) changed.push(`cron ${c.id} from ${was.enabled ? "on" : "off"} to ${now.enabled ? "on" : "off"}`);
          if (was.schedule !== now.schedule) changed.push(`cron ${c.id} from ${describeCron(was.schedule)} to ${describeCron(now.schedule)}`);
        }
        if (!changed.length) return toolText(`Nothing changed for ${who(deps, args.member)}: those are already its settings.`);
        const notice = deps.team.noticeTo(args.member, `The Lead changed ${changed.join("; ")}, because ${args.reason.trim().replace(/\.$/, "")}.`, `tool:${deps.member.id}:${api.taskId}`);
        return toolText(`Changed ${who(deps, args.member)}: ${changed.join("; ")}. Told it in ${notice.conversation.id} (${notice.message.id}).`);
      }),
  });
}
