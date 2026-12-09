# Specialized subagents

## Purpose

A specialized subagent is a one-off durable agent for one self-contained task. The factory agent starts it with `subagent_run`, a job with `job.subagent`, the engineer from Settings > Subagents (`G`) or the CLI. It gets its own conversation, its own tier and thinking, its own specialization (a system prompt), only the tools it needs, and a budget of dollars and minutes. It answers once and is done. Persistent agent teams that keep their own context are a later level.

## What a subagent runs with

- **Extensions:** `subagent` first (who it is, its budget, `check_spend`, `check_time`), then the ones asked for: `coding-tools` by default, also `pages`, `images`, `classifier` and `preferences`. Never `factory`, `subagents`, `jobs`, `tsf`, `identity` or `tool-summary`: it cannot start subagents, run jobs or change the factory.
- **Tools:** a subset of what the factory agent may call. Tools the engineer turned off stay off. `tools: ["read", "bash"]` narrows further.
- **Specialization:** `system_prompt`, rendered after the subagent basics. Write who it is, what it knows, how it works and what a great answer looks like.
- **Budget:** `max_spend` and `max_minutes`. It sees its budget in its prompt and through `check_spend` and `check_time`. At 60% of its time or 80% of its money its prompt tells it to wrap up. At the time limit it gets one last turn with its tools blocked to write its answer (up to a quarter of its time, 5 to 60 seconds), then code stops it; a slow model caught mid-call still answers. At the spend limit code stops it at once and keeps what it last said (`subagents.ts`). Code owns the limits; the model only gets to be graceful about them.

Defaults for anything a call leaves out live in `settings.json` `subagents` (Settings > Subagents, `tsf settings set subagents.max-spend=0.5`): tier A, medium thinking, $0.25 and 10 minutes each, 4 at once. A slow tier makes few calls in a short time limit: the time limit, not the money, usually binds.

## Commands

```bash
tsf subagents                                   # newest, with status, tier and spend
tsf subagents run --name "Readme reader" --system "You explain docs to newcomers." \
  --prompt "Read README.md and say what this repo is." --model C+ --tools read --max-spend 0.05 --minutes 3 --wait 200
tsf subagents show sa-1                         # task, answer, budget
tsf subagents stop sa-1
```

The agent: `subagent_run` (never blocks: it returns the id at once, several in one turn run in parallel, and each answer arrives later as a "Subagent" message that also lists the subagents still running), `subagent_read` (never waits), `subagent_stop`. The agent never mentions what a subagent cost; Settings > Subagents shows it. Jobs are the place that waits: `job.subagent` returns the answer to the job's code.

## When to reach for one

- Big, separable or parallel work: compare options, read a large area, dig into one metric each.
- Work that would bloat the factory agent's context.
- Work a cheaper tier can do: Lightweight for lookups and summaries, Workhorse for analysis.

Not for small judgments over many items: that is the classifier model. Not for anything that needs the engineer: subagents cannot ask.

## Verify

```bash
tsf subagents run --name "Smoke" --prompt "Say hi." --model C+ --max-spend 0.02 --minutes 1 --wait 60
tsf traces --source subagent --hours 1           # its run, its cost
```
