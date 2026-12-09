// check_spend and check_time: a subagent's own budget, so it knows when to wrap up. Only subagents have these.
import { Type } from "@earendil-works/pi-ai";
import { duration, usd } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

const pct = (n: number) => `${Math.round(n * 100)}%`;
const advice = (used: number) => (used >= 0.8 ? " Wrap up now: answer with what you have." : used >= 0.5 ? " Past half: finish the step you are on, then answer." : "");

export function checkSpendTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "check_spend",
    description: "How much of your spend limit you have used. Code stops you at the limit.",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async (_args, api) => {
      const info = deps.subagents.byConversation(api.conversationId as number);
      if (!info) return toolError("check_spend is for subagents.");
      const b = deps.subagents.budget(info);
      const used = b.spend / b.maxSpend;
      return toolText(`Spent ${usd(b.spend)} of ${usd(b.maxSpend)} (${pct(used)}). ${usd(Math.max(0, b.maxSpend - b.spend))} left.${advice(used)}`);
    },
  });
}

export function checkTimeTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "check_time",
    description: "How much of your time limit you have used. Code stops you at the limit.",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async (_args, api) => {
      const info = deps.subagents.byConversation(api.conversationId as number);
      if (!info) return toolError("check_time is for subagents.");
      const b = deps.subagents.budget(info);
      const used = b.elapsedMs / b.maxMs;
      return toolText(`Running ${duration(b.elapsedMs) || "0s"} of ${duration(b.maxMs)} (${pct(used)}). ${duration(Math.max(0, b.maxMs - b.elapsedMs)) || "0s"} left.${advice(used)}`);
    },
  });
}
