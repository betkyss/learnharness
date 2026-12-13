// jobs_list, jobs_run, jobs_read and jobs_stop: durable jobs from the agent's side.
import { Type } from "@earendil-works/pi-ai";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { LEARNING_JOB, ago, clip, describeCron, duration, usd, type JobRunInfo } from "@tsf/shared";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { chatRequest, requestedAnalysis } from "../../../src/learning-friction/request.ts";
import { JobError } from "../../../src/factory/jobs.ts";

/** A run as the model reads it: status and cost, each step, and the result. */
export function runText(run: JobRunInfo, full = true): string {
  const head = `run ${run.id} of ${run.jobId} "${run.jobName}" ${run.status} (${run.trigger}), ${usd(run.cost)}, ${duration((run.endedAt ?? Date.now()) - run.startedAt) || "0s"}${run.summary ? `: ${run.summary}` : ""}`;
  if (!full) return head;
  if (run.jobId === LEARNING_JOB && (run.result as { link?: string } | undefined)?.link) {
    const { link, remaining } = run.result as { link: string; remaining?: boolean };
    return head + "\n[Открыть отчёт](" + link + ")" + (remaining ? " Бюджет исчерпан. Продолжение по resumeRunId " + run.id : "");
  }
  return [
    head,
    ...run.steps.map((s) => `- ${s.key} (${s.kind}) ${s.status}${s.cost ? ` ${usd(s.cost)}` : ""}${s.subagentId ? ` ${s.subagentId}` : ""}${s.note ? `: ${s.note}` : ""}`),
    ...(run.result !== undefined && Object.keys(run.result as object).length ? [`result: ${clip(JSON.stringify(run.result), 3000)}`] : []),
    ...(run.error ? [`error: ${run.error}`] : []),
  ].join("\n");
}

export function jobsListTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "jobs_list",
    description: "Every durable job the factory has (files in jobs/), what each does, its suggested schedule, and its newest runs.",
    parameters: Type.Object({}),
    replay: "safe",
    execute: async () => {
      const jobs = deps.jobs.list();
      if (!jobs.length) return toolText("No jobs yet. A job is a file in .tsf/apps/tsf-server/jobs/ that the in-loop agent writes.");
      return toolText(
        jobs
          .map((j) => {
            const runs = deps.jobs.runs(3, j.id);
            return [
              `${j.id} "${j.name}"${j.schedule ? `, suggests ${describeCron(j.schedule)}` : ""}${j.error ? `, does not load: ${j.error}` : ""}`,
              `  ${j.description}`,
              ...runs.map((r) => `  last: ${runText(r, false)} ${ago(r.startedAt)}`),
            ].join("\n");
          })
          .join("\n"),
      );
    },
  });
}

/** A manual call from the cron tool is still an agent action, never a scheduled tick. */
export async function runLearningFromAgent(
  deps: FactoryDeps, api: Pick<ToolExecutionApi, "conversationId" | "callId" | "taskId">, input: Record<string, unknown> = {},
) {
  const chat = await deps.agent().chatForCall(Number(api.conversationId), api.callId);
  const direct = chat && requestedAnalysis(chat.text, input, chat.previous);
  const request = direct ? chatRequest(chat.id) : `agent:${api.taskId}`;
  const run = deps.jobs.run(LEARNING_JOB, { trigger: "agent", input, request, notify: true });
  if (run.status !== "running") return toolText(runText(run), { jobRunId: run.id });
  const status = direct ? "Анализ запущен." : "Нужно твоё решение в тикете в колонке «Запрос к человеку». До этого уроки не читаю.";
  return toolText(`Запуск №${run.id}. ${status} Отчёт придёт после завершения. Не запускай второй раз и не создавай страницу вручную.`, { jobRunId: run.id });
}

export function jobsRunTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "jobs_run",
    description:
      "Start a run of a durable job. Returns the run id at once. When the run ends, its steps and result come back to you as a message from the job (notify, default true); jobs_read reads it any time. Do not wait on a run: a job that hands you a step needs you to end your turn first.",
    parameters: Type.Object({
      id: Type.String({ description: "The job id, from jobs_list." }),
      input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "What the run starts with, if the job takes input." })),
      notify: Type.Optional(Type.Boolean({ description: "Post the result to you as a message when the run ends. Default true." })),
      wait_seconds: Type.Optional(
        Type.Number({ description: "Wait up to this long for a run of pure code to finish. Stops early when the run hands you a step. Default 0." }),
      ),
    }),
    example: { id: "pulse" },
    execute: async (args, api) => {
      try {
        if (args.id === LEARNING_JOB && args.input?.mode !== "history") return await runLearningFromAgent(deps, api, args.input);
        const notify = args.id === LEARNING_JOB || args.notify !== false;
        const run = deps.jobs.run(args.id, { trigger: "agent", input: args.input, request: `agent:${api.taskId}`, notify });
        const started = `Started run ${run.id} of ${run.jobId}.${notify ? " Its result comes back to you as a message when it ends; end your turn now so you can do any step it hands you." : ` Read it with jobs_read ${run.id}.`}`;
        if (!args.wait_seconds) return toolText(started, { jobRunId: run.id });
        const done = (await deps.jobs.wait(run.id, Math.min(args.wait_seconds, 600) * 1000, { untilAgent: true })) ?? run;
        if (done.status === "running" && done.steps.some((s) => s.kind === "agent" && s.status === "running"))
          return toolText(`${runText(done)}\nThe run is waiting for you: its agent step reaches you as a message after this turn. End your turn now.`, { jobRunId: run.id });
        return toolText(runText(done), { jobRunId: run.id });
      } catch (error) {
        if (error instanceof JobError) return toolError(error.message);
        throw error;
      }
    },
  });
}

export function jobsReadTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "jobs_read",
    description: "Read a job run by id: its status, each step with what it found and cost, and its result. Without an id, the newest runs.",
    parameters: Type.Object({
      run: Type.Optional(Type.Integer({ description: "A run id." })),
      job: Type.Optional(Type.String({ description: "Without run: only this job's runs." })),
      wait_seconds: Type.Optional(Type.Number({ description: "Wait up to this long for a running one to finish. Default 0." })),
    }),
    replay: "safe",
    execute: async (args) => {
      if (args.run === undefined) {
        const runs = deps.jobs.runs(10, args.job);
        return toolText(runs.length ? runs.map((r) => `${runText(r, false)} ${ago(r.startedAt)}`).join("\n") : "No job runs yet.");
      }
      const run = args.wait_seconds ? await deps.jobs.wait(args.run, Math.min(args.wait_seconds, 600) * 1000, { untilAgent: true }) : deps.jobs.getRun(args.run);
      if (!run) return toolError(`No job run ${args.run}.`, ["Call jobs_read without run for the newest."]);
      const waiting = run.status === "running" && run.steps.some((s) => s.kind === "agent" && s.status === "running");
      return toolText(`${runText(run)}${waiting ? "\nThe run is waiting for you: its agent step reaches you as a message after this turn. End your turn now." : ""}`);
    },
  });
}

export function jobsStopTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "jobs_stop",
    description: "Stop a running job run by id. Its finished steps stay saved; subagents it started are stopped too.",
    parameters: Type.Object({ run: Type.Integer({ description: "A run id." }) }),
    execute: async (args) => {
      try {
        return toolText(runText(await deps.jobs.stop(args.run)));
      } catch (error) {
        if (error instanceof JobError) return toolError(error.message);
        throw error;
      }
    },
  });
}
