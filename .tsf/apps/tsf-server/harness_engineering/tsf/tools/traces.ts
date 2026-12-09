// tsf_traces: the agent's side of Settings > Traces. Spend, tokens and runs, so it can answer "what did you do and what
// did it cost" from records instead of memory.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { ago, duration, modelLabel, tokens, usd } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

export function tracesTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_traces",
    description:
      "Spend, tokens and recent runs of this factory: your runs, subagents' runs and classifier and summary calls. Filter by hours back (default 24, 0 for all time), source (chat, cron, page, subagent, job, answer) and a search query. Pass run with a run id for its steps.",
    parameters: Type.Object({
      hours: Type.Optional(Type.Number({ minimum: 0 })),
      source: Type.Optional(StringEnum(["chat", "cron", "page", "subagent", "job", "answer"] as const)),
      query: Type.Optional(Type.String()),
      run: Type.Optional(Type.Integer({ description: "A run id: list its model and tool steps." })),
    }),
    replay: "safe",
    execute: async (args) => {
      const s = deps.settings.get();
      const label = (model: string) => modelLabel(s.models.stack, model, s.models.showAsTiers);
      if (args.run !== undefined) {
        const detail = deps.traces.detail(args.run);
        if (!detail) return toolError(`No run ${args.run}.`);
        const r = detail.run;
        return toolText(
          [
            `Run ${r.id} (${r.source}: ${r.label}) ${r.status}, ${usd(r.cost)}, ${duration(r.endedAt - r.startedAt)}`,
            `prompt: ${r.prompt.slice(0, 400)}`,
            ...detail.steps.map((st) =>
              st.kind === "model"
                ? `- model ${label(st.name)}: ${tokens((st.tokens?.input ?? 0) + (st.tokens?.cacheRead ?? 0))} in, ${tokens(st.tokens?.output ?? 0)} out, ${usd(st.cost)}${st.isError ? " ERROR" : ""}`
                : `- tool ${st.name}${st.isError ? " ERROR" : ""} ${duration(st.durationMs)}: ${st.preview.slice(0, 160)}`,
            ),
          ].join("\n"),
        );
      }
      const hours = args.hours ?? 24;
      const page = deps.traces.page({ hours, source: args.source, q: args.query, limit: 15 });
      const st = page.stats;
      return toolText(
        [
          `${hours ? `Last ${hours}h` : "All time"}: ${st.runs} runs, ${usd(st.cost)}, ${tokens(st.tokens.input + st.tokens.cacheRead)} tokens in, ${tokens(st.tokens.output)} out, ${st.toolCalls} tool calls, ${st.errors} errors.`,
          `By model: ${st.byModel.map((m) => `${label(m.model)} ${usd(m.cost)}`).join(", ") || "none"}`,
          `By tool: ${st.byTool.slice(0, 8).map((t) => `${t.name} ${t.calls}`).join(", ") || "none"}`,
          `By source: ${st.bySource.map((b) => `${b.source} ${b.runs} runs ${usd(b.cost)}`).join(", ") || "none"}`,
          `Outside runs: ${st.aux.byKind.map((k) => `${k.kind} ${k.calls} calls ${usd(k.cost)}`).join(", ") || "none"}`,
          "Recent runs:",
          ...page.runs.map((r) => `- ${r.id} ${ago(r.startedAt)} ${r.source}:${r.label} ${r.status} ${usd(r.cost)}: ${r.prompt.slice(0, 80).replace(/\s+/g, " ")}`),
        ].join("\n"),
      );
    },
  });
}
