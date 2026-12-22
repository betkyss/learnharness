# Cron: cron prompts and cron jobs

Cron runs work on a schedule, in two kinds that stay apart in Settings > Cron, the CLI and `tsf_cron`:

- A **cron prompt** is a schedule plus the user prompt the agent gets on every run: quick, free form agent work. Every run wakes the agent.
- A **cron job** is a schedule plus a durable job ([jobs.md](jobs.md)): code based work that calls the classifier model, subagents or the agent only where it needs them. A quiet run costs a fraction of a cent.

A job file that suggests a schedule (`schedule` in `defineJob`) shows as a cron job, off, until someone turns it on; turning it on saves it. Entries live in `.tsf/settings.json` under `cron` (a cron job has `job` instead of `prompt`); run history lives in `tsf.sqlite`.

## Commands

```bash
tsf cron list
tsf cron add --name "Morning commits" --schedule "0 9 * * 1-5" --prompt "..."     # a cron prompt, on by default; --off to add it paused
tsf -m member-1 cron add --name "Pulse" --schedule "*/30 * * * *" --job pulse     # a cron job: runs jobs/member-1/pulse.ts
tsf cron update morning-commits --schedule "30 8 * * 1-5" --prompt "..." --on
tsf cron run morning-commits --wait 300                                          # send it now, even when off, and print the answer
tsf cron rm morning-commits
```

The agent has the same powers through `tsf_cron`, so "every Friday at 4, summarize the week" in the chat works too. The UI has Settings > Cron (`R`).

A job's id is the slug of its name when it is created (`tsf cron add --id` or `tsf_cron` create's `id` sets it instead), and it never changes: renaming a job keeps its id. Code that refers to a job, like a gate in `factory.ts`, uses the id, so keep it in one constant.

## Schedules

Five fields in the server's time zone (`TZ` in the root `.env`, else the machine's): minute, hour, day of month, month, day of week.

| Schedule | Runs | Runs per day |
|---|---|---|
| `* * * * *` | every minute | 1440 |
| `*/5 * * * *` | every 5 minutes | 288 |
| `*/15 * * * *` | every 15 minutes | 96 |
| `0 * * * *` | every hour | 24 |
| `0 9 * * *` | daily at 9:00 | 1 |
| `0 9 * * 1-5` | weekdays at 9:00 | 1 on weekdays |
| `0 9 * * 1` | Mondays at 9:00 | 1 a week |

Tell the user the daily cost before scheduling anything frequent: runs per day times the cost of one run (`tsf traces --source cron` after `tsf cron run <id>`). Cached prompts make repeat runs much cheaper than the first.

## Writing the prompt

Write it as instructions to the agent's future self, in markdown, in the [user prompt format](prompts.md#the-user-prompt-format). The server nests it under the `## Job` of `prompt_engineering/agents/factory/USER_PROMPT_cron.md`, which adds the job name, the schedule in words and the time. Settings > Cron and the transcript show it rendered. A run that fires shows in the agent panel as one collapsed row; turn on Show Cron Runs (Settings > Cron, `showCronRuns`) to also see the runs a gate skips, as one line that counts them. Skeleton: [templates/cron-prompt.md](../templates/cron-prompt.md).

- **Purpose**: what one run leaves behind, usually a page kept current.
- **Variables**: the page title, a limit, a label: anything the prompt names twice.
- **Instructions**: what to skip, what not to do (no pushes, deploys or deletes unless the mission allows them), what to do when a source is empty.
- **Workflow**: the steps, with the exact command or source when you know it.
- **Definition Of Done**: what must be true, ending with the reply. Usually one sentence, so the transcript stays readable.

```markdown
## Purpose

Keep the Bug Board page current so the engineer sees open bugs and their age at a glance.

## Variables

- `PAGE`: Bug Board
- `STALE`: 7 days

## Instructions

- Read only: never comment on, label or close an issue.

## Workflow

1. List open bugs with `gh issue list --label bug --json number,title,createdAt`.
2. Write `PAGE`: the count, the 10 newest with their age, and every bug older than `STALE` flagged.

## Definition Of Done

- `PAGE` matches the open bugs right now.
- Your reply is one sentence: what changed on `PAGE`, or that nothing did.
```

## How runs behave

- A tick every 10 s sends whatever came due since the last tick, once. A run that comes due while the agent works queues behind it.
- Runs missed while the server was down are skipped, not replayed. Restarts never double-send: each run's request id is the job plus its scheduled minute.
- Each run shows in the transcript with a Cron chip, and in traces with source `cron`.

## By hand

Edit `.tsf/settings.json` and save; the server reloads it within a second. An invalid job is skipped with a warning in the UI banner and `tsf status`.

```json
{ "id": "morning-commits", "name": "Morning commits", "schedule": "0 9 * * 1-5", "prompt": "...", "enabled": true }
```

`id` is kebab-case and unique. The wrapper prompt is yours to change too ([prompts.md](prompts.md)); it must keep its `## Definition Of Done`.
