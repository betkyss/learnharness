# Durable jobs

## Purpose

A durable job is a prebuilt workflow of code plus agents: one TypeScript file in a member's `.tsf/apps/tsf-server/jobs/<member id>/` that the in-loop agent (you) writes and that member runs. It answers the cost trade-off of cron prompts. A cron prompt wakes the whole agent on every run, even when there is nothing to do. A job does the deterministic part in code for free, asks the classifier model the small questions for a fraction of a cent, and spends on subagents and the agent only where the work needs them.

## The four kinds of step

```ts
import { defineJob } from "#jobs";

export default defineJob({
  name: "Pulse",
  description: "What a run does and what it costs.",
  schedule: "*/30 * * * *",            // optional: shows as a cron job, off, until someone turns it on
  async run(job) {
    const facts = await job.step("read", () => readTheThing());                 // code
    const v = await job.classify("triage", { facts }, { matters: { type: "noul", instructions: "..." } }); // classifier
    const found = await job.subagent("dig", { name: "Analyst", prompt: "...", model: "B", maxSpend: 0.1 }); // subagent
    const reply = await job.agent("write", "## Purpose\n\n...\n\n## Definition Of Done\n\n- ...");         // the agent
    return { summary: reply.text };
  },
});
```

| Step | Owns | Costs |
|---|---|---|
| `job.step(key, fn)`, `job.exec(key, command)` | Reading, numbers, dates, thresholds, side effects | Free |
| `job.classify(key, state, questions)` | Bounded judgments: yes or no, pick one, place on a scale ([classifier-model.md](classifier-model.md)) | A fraction of a cent |
| `job.subagent(key, spec)` | Open work in its own context, with a budget ([subagents.md](subagents.md)). Several run in parallel with `Promise.all` | Its budget, at most |
| `job.agent(key, prompt)` | Work that belongs in the factory agent's conversation: pages, the list, anything the engineer reads. Returns its `text` and `cost` | A run of the agent |

Also on `job`: `input` (what the run started with), `trigger` (agent, cron or user), `lastDoneAt` (when the last finished run ended), `note(text)` (a progress line), `preferences()` (the engineer's preferences for prompts you write), `signal` (aborts when stopped), `rootDir`, `tsfDir`, `timeZone`, and `factory` (every service: pages, ui, traces, settings).

## Durability

Every step's result is saved in `tsf.sqlite` (`job_steps`) when it finishes. A restart reruns `run()`, and each finished step returns its saved value instead of running again: the run continues at the step it was on, and nothing is paid for twice. So:

- Give each step a stable key that is unique within the run (`dig-${item.id}`, not `dig-${Math.random()}`).
- Keep side effects inside steps.
- Keep what a step returns JSON.
- A subagent step reattaches to the same subagent after a restart; an agent step finds its submission by request id instead of sending twice.

## Rules

- **Earlier runs.** `job.factory.jobs.runs(10, "<job id>")` lists this job's recent runs with their results. Return what a later run must skip (keys reported, keys the classifier declined) in `run()`'s result, and read it back there.
- **The in-loop agent writes jobs.** The factory agent runs (`jobs_run`), reads (`jobs_read`), stops (`jobs_stop`) and schedules them (`tsf_cron` with `job`), and changes job files only when the engineer asks.
- **The agent never waits on a run.** A run the agent starts reports back as a "Job: <name>" message when it ends (`notify`, default on). A wait in `jobs_run` or `jobs_read` stops early at an agent step, because that step needs the agent to end its turn first. Runs started by cron, the CLI or the UI do not report to the agent.
- **No calendar dates on screen.** Dates belong in code and queries; what a step note, a summary or an agent prompt shows the engineer is relative (`ago()` from `@tsf/shared`, `data-ago` in pages).
- **Code owns numbers.** Compute counts, changes and thresholds in code and put them in the state; never ask the classifier model or a subagent to do arithmetic you can do.
- **Say what it costs.** A quiet run (code and classifier only) and a busy run (subagents and the agent): put both in `description`.
- **Share code with tools through an alias.** When a job and a tool run the same query, put it in `src/<thing>/index.ts` and add `"#<thing>": "./src/<thing>/index.ts"` to `imports` in tsf-server's `package.json`, as `#jobs` and `#classifier` are. One function, used by the tool, the route and the job.
- **Batch the classifier.** One `job.classify` per batch of up to 8 questions, with each question id equal to the metric or item id, so answers map back with no lookup.

## Add one

1. Copy [../templates/job.ts](../templates/job.ts) to `.tsf/apps/tsf-server/jobs/<member id>/<id>.ts`. The file name is the id (kebab-case). It loads without a restart: the factory watches the folder.
2. Test it free: a test in `tsf-server/tests/` that boots with `boot(undefined, { jobsDir })` on the faux model (the classifier answers with its mock, subagents and the agent with scripted replies). See `tests/level2.test.ts`.
3. `just tsf test all`, then one real run: `tsf jobs run <id> --wait 600`. Read `tsf jobs show <run id>` and report the cost.
4. Schedule it: `tsf cron add --name "<Name>" --schedule "<cron>" --job <id>`, or turn on the schedule the file suggests in Settings > Cron.

## Verify

```bash
tsf jobs                      # every job loads (no "does not load")
tsf jobs run <id> --wait 600  # steps with notes and costs, a summary
tsf cron list                 # the cron job sits under Cron jobs
```
