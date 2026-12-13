// tsf_cron: the agent's side of Settings > Cron. List, create, update, delete and run scheduled work: cron prompts (a
// prompt the agent gets on a schedule) and cron jobs (a durable job file run on a schedule).
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { LEARNING_JOB, ago, describeCron, until } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { runLearningFromAgent } from "../../jobs/tools/jobs.ts";
import { SettingsError } from "../../../src/factory/settings.ts";

const ACTIONS = ["list", "create", "update", "delete", "run"] as const;

export function cronTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "tsf_cron",
    description:
      "Scheduled work, in two kinds. A cron prompt sends you its prompt on every run: quick, free form agent work. A cron job runs a durable job file (jobs_list shows them) on every run: code based work. list shows both; create needs name, schedule and either prompt or job; update changes any field by id (turning on a job's suggested schedule saves it); delete removes one; run fires it now. A schedule is a five-field cron expression (minute hour day-of-month month day-of-week) in the factory's time zone.",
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
      job: Type.Optional(Type.String({ description: "A cron job: the durable job id to run instead of a prompt." })),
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
    execute: async (args, api) => {
      try {
        if (args.action === "list") {
          const jobs = deps.cron.list();
          if (!jobs.length) return toolText(`No cron prompts or cron jobs. Times are in ${deps.config.timeZone}.`);
          const line = (j: (typeof jobs)[number]) =>
            `- ${j.id}: "${j.name}" ${j.schedule} (${j.description}), ${j.enabled ? `on, next ${until(j.nextRun)}` : j.suggested ? "off, suggested by its job file" : "off"}${j.lastRun ? `, last ${ago(j.lastRun.at)} ${j.lastRun.status}${j.lastRun.jobRunId ? ` (run ${j.lastRun.jobRunId})` : ""}` : ""}${j.error ? `, error: ${j.error}` : ""}\n  ${j.job ? `job: ${j.job}${j.jobInfo ? `, ${j.jobInfo.description}` : ""}` : `prompt: ${j.prompt}`}`;
          const prompts = jobs.filter((j) => j.kind === "prompt");
          const cronJobs = jobs.filter((j) => j.kind === "job");
          return toolText(
            [
              `Times are in ${deps.config.timeZone}.`,
              `Cron prompts:${prompts.length ? "" : " none"}`,
              ...prompts.map(line),
              `Cron jobs:${cronJobs.length ? "" : " none"}`,
              ...cronJobs.map(line),
            ].join("\n"),
          );
        }
        if (args.action === "create") {
          if (!args.name || !args.schedule || (!args.prompt && !args.job)) return toolError("create needs name, schedule and either prompt (a cron prompt) or job (a cron job).");
          const job = deps.cron.create({ id: args.id, name: args.name, schedule: args.schedule, prompt: args.job ? "" : args.prompt, job: args.job, enabled: args.enabled });
          return toolText(`Created cron ${job.job ? `job ${job.id} running ${job.job}` : `prompt ${job.id}`}: ${describeCron(job.schedule)}, ${job.enabled ? "on" : "off"}.`);
        }
        if (!args.id) return toolError(`${args.action} needs the job id.`, ['Call tsf_cron with action "list" for ids.']);
        if (args.action === "delete") {
          deps.cron.delete(args.id);
          return toolText(`Deleted cron job ${args.id}.`);
        }
        if (args.action === "run") {
          if (deps.cron.get(args.id)?.job === LEARNING_JOB) return runLearningFromAgent(deps, api);
          const result = await deps.cron.run(args.id);
          if (result.jobRunId) return toolText(`Started job run ${result.jobRunId} for ${args.id}. Read it with jobs_read ${result.jobRunId}.`);
          return toolText(`Queued a run of ${args.id} (submission ${result.submissionId}). It starts after your current work ends.`);
        }
        const job = deps.cron.update(args.id, { name: args.name, schedule: args.schedule, prompt: args.prompt, job: args.job, enabled: args.enabled });
        return toolText(`Updated cron ${job.job ? "job" : "prompt"} ${job.id}: ${describeCron(job.schedule)}, ${job.enabled ? "on" : "off"}.`);
      } catch (error) {
        if (error instanceof SettingsError) return toolError(error.message);
        throw error;
      }
    },
  });
}
