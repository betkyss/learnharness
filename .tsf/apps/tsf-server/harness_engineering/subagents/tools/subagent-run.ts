// subagent_run: start a specialized subagent for one task. Returns its id at once and never blocks the agent: the answer
// comes back later as a message from the subagent (USER_PROMPT_subagent_report.md).
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { GRADES, THINKING_LEVELS, tierLabel, usd, type SubagentInfo } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SubagentError } from "../../../src/factory/subagents.ts";

/** A subagent as the model reads it. */
export function subagentText(deps: FactoryDeps, info: SubagentInfo, full = true): string {
  const head = `${info.id} "${info.name}" ${info.status}${info.stopReason ? ` (${info.stopReason})` : ""}, ${tierLabel(info.model)}, ${deps.subagents.budgetLine(info)}`;
  if (!full) return head;
  return [head, `task: ${info.prompt.slice(0, 600)}`, ...(info.result ? [`answer:\n${info.result}`] : info.status === "running" ? ["Still working."] : [])].join("\n");
}

export function subagentRunTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "subagent_run",
    description:
      "Start a specialized subagent: a one-off agent with its own tier, system prompt, tools and a spend and time budget, for one self-contained task. Returns its id at once and runs in the background; its answer comes back later as a message from it. Start several in one turn to run them in parallel, then keep working or end your turn.",
    parameters: Type.Object({
      name: Type.String({ description: "Two to four words for what it specializes in, like Funnel analyst." }),
      prompt: Type.String({ description: "The task, in the user prompt format: Purpose, Workflow, Definition Of Done ending with the answer's shape." }),
      system_prompt: Type.Optional(Type.String({ description: "Its specialization: who it is, what it knows, how it works, what a great answer looks like." })),
      model: Type.Optional(StringEnum(GRADES, { description: "The grade it runs on. Default from Settings > Subagents." })),
      thinking: Type.Optional(StringEnum(THINKING_LEVELS)),
      extensions: Type.Optional(Type.Array(Type.String(), { description: "Which extensions it runs: coding-tools (read, write, edit, bash; the default), pages, images, classifier, preferences." })),
      tools: Type.Optional(Type.Array(Type.String(), { description: "Narrow it to these tools of its extensions, like read and bash. Default: every tool of its extensions." })),
      max_spend: Type.Optional(Type.Number({ description: "Dollars it may spend. Code stops it there." })),
      max_minutes: Type.Optional(Type.Number({ description: "Minutes it may run. Code stops it there." })),
    }),
    example: {
      name: "Dependency auditor",
      system_prompt: "You audit npm dependencies. You read package.json and lock files, check versions against what the code uses, and rank risks.",
      prompt: "## Purpose\n\nList the three riskiest outdated dependencies in apps/.\n\n## Workflow\n\n1. Read each package.json.\n2. Run npm outdated in each app.\n\n## Definition Of Done\n\n- Three dependencies, each with why it matters, in a short list.",
      model: "B",
      extensions: ["coding-tools"],
      tools: ["read", "bash"],
      max_spend: 0.1,
      max_minutes: 5,
    },
    enums: { model: GRADES, thinking: THINKING_LEVELS },
    execute: async (args, api) => {
      try {
        const info = await deps.subagents.run(
          {
            name: args.name,
            prompt: args.prompt,
            systemPrompt: args.system_prompt,
            model: args.model,
            thinking: args.thinking,
            extensions: args.extensions,
            tools: args.tools,
            maxSpend: args.max_spend,
            maxMinutes: args.max_minutes,
            notify: true,
          },
          { kind: "agent" },
          `agent:${api.taskId}`,
        );
        return toolText(`Started ${info.id} "${info.name}" on ${tierLabel(info.model)} with ${usd(info.maxSpend)} and ${Math.round(info.maxMs / 60_000)} minutes. It runs in the background and its answer arrives as a message from it; subagent_read ${info.id} shows where it stands.`, {
          subagentId: info.id,
        });
      } catch (error) {
        if (error instanceof SubagentError) return toolError(error.message);
        throw error;
      }
    },
  });
}
