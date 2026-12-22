---
name: tsf
description: "Install, initialize, configure, operate, customize and deploy this codebase's Tiny Software Factory (.tsf/), a small agent team of durable always-on pi-durable agents (a Lead and specialized members that talk in conversations, one UI with the SAT switcher), each with generative UI pages, cron prompts and cron jobs, specialized subagents, durable jobs, the classifier model, user preferences, model tiers, traces and a bearer-token API, living next to the code it works on. Use when the user invokes /tsf or $tsf, mentions the tiny software factory, tsf or .tsf/, or wants to init a factory into a codebase, configure it for a use case, install, prime (learn the whole system), start, stop, open, message, schedule, point at a problem, add tools, jobs or extensions, change prompts, models, themes or the UI, read costs, or run the factory on an agent sandbox: exe.dev by default, a Mac mini or a Linux box."
argument-hint: "[init <target dir> | configure <prompt or prompt file> | install | prime | up | status | <what the factory should do or become>]"
---

# tsf

## LearnHarness

This factory already has its team. Keep the existing setup. Read [the local migration and operations guide](../../../.tsf/MIGRATION.md) before touching data, launchd, member profiles or automation. The generic init and sandbox move recipes are not upgrade paths.

- Lead handles coordination. A plain send goes to Lead. Use `-m developer` for the board, ordinary pages and deployment. Use `-m analyst` for lesson reports, history and the learning schedule. Select a member explicitly for provider operations.
- Keep the single LearnHarness database alongside the team database. The board and reports share IDs, decisions, saved steps and evidence. Preserve the member directories, team-wide images, reports, deployment state and Telegram offset.
- Only the engineer queues a report group and answers a gate. Team messages do not authorize a new analysis. Never include a lesson transcript in a team message.
- The production service uses launchd with KeepAlive. Avoid starting a second instance. TSF deployment and installing LearnHarness.app are independent operations.


## Purpose

A Tiny Software Factory (TSF) is durable, proactive agents that solve a specific problem for you around the clock, in a dedicated workflow you can optionally step into. It lives in `.tsf/` at the root of a codebase so it can see into that codebase. At Level 3 it is a **small agent team**: one `.tsf/`, one process and one UI holding a Lead and specialized members. Each member is a full factory with its own durable agent, list, focus, tools, cron and jobs; the Lead's list is the team's conversations. A list on the left, the open item in the center, the member's agent on the right, and the SAT switcher (`` ` ``) to move between members. This skill initializes it into a codebase, configures it for one use case, runs it, and grows it.

TSF teaches fast, lossy patterns on purpose: a few persistent members with one-off subagents, JSON config files, HTML pages written by the agent, cron and jobs inside the server, SQLite on one box, one process and one token. They get you to a useful result today. Say so when a request outgrows them.

## The factory

| Piece | Where | What it does |
|---|---|---|
| Server | `.tsf/apps/tsf-server/` | One process for the team: every member's pi-durable harness and agent, cron, pages, traces, the team service, the HTTP and SSE API; serves the client on port 4900 |
| Team | `.tsf/apps/tsf-server/src/team/` | `openTeam` opens every member (the Lead first), the team settings, `team.sqlite` (conversations, team messages, status lines) and the team service. See [cookbooks/team.md](cookbooks/team.md) |
| Harness | `.tsf/apps/tsf-server/harness_engineering/<extension>/` | One catalog of extensions, each with its tools and its `prompt.md` section. A member installs the ones its team entry lists. `team/` holds the team tools |
| Prompts | `.tsf/apps/tsf-server/prompt_engineering/` | `members/<id>/SYSTEM_PROMPT.md` (each member's mission), `agents/factory/USER_PROMPT_*.md` (cron, page, job step, subagent report and team message wrappers), `agents/subagent/` and `agents/tool-summary/` |
| Jobs | `.tsf/apps/tsf-server/jobs/<id>/` | Each member's durable jobs: one file each, `defineJob` from `#jobs`. Code steps, classifier steps, subagent steps and agent steps, each saved as it finishes. The Lead's `team-catch-up` ships on |
| Client | `.tsf/apps/tsf-client/` | Vue 3: the member's list left, its open item center, its agent right, the SAT switcher, settings, hotkeys |
| CLI | `.tsf/apps/tsf-cli/` | `tsf`: every operation over the same API |
| Shared | `.tsf/apps/shared/` | Wire types, routes, model tiers, themes, transcript reducer |
| Team settings | `.tsf/settings.json` | The team: name, members in order, the Lead, the team-wide look (theme, custom themes, brand, animations, hotkeys), the communication limits. Validated and hot reloaded |
| Member settings | `.tsf/members/<id>/settings.json` | One per member, the Level 2 schema: name, workspace, relay providers, model stack, agent core four, cron, subagents, nav bars. Validated and hot reloaded |
| Data | `.tsf/apps/tsf-server/.data/` | `team.sqlite` (conversations, team messages, status lines), `members/<id>/` (`agent.sqlite` for the member and its subagents, `tsf.sqlite` for its pages, cron runs, traces, job runs, subagents, preferences, tool summaries, `auth.json` for saved keys and OAuth, `models-cache.json`), `token`, `logs/`, `images/` (team-wide, git ignored) |
| Recipes | `.tsf/justfile`, `.tsf/just/` | `just tsf <recipe>` from the root once mounted, or `just <recipe>` inside `.tsf/` |

`tsf <command>` below means `just tsf cli <command>`. Without the root justfile mount, run `node .tsf/apps/tsf-cli/src/main.ts <command>` from anywhere in the codebase. Every command takes `-m <id>` (`--member`) and then reaches that member's factory, with every operation it has; without it, it reaches the Lead. `tsf team` is the roster and `tsf conversations` the team's threads.

## Rules

1. **Operate through the CLI or the API.** It is the surface the UI and the agent's own tools use, so every change shows up live in the UI.
2. **Never print, paste or log the token.** `tsf open` signs a browser in. Scripts and the CLI read `.data/token` themselves. Do not run `tsf token` for the user.
3. **Never ask the user to paste an API key or OAuth credential into the chat.** Save keys in Settings > Model > Providers for one member or in the codebase root `.env` (check presence with `grep -q`, never `cat`); OpenAI Codex and Google Antigravity subscriptions sign in through Settings > Model > Providers or `tsf auth login` and live per member in `.data/members/<id>/auth.json`.
4. **Models are tiers and grades** (SOTA S+, S and S-, Workhorse A+ to B-, Lightweight C+ and C). Do not surface real model names in the UI, in pages or to the user unless they ask; the stack in `settings.json` maps each grade to a provider (`antigravity`, `openai-codex` `openrouter` or a configured relay) and model.
5. **Test wiring for free first.** Server code changes: `just tsf test all`, then `just tsf restart`. Use `just tsf faux` (scripted model, no spend) to try tools and pages.
6. **UI text never uses `|` or `·` as separators, and never shows a calendar date**, in the client, in pages and in what the agent says. Relative times only ("3 days ago", `data-ago` in pages, `ago()` in the client); weekdays and clock times are fine. Spacious, low text, theme variables only (the core four mark's four colors are the one exception).
7. **Level 3 is a small agent team: one Lead and specialized members that talk in conversations. Each member is a full Level 2 factory.** Within a member, specialized subagents run one task each inside a budget and are gone; durable jobs are code plus agents; the classifier model makes many small judgments. The Lead delegates and never does a member's work. Recurring free form work is a cron prompt, recurring code based work is a cron job, extra capability is a tool, and a new lane of work is a member.
8. **Real sends cost money.** Say what a cron schedule will cost per day when it runs often.
9. **Agentic access parity.** Everything the UI can do, the agent can do with a tool. A new UI control ships with its tool in the same change. Deliberate human-only exceptions: the engineer's answer to a human gate (Approve), saving and deleting secrets, subscription OAuth sign-in/sign-out (`auth login`/`code`/`cancel`/`logout`), and UI-only controls ([configure.md](cookbooks/configure.md#patterns-worth-reusing), [terminology.md](cookbooks/terminology.md#agentic-access-parity)). Use the words in [cookbooks/terminology.md](cookbooks/terminology.md).
10. **The in-loop agent writes jobs; the factory runs them.** You write and change job files (`jobs/`), extensions and tools. The factory agent runs, reads and schedules jobs with its tools, and only changes factory code when the engineer asks.

## Routing

| The user wants to | Read |
|---|---|
| Learn the whole system before working on it: what it is for, how it is built and configured, what it is doing now | [cookbooks/prime.md](cookbooks/prime.md) |
| Know what a term means, or check that the agent can do everything the UI can | [cookbooks/terminology.md](cookbooks/terminology.md) |
| Work with the team: members, the Lead, conversations, team tools, status lines, the catch-up job, member themes, the SAT switcher, or configure a member (its role, list, extensions, mission, or a new id) | [cookbooks/team.md](cookbooks/team.md) |
| Initialize: copy this template (the Empty Factory) into a target codebase and boot it (`/tsf init <dir>`, asks for the dir when missing) | [cookbooks/init.md](cookbooks/init.md) |
| Configure: turn an initialized factory into a Running Factory for one use case from a prompt (`/tsf configure <prompt or file>`): the list, the focus, the data, the extension, the jobs | [cookbooks/configure.md](cookbooks/configure.md) |
| Install the factory in this codebase, first boot ("BAM") | [cookbooks/install.md](cookbooks/install.md) |
| Start, stop, open, check, message or watch the agent | [cookbooks/operate.md](cookbooks/operate.md) |
| Point the factory at a problem: mission, cron, first pages | [cookbooks/mission.md](cookbooks/mission.md) |
| Schedule, change, run or remove recurring work: cron prompts and cron jobs | [cookbooks/cron.md](cookbooks/cron.md) |
| Write or change a durable job: code plus classifier, subagent and agent steps | [cookbooks/jobs.md](cookbooks/jobs.md) |
| Specialized subagents: defaults, budgets, tool subsets, and when the agent should reach for one | [cookbooks/subagents.md](cookbooks/subagents.md) |
| Use the classifier model (cheap typed judgments) in the agent, a job, a gate or code | [cookbooks/classifier-model.md](cookbooks/classifier-model.md) |
| User preferences: thumbs in pages, agents that learn, eager and lazy loading | [cookbooks/preferences.md](cookbooks/preferences.md) |
| Build or change pages and folders (generative UI) | [cookbooks/pages.md](cookbooks/pages.md) |
| Generate or edit images, change the image model | [cookbooks/images.md](cookbooks/images.md) |
| Give the agent a new tool (an API, a script, a query) | [cookbooks/add-tool.md](cookbooks/add-tool.md) |
| Add an extension: a bundle of tools, a prompt section, hooks | [cookbooks/add-extension.md](cookbooks/add-extension.md) |
| Change the system prompt, the cron or page wrappers, a section | [cookbooks/prompts.md](cookbooks/prompts.md) |
| Connect subscriptions and relays or change models, tiers, thinking, context or compaction | [cookbooks/models.md](cookbooks/models.md) |
| Add or change a theme | [cookbooks/themes.md](cookbooks/themes.md) |
| Change the web client: a panel, a settings tab, a hotkey | [cookbooks/client-ui.md](cookbooks/client-ui.md) |
| Run it on exe.dev, a Mac mini or a Linux box | [cookbooks/deploy.md](cookbooks/deploy.md) |
| Pick or set up the sandbox it runs on: the provider (exe.dev by default), size, URLs, sharing | [agent-sandboxes/README.md](agent-sandboxes/README.md) |
| Read spend, tokens and traces | [cookbooks/observability.md](cookbooks/observability.md) |
| Fix something that is broken | [cookbooks/troubleshoot.md](cookbooks/troubleshoot.md) |

References: [architecture](references/architecture.md) (file map, data flow, durability), [settings](references/settings.md) (`settings.json` schema), [api](references/api.md) (routes, stream frames, curl), [cli](references/cli.md) (every `tsf` command). Templates: [tool](templates/tool.ts), [extension](templates/extension.ts), [section](templates/prompt.md), [page](templates/page.html), [cron prompt](templates/cron-prompt.md), [job](templates/job.ts), [specialize](templates/specialize/README.md) (a Running Factory's own list, end to end).

## Workflow

1. **Check the ground.** Does `.tsf/settings.json` exist at the codebase root? Is the factory running (`tsf health`)? Which member does the request belong to (`tsf team`)? Read `.tsf/settings.json` and that member's `.tsf/members/<id>/settings.json` before changing configuration.
2. **Route** with the table and read only the cookbooks it names. A request like "make this factory watch our deploys" is a mission (mission.md) that may also need a tool (add-tool.md).
3. **Act.** Operations through `tsf`; code through files, following the templates.
4. **Verify** with the cookbook's checks: `tsf status` (every member), `tsf -m <id> tools`, `tsf -m <id> cron list`, `tsf -m <id> pages`, `tsf -m <id> traces`, `just tsf test all`.
5. **Report** in the format below.

## Examples

Invoke as `/tsf <request>` (Claude Code, Antigravity) or `$tsf <request>` (Codex):

**`prime`**: a read-only tour of the files, architecture, settings, prompts, tools and live state, ending in a summary of how the factory works and where each kind of change goes.

**`init ~/code/acme-api`**: the template copied into the target with a fresh `settings.json`, its own provider connection and the first free ports (chosen for you, never asked), the recipes mounted, booted and committed (`tsf init`). It stops there: the factory is an Empty Factory in its new home, ready to configure. Without a directory it asks for one.

**`configure ../tsf-2/prompts/demo/analytics-factory-configuration.md`** (run in the target): the prompt names the use case, the list on the left, the focus in the center, the data and the jobs. The skill builds them: the store, the extension with a tool per operation, the UI, the CLI, the mission, the jobs and their cron entries, tests, and a commit (`tsf configure`). Then the near-loop agent and you specialize it from there.

**`install`**: Node 24 and provider connections checked, apps installed, `mod tsf '.tsf'` added to the root justfile when the user agrees, free tests pass, `just tsf up` opens the factory.

**`connect Codex for Member 1`**: use Settings > Model > Providers for Member 1 or `tsf -m member-1 auth login openai-codex --device`. The engineer completes sign-in. Verify with `tsf -m member-1 auth status` and change only the requested grades.

**`schedule a weekday 9am summary of yesterday's commits`**: `tsf -m member-1 cron add --name "Morning commits" --schedule "0 9 * * 1-5" --prompt "..."`, then `tsf -m member-1 cron run morning-commits --wait 300` once to prove it.

**`have the team say what each member could specialize in`**: `tsf send "Ask Member 1 and Member 2, in one group conversation, to each build a one-card page saying what they could specialize in. Close the conversation with a summary." --wait 300` to the Lead, then `tsf conversations` and `tsf -m member-1 pages` to see it land.

**`add a job that checks the build every hour and only wakes the agent when it fails`**: `jobs/<member id>/build-watch.ts` from [templates/job.ts](templates/job.ts) (a code step runs the build, a classifier step reads the failure, an agent step only when it matters), a test, `tsf -m <member id> jobs run build-watch --wait 300` once, then `tsf -m <member id> cron add --name "Build watch" --schedule "0 * * * *" --job build-watch`.

**`deploy to exe.dev`**: the VM created at the size the work needs ([exe-dev.md](agent-sandboxes/exe-dev.md)), `just tsf deploy up exe:<name>`, then `just tsf deploy open exe:<name>`. A factory that commits on the box deploys in git mode, and `just tsf deploy pull exe:<name>` brings its commits home.

## Report Format

```
EFF tsf: <what changed>
Where:   <files or settings touched, the device if remote>
Ran:     <commands>
Result:  <verified state: tsf status lines, test results, a cron run and its cost>
Next:    <the one command to see it: just tsf open, tsf watch, just tsf deploy open exe:x>
```

Never include the token or an API key.
