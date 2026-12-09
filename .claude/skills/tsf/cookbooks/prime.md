# Prime

## Purpose

Learn the Tiny Software Factory in this codebase as a whole before working on it: what it is for, how it is built, how it is configured, and what it is doing right now. Read only. Change nothing, start nothing.

## Workflow

1. List the factory's files, committed or not: `git ls-files --cached --others --exclude-standard .tsf .claude/skills/tsf .agents/skills/tsf` (outside git: `find .tsf .claude/skills/tsf .agents/skills/tsf \( -name node_modules -o -name dist -o -name .data \) -prune -o -type f -print`).
2. Read [terminology.md](terminology.md) for the shared words and the parity table, then [../references/architecture.md](../references/architecture.md): the file map, the data flow, durability, and the shortcuts TSF takes on purpose.
3. Read `.tsf/settings.json` (fields in [../references/settings.md](../references/settings.md)): name, workspace, theme, model tier and thinking, compaction, cron jobs.
4. Read the agent's prompts in `.tsf/apps/tsf-server/prompt_engineering/agents/`: `factory/SYSTEM_PROMPT.md` (its mission), the `factory/USER_PROMPT_*.md` wrappers for cron runs, page buttons, job steps and subagent reports, and `subagent/` and `tool-summary/`.
5. Read `.tsf/apps/tsf-server/harness_engineering/index.ts` and each extension's `prompt.md`: the extensions and tools the agent has, and the `subagent` extension only subagents run.
6. Read every job file in `.tsf/apps/tsf-server/jobs/`: what each run does, its steps and its suggested schedule.
7. Read `.tsf/justfile` and [../references/cli.md](../references/cli.md): the recipes and every `tsf` command.
8. Check the live factory with `tsf health`. When it answers, run `tsf status`, `tsf cron list`, `tsf jobs`, `tsf subagents`, `tsf prefs`, `tsf pages` and `tsf traces --hours 24`. When it does not, note that it is down and leave it down.
9. Summarize your understanding: the factory's mission, its stack (pi-durable server, Vue client, CLI, shared types), where the agent's prompts, tools, jobs, settings and data live, its model tier, its cron prompts and cron jobs, its subagents and preferences, its live state and spend, and which cookbook in the routing table handles which kind of change.
