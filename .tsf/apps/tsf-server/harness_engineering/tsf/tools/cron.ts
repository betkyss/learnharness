// tsf_cron: the agent's side of Settings > Cron. List, create, update, delete and run scheduled prompts.
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { describeCron, until } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["list", "create", "update", "delete", "run"] as const;

export function cronTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_cron",
    description:
      "Scheduled prompts. list shows every job; create needs name, schedule and prompt; update changes any field of a job by id; delete removes it; run sends its prompt now. A schedule is a five-field cron expression (minute hour day-of-month month day-of-week) in the factory's time zone.",
    parameters: Type.Object({
      action: StringEnum(ACTIONS, { description: "list, create, update, delete or run." }),
      id: Type.Optional(Type.String({ description: "The job's id (update, delete, run). create makes one from the name." })),
      name: Type.Optional(Type.String()),
      schedule: Type.Optional(Type.String({ description: 'For example "*/15 * * * *" or "0 9 * * 1-5".' })),
      prompt: Type.Optional(
        Type.String({
          description:
            "The message you get on every run, in markdown, in the user prompt format: ## Purpose (one or two sentences), ## Variables (optional: - `NAME`: value, reused by name), ## Instructions (optional: rules and edge cases), ## Workflow (numbered steps), ## Definition Of Done (checkable, ending with the reply's shape).",
        }),
      ),
      enabled: Type.Optional(Type.Boolean()),
    }),
    enums: { action: ACTIONS },
    example: {
      action: "create",
      name: "Morning pulse",
      schedule: "0 9 * * 1-5",
      prompt:
        "## Purpose\n\nKeep the Pulse page current with yesterday's commits.\n\n## Variables\n\n- `PAGE`: Pulse\n\n## Workflow\n\n1. Read yesterday's commits with git log.\n2. Add a dated entry to the top of `PAGE`.\n\n## Definition Of Done\n\n- `PAGE` lists every commit from yesterday.\n- Your reply is one sentence.",
    },
    execute: async (args) => {
      try {
        if (args.action === "list") {
          const jobs = deps.cron.list();
          if (!jobs.length) return toolText(`No cron jobs. Times are in ${deps.config.timeZone}.`);
          return toolText(
            [
              `Times are in ${deps.config.timeZone}.`,
              ...jobs.map(
                (j) =>
                  `- ${j.id}: "${j.name}" ${j.schedule} (${j.description}), ${j.enabled ? `on, next ${until(j.nextRun)}` : "off"}${j.lastRun ? `, last ${new Date(j.lastRun.at).toISOString()} ${j.lastRun.status}` : ""}${j.error ? `, error: ${j.error}` : ""}\n  prompt: ${j.prompt}`,
              ),
            ].join("\n"),
          );
        }
        if (args.action === "create") {
          if (!args.name || !args.schedule || !args.prompt) return toolError("create needs name, schedule and prompt.");
          const job = deps.cron.create({ id: args.id, name: args.name, schedule: args.schedule, prompt: args.prompt, enabled: args.enabled });
          return toolText(`Created cron job ${job.id}: ${describeCron(job.schedule)}, ${job.enabled ? "on" : "off"}.`);
        }
        if (!args.id) return toolError(`${args.action} needs the job id.`, ['Call tsf_cron with action "list" for ids.']);
        if (args.action === "delete") {
          deps.cron.delete(args.id);
          return toolText(`Deleted cron job ${args.id}.`);
        }
        if (args.action === "run") {
          const result = await deps.cron.run(args.id);
          return toolText(`Queued a run of ${args.id} (submission ${result.submissionId}). It starts after your current work ends.`);
        }
        const job = deps.cron.update(args.id, { name: args.name, schedule: args.schedule, prompt: args.prompt, enabled: args.enabled });
        return toolText(`Updated cron job ${job.id}: ${describeCron(job.schedule)}, ${job.enabled ? "on" : "off"}.`);
      } catch (error) {
        if (error instanceof SettingsError) return toolError(error.message);
        throw error;
      }
    },
  });
}
