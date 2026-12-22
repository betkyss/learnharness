// team_read (the Lead): read any member, read-only. Its list (the newest items), one item, its settings, its cron
// entries, its job runs, its traces and spend, or the tail of its transcript.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { ago, clip, describeCron, singular, tierLabel, usd } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { runText } from "../../jobs/tools/jobs.ts";
import { guarded } from "./common.ts";

const WHAT = ["list", "item", "settings", "cron", "jobs", "traces", "transcript"] as const;

export function teamReadTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "team_read",
    description:
      "Read any member of the team, read-only. what: list (its newest items, or a search with q), item (one item by id, with its body), settings (model, thinking, tools, extensions, subagent defaults, list label), cron (its entries), jobs (its newest job runs), traces (spend and newest runs), transcript (the tail of its conversation).",
    parameters: Type.Object({
      member: Type.String({ description: "The member id. team_members lists them." }),
      what: StringEnum(WHAT, { description: "list, item, settings, cron, jobs, traces or transcript." }),
      id: Type.Optional(Type.String({ description: "item: the item's id in its list." })),
      q: Type.Optional(Type.String({ description: "list: search the list instead of showing the newest." })),
      limit: Type.Optional(Type.Integer({ description: "How many items, runs or transcript entries. Default 10." })),
    }),
    enums: { what: WHAT },
    replay: "safe",
    example: { member: "member-1", what: "list" },
    execute: async (args) =>
      guarded(async () => {
        const m = deps.team.member(args.member);
        if (["analyst", "developer"].includes(m.id) && !["list", "item", "settings"].includes(args.what))
          return toolError("Use the member card or request a short status without private data.");
        const limit = Math.min(Math.max(1, args.limit ?? 10), 50);
        if (args.what === "list") {
          const items = args.q ? m.list.search(args.q, limit) : m.list.preview(limit);
          const counts = Object.entries(m.list.counts()).map(([k, n]) => `${n} ${n === 1 ? singular(k) : k}`).join(", ");
          return toolText(
            [
              `${m.entry.role} (${m.id}) ${m.list.label()}: ${counts || "empty"}${args.q ? `, matching "${args.q}"` : ""}`,
              ...items.map((i) => `- ${i.id} "${i.title}"${i.status ? ` ${i.status}` : ""}${i.tag ? ` [${i.tag}]` : ""}, ${ago(i.updatedAt)}`),
            ].join("\n"),
          );
        }
        if (args.what === "item") {
          if (!args.id) return toolError("item needs the item's id.", [`team_read ${args.member} list shows them.`]);
          const item = m.list.read(args.id);
          if (!item) return toolError(`${m.entry.role} has no item "${args.id}" in ${m.list.label()}.`, [`team_read ${args.member} list shows them.`]);
          return toolText(`${item.id} "${item.title}"${item.status ? ` ${item.status}` : ""}${item.tag ? ` [${item.tag}]` : ""}, ${ago(item.updatedAt)}\n${item.body ?? ""}`);
        }
        if (args.what === "settings") {
          const s = m.settings();
          const state = m.state();
          return toolText(
            [
              `${m.entry.role} (${m.id}) "${s.name}"${s.agentName ? `, agent ${s.agentName}` : ""}`,
              `model ${tierLabel(s.agent.model)}, thinking ${s.agent.thinking}, when busy ${s.agent.whenBusy}`,
              `extensions: ${state.extensions.map((e) => `${e.name} ${e.enabled ? "on" : "off"}`).join(", ")}`,
              `tools off: ${s.agent.disabledTools.join(", ") || "none"}`,
              `subagent defaults: ${tierLabel(s.subagents.model)}, thinking ${s.subagents.thinking}, ${usd(s.subagents.maxSpend)} and ${s.subagents.maxMinutes} minutes each, up to ${s.subagents.maxRunning} at once`,
              `list label "${s.pages.label}", member theme ${s.memberTheme.accent} at tint ${s.memberTheme.tint}`,
            ].join("\n"),
          );
        }
        if (args.what === "cron") {
          const cron = m.cron();
          if (!cron.length) return toolText(`${m.entry.role} has no cron entries.`);
          return toolText(
            cron
              .map((c) => `${c.id} "${c.name}" ${c.kind}${c.job ? ` ${c.job}` : ""}, ${describeCron(c.schedule)}, ${c.enabled ? "on" : "off"}${c.lastRun ? `, last ${ago(c.lastRun.at)} ${c.lastRun.status}` : ""}${c.error ? `, error: ${c.error}` : ""}`)
              .join("\n"),
          );
        }
        if (args.what === "jobs") {
          const runs = m.jobRuns(limit);
          return toolText(runs.length ? runs.map((r) => `${runText(r, false)}, ${ago(r.startedAt)}`).join("\n") : `${m.entry.role} has no job runs yet.`);
        }
        if (args.what === "traces") {
          const t = m.traces(limit);
          return toolText(
            [
              `${m.entry.role} spend: ${usd(t.spend.today)} today, ${usd(t.spend.total)} all time`,
              ...t.runs.map((r) => `- run ${r.id} ${r.source} "${r.label}" ${r.status}, ${usd(r.cost)}, ${r.toolCalls} tool calls, ${ago(r.startedAt)}: ${clip(r.prompt.replace(/\s+/g, " "), 120)}`),
            ].join("\n"),
          );
        }
        const items = await m.transcript(limit);
        return toolText(
          items.length
            ? items
                .map((i) =>
                  i.kind === "user"
                    ? `> ${i.source ? `${i.source.type} ${i.source.label}: ` : ""}${clip(i.text.replace(/\s+/g, " "), 400)}`
                    : i.kind === "assistant"
                      ? i.blocks.map((b) => (b.type === "text" ? clip(b.text, 600) : b.type === "tool" ? `  tool ${b.call.name} ${b.call.status}` : "")).filter(Boolean).join("\n")
                      : i.kind === "tool"
                        ? `  tool ${i.call.name} ${i.call.status}`
                        : `-- ${i.text}`,
                )
                .join("\n")
            : `${m.entry.role}'s transcript is empty.`,
        );
      }),
  });
}
