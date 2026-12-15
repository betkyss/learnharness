// Specialized subagents, as two extensions. `subagents` gives the factory agent subagent_run, subagent_read and
// subagent_stop. `subagent` is what every subagent runs with first: who it is, its budget (with "wrap up now" at 80%),
// check_spend and check_time. Only subagents select it; it never shows in the factory agent's harness.
import { isLessonSource } from "../../src/learning-friction/discussion.ts";
import { join } from "node:path";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { duration, tierLabel, usd } from "@tsf/shared";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { SUBAGENT_BASE, wrapUp } from "../../src/factory/subagents.ts";
import { fileSection } from "../section.ts";
import { checkSpendTool, checkTimeTool } from "./tools/check-budget.ts";
import { subagentReadTool } from "./tools/subagent-read.ts";
import { subagentRunTool } from "./tools/subagent-run.ts";
import { subagentStopTool } from "./tools/subagent-stop.ts";

export function subagentsExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: "subagents",
      tools: [subagentRunTool(deps), subagentReadTool(deps), subagentStopTool(deps)],
      sections: [
        fileSection("subagents", join(deps.config.harnessDir, "subagents", "prompt.md"), deps, () => {
          const d = deps.settings.get().subagents;
          return {
            subagent_defaults: `${tierLabel(d.model)}, thinking ${d.thinking}, ${usd(d.maxSpend)} and ${d.maxMinutes} minutes each, up to ${d.maxRunning} at once`,
            subagent_extensions: deps.subagents.allowedExtensions().map((e) => e.extension.name).join(", "),
          };
        }),
      ],
    }),
    title: "Specialized subagents",
    description: "subagent_run, subagent_read and subagent_stop: one-off agents with their own tier, prompt, tools and a spend and time budget that code enforces.",
  };
}

export function subagentBaseExtension(deps: FactoryDeps): ExtensionEntry {
  return {
    extension: defineExtension({
      name: SUBAGENT_BASE,
      tools: [checkSpendTool(deps), checkTimeTool(deps)],
      // The last turn after the time limit is for the answer: every tool call is refused until the subagent writes it.
      hooks: [
        hook(ToolTask, {
          beforeTool: (call, api) => {
            const id = api.conversationId as number;
            if (deps.subagents.inLastTurn(id)) return { block: "Time is up and your tools are off. Answer now in text with what you have." };
            if (call.name !== "read" || !deps.subagents.byConversation(id)?.parent.id?.startsWith("discussion:")) return;
            const { rootDir, tsfDir } = deps.config.paths;
            const cwd = deps.settings.get().workspace === "root" ? rootDir : tsfDir;
            if (!isLessonSource(rootDir, cwd, (call.arguments as { path?: string }).path))
              return { block: "Читай только исходники и промпты в src." };
          },
        }),
      ],
      sections: [
        fileSection("subagent", join(deps.config.harnessDir, "subagents", "subagent.md"), deps, (conversationId) => {
          const info = deps.subagents.byConversation(conversationId);
          // Isolated jobs supply their own instructions, without local paths or workspace prompts.
          if (!info || info.isolated) return undefined;
          return {
            name: info.name,
            max_spend: usd(info.maxSpend),
            max_time: duration(info.maxMs),
            // Changes once, so the prompt stays steady (and cached) while the subagent works.
            wrap_up: wrapUp(deps.subagents.budget(info))
              ? "**Wrap up now.** You are past 60% of your time or 80% of your money. Stop exploring and give your final answer in this turn with what you have."
              : "You are within budget.",
          };
        }),
      ],
    }),
    title: "Subagent basics",
    description: "What every subagent runs with: who it is, its budget, check_spend and check_time.",
    subagentOnly: true,
  };
}
