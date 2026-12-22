// tsf_ui: drive the engineer's screen. Open a page or a folder, change the layout, show a toast, open a settings tab, or
// bring a member of the team to the front.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

const ACTIONS = ["focus", "unfocus", "mode", "layout", "toast", "settings", "member"] as const;
const PANELS = ["list", "page", "agent"] as const;
const TABS = ["agent", "kanban", "context", "cron", "jobs", "subagents", "preferences", "toolSummary", "traces", "models", "tools", "prompt", "extensions", "theme", "animations", "navBars", "hotkeys"] as const;

export function uiTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_ui",
    description:
      "Control the factory's interface on every open screen. focus opens a page, or a folder in the list, by id; unfocus closes the open page; layout picks which panels show: the list, the page and the agent; toast shows a short notice; settings opens a settings tab; member brings a member of the team to the front by id, so the engineer sees its factory.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "focus, unfocus, mode, layout, toast or settings." }),
      id: Type.Optional(Type.String({ description: "focus: a ticket id, page id or folder id." })),
      mode: Type.Optional(StringEnum(["board", "pages"] as const, { description: "mode: board or pages." })),
      panels: Type.Optional(Type.Array(StringEnum(PANELS), { description: "layout: the panels to show, one or more. The list alone fills the screen." })),
      text: Type.Optional(Type.String({ description: "toast: one short sentence." })),
      tone: Type.Optional(StringEnum(["info", "ok", "warn", "bad"] as const)),
      tab: Type.Optional(StringEnum(TABS)),
    }),
    enums: { action: ACTIONS },
    example: { action: "toast", text: "Nightly audit finished: 2 issues", tone: "warn" },
    execute: async (args) => {
      if (args.action === "member") {
        const members = deps.team.settings().members;
        const m = members.find((x) => x.id === args.id);
        if (!m) return toolError(`No member "${args.id ?? ""}".`, [`Members: ${members.map((x) => x.id).join(", ")}.`]);
        deps.team.ui({ action: "member", id: m.id });
        return toolText(`Brought ${m.role} to the front.`);
      }
      if (args.action === "focus") {
        // A page or a folder, or any item of this member's own list (a conversation on the Lead).
        if (!args.id || !(deps.pages.get(args.id) || deps.pages.folder(args.id) || deps.list.read(args.id)))
          return toolError(`No ${deps.list.label().toLowerCase()} item, page or folder "${args.id ?? ""}".`, [deps.list.kind === "pages" ? "pages_read lists them." : "team_conversations list shows them."]);
        deps.ui({ action: "focus", id: args.id });
        return toolText(`Opened ${args.id}.`);
      }
      if (args.action === "unfocus") {
        deps.ui({ action: "unfocus" });
        return toolText("Closed the open item.");
      }
      if (args.action === "mode") {
        if (args.mode !== "board" && args.mode !== "pages") return toolError('mode needs "board" or "pages".');
        deps.ui({ action: "mode", mode: args.mode });
        return toolText(`Switched to ${args.mode} view.`);
      }
      if (args.action === "layout") {
        if (!args.panels?.length) return toolError('layout needs panels: one or more of "list", "page" and "agent".');
        deps.ui({ action: "layout", panels: args.panels });
        return toolText(`Showing ${args.panels.join(", ")}.`);
      }
      if (args.action === "toast") {
        if (!args.text?.trim()) return toolError("toast needs text.");
        deps.ui({ action: "toast", text: args.text.trim().slice(0, 160), tone: args.tone ?? "info" });
        return toolText("Shown.");
      }
      deps.ui({ action: "settings", tab: args.tab ?? "agent" });
      return toolText(`Opened settings${args.tab ? ` on ${args.tab}` : ""}.`);
    },
  });
}
