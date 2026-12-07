---
name: tsf
description: "Install, operate, customize and deploy this codebase's Tiny Software Factory (.tsf/), a durable always-on pi-durable agent with generative UI pages, cron prompts, model tiers, traces and a bearer-token API, living next to the code it works on. Use when the user invokes /tsf or $tsf, mentions the tiny software factory, tsf or .tsf/, or wants to install, prime (learn the whole system), start, stop, open, message, schedule, point at a problem, add tools or extensions, change prompts, models, themes or the UI, read costs, or run the factory on an agent sandbox: exe.dev by default, a Mac mini or a Linux box."
---

# tsf

## Purpose

A Tiny Software Factory (TSF) is one durable, proactive agent that solves a specific problem for you around the clock, in a dedicated workflow you can optionally step into. It lives in `.tsf/` at the root of a codebase so it can see into that codebase. A list of pages on the left, the open page in the center, the agent on the right, cron prompts that run while you are away. This skill installs it, runs it, points it at a problem, and grows it.

TSF teaches fast, lossy patterns on purpose: one agent, one JSON config file, HTML pages written by the agent, cron inside the server, SQLite on one box, one token. They get you to a useful result today. Say so when a request outgrows them.

## The factory

| Piece | Where | What it does |
|---|---|---|
| Server | `.tsf/apps/tsf-server/` | pi-durable harness and the factory agent, cron, pages, traces, the HTTP and SSE API; serves the client on port 4900 |
| Harness | `.tsf/apps/tsf-server/harness_engineering/<extension>/` | One folder per extension: its tools and its `prompt.md` section |
| Prompts | `.tsf/apps/tsf-server/prompt_engineering/agents/factory/` | `SYSTEM_PROMPT.md` (mission) and `USER_PROMPT_*.md` (cron and page wrappers) |
| Client | `.tsf/apps/tsf-client/` | Vue 3: the list left, the page center, the agent right, settings, hotkeys |
| CLI | `.tsf/apps/tsf-cli/` | `tsf`: every operation over the same API |
| Shared | `.tsf/apps/shared/` | Wire types, routes, model tiers, themes, transcript reducer |
| Config | `.tsf/settings.json` | Name, workspace, theme, per-grade provider and model stack, agent core four, cron. Validated and hot reloaded |
| Data | `.tsf/apps/tsf-server/.data/` | `agent.sqlite`, `tsf.sqlite`, `token`, `auth.json`, `models-cache.json`, `logs/`, `images/` (git ignored) |
| Recipes | `.tsf/justfile`, `.tsf/just/` | `just tsf <recipe>` from the root once mounted, or `just <recipe>` inside `.tsf/` |

`tsf <command>` below means `just tsf cli <command>`. Without the root justfile mount, run `node .tsf/apps/tsf-cli/src/main.ts <command>` from anywhere in the codebase.

## Rules

1. **Operate through the CLI or the API.** It is the surface the UI and the agent's own tools use, so every change shows up live in the UI.
2. **Never print, paste or log the token.** `tsf open` signs a browser in. Scripts and the CLI read `.data/token` themselves. Do not run `tsf token` for the user.
3. **Never ask the user to paste an API key into the chat.** Keys live in the codebase root `.env`; check presence with `grep -q`, never `cat`.
4. **Models are tiers and grades** (SOTA S+, S and S-, Workhorse A+ to B-, Lightweight C+ and C). Do not surface real model names in the UI, in pages or to the user unless they ask; the stack in `settings.json` maps each grade to an Antigravity or OpenAI Codex subscription, or to an OpenRouter model.
5. **Test wiring for free first.** Server code changes: `just tsf test all`, then `just tsf restart`. Use `just tsf faux` (scripted model, no spend) to try tools and pages.
6. **UI text never uses `|` or `·` as separators**, in the client and in pages. Spacious, low text, theme variables only (the core four mark's four colors are the one exception).
7. **v1 is one agent.** No subagents and no jobs yet: recurring work is a cron prompt, extra capability is a tool.
8. **Real sends cost money.** Say what a cron schedule will cost per day when it runs often.
9. **Agentic access parity.** Everything the UI can do, the agent can do with a tool. A new UI control ships with its tool in the same change. Only the engineer answers a human gate (Approve) and signs a subscription account in or out, including submitting or cancelling its OAuth callback ([init.md](cookbooks/init.md#patterns-worth-reusing)). Use the words in [cookbooks/terminology.md](cookbooks/terminology.md).

## Routing

| The user wants to | Read |
|---|---|
| Learn the whole system before working on it: what it is for, how it is built and configured, what it is doing now | [cookbooks/prime.md](cookbooks/prime.md) |
| Know what a term means, or check that the agent can do everything the UI can | [cookbooks/terminology.md](cookbooks/terminology.md) |
| Turn this template (the Empty Factory) into a Running Factory for one use case in another directory: copy, boot, specialize, hand it work | [cookbooks/init.md](cookbooks/init.md) |
| Install the factory in this codebase, first boot ("BAM") | [cookbooks/install.md](cookbooks/install.md) |
| Start, stop, open, check, message or watch the agent | [cookbooks/operate.md](cookbooks/operate.md) |
| Point the factory at a problem: mission, cron, first pages | [cookbooks/mission.md](cookbooks/mission.md) |
| Schedule, change, run or remove recurring prompts | [cookbooks/cron.md](cookbooks/cron.md) |
| Build or change pages and folders (generative UI) | [cookbooks/pages.md](cookbooks/pages.md) |
| Generate or edit images, change the image model | [cookbooks/images.md](cookbooks/images.md) |
| Give the agent a new tool (an API, a script, a query) | [cookbooks/add-tool.md](cookbooks/add-tool.md) |
| Add an extension: a bundle of tools, a prompt section, hooks | [cookbooks/add-extension.md](cookbooks/add-extension.md) |
| Change the system prompt, the cron or page wrappers, a section | [cookbooks/prompts.md](cookbooks/prompts.md) |
| Change models, tiers, thinking, context or compaction | [cookbooks/models.md](cookbooks/models.md) |
| Add or change a theme | [cookbooks/themes.md](cookbooks/themes.md) |
| Change the web client: a panel, a settings tab, a hotkey | [cookbooks/client-ui.md](cookbooks/client-ui.md) |
| Run it on exe.dev, a Mac mini or a Linux box | [cookbooks/deploy.md](cookbooks/deploy.md) |
| Pick or set up the sandbox it runs on: the provider (exe.dev by default), size, URLs, sharing | [agent-sandboxes/README.md](agent-sandboxes/README.md) |
| Read spend, tokens and traces | [cookbooks/observability.md](cookbooks/observability.md) |
| Fix something that is broken | [cookbooks/troubleshoot.md](cookbooks/troubleshoot.md) |

References: [architecture](references/architecture.md) (file map, data flow, durability), [settings](references/settings.md) (`settings.json` schema), [api](references/api.md) (routes, stream frames, curl), [cli](references/cli.md) (every `tsf` command). Templates: [tool](templates/tool.ts), [extension](templates/extension.ts), [section](templates/prompt.md), [page](templates/page.html), [cron prompt](templates/cron-prompt.md), [specialize](templates/specialize/README.md) (a Running Factory's own list, end to end).

## Workflow

1. **Check the ground.** Does `.tsf/settings.json` exist at the codebase root? Is the factory running (`tsf health`)? Read `.tsf/settings.json` before changing configuration.
2. **Route** with the table and read only the cookbooks it names. A request like "make this factory watch our deploys" is a mission (mission.md) that may also need a tool (add-tool.md).
3. **Act.** Operations through `tsf`; code through files, following the templates.
4. **Verify** with the cookbook's checks: `tsf status`, `tsf tools`, `tsf cron list`, `tsf pages`, `tsf traces`, `just tsf test all`.
5. **Report** in the format below.

## Examples

Invoke as `/tsf <request>` (Claude Code, Antigravity) or `$tsf <request>` (Codex):

**`prime`**: a read-only tour of the files, architecture, settings, prompts, tools and live state, ending in a summary of how the factory works and where each kind of change goes.

**`init ~/code/acme-api`**: the template copied into the target with a fresh `settings.json`, its own port and provider connection, booted and committed (`tsf init`); then specialized for its one use case: the list and the page replaced by the real thing, an extension with a tool per operation, the mission, a gated work job, tests, and a second commit (`tsf specialize`); then the first items handed to the agent.

**`install`**: Node 24 and provider connections checked, apps installed, `mod tsf '.tsf'` added to the root justfile when the user agrees, free tests pass, `just tsf up` opens the factory.

**`watch our CI and tell me when main breaks`**: mission rewritten in `SYSTEM_PROMPT.md`, a `ci-status` tool that calls the CI API, a cron job every 10 minutes, a CI page built by the agent, one cron run verified with its cost.

**`schedule a weekday 9am summary of yesterday's commits`**: `tsf cron add --name "Morning commits" --schedule "0 9 * * 1-5" --prompt "..."`, then `tsf cron run morning-commits --wait 300` once to prove it.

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
