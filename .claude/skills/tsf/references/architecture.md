# Architecture

## Layout

```
<codebase>/
├── .env                                  OPENROUTER_API_KEY (and TSF_PORT, TZ, tool secrets)
├── justfile                              optional: mod tsf '.tsf'
├── .claude/skills/tsf/                   this skill (canonical, discovered by Claude Code)
├── .agents/skills/tsf -> ../../.claude/skills/tsf   symlink for Antigravity and Codex
└── .tsf/
    ├── settings.json                     the factory's configuration (committed)
    ├── sandbox-setup.sh                  optional: the application's setup on an agent sandbox (deploy)
    ├── justfile, just/test, just/deploy  recipes: just tsf <recipe>
    └── apps/
        ├── shared/                       @tsf/shared: api.ts, wire.ts, routes.ts, models.ts, themes.ts, compaction.ts,
        │                                 cron.ts, format.ts, transcript.ts, agent-model.ts, client.ts, node/
        ├── tsf-server/
        │   ├── src/main.ts               boot: config, factory, HTTP, shutdown
        │   ├── src/config.ts             paths, port, provider, token, warnings
        │   ├── src/durable/              the pi-durable module: harness, model catalog (OpenRouter, Codex, Antigravity), antigravity.ts,
        │   │                             provider-store.ts, credentials.ts, models-store.ts, tools, prompts, faux, lock
        │   ├── src/images/               the image client: OpenRouter's Images API, saves to .data/images/
        │   ├── src/classifier/           the classifier model client (#classifier): OpenRouter decisions, TypeSafe, mock
        │   ├── src/jobs/                 the job API job files import (#jobs): defineJob, JobContext
        │   ├── src/factory/              factory.ts (wiring), agent.ts, auth.ts, settings.ts, snippets.ts, themes.ts, cron.ts, pages.ts, traces.ts,
        │   │                             subagents.ts, jobs.ts, preferences.ts, summaries.ts, db.ts, bus.ts, deps.ts
        │   ├── src/http/                 app.ts, auth.ts, routes.ts, sse.ts, errors.ts
        │   ├── harness_engineering/      index.ts (catalog), section.ts, factory/, identity/, coding/, pages/, images/, preferences/,
        │   │                             subagents/ (subagents and the subagent-only base), jobs/, classifier/, tool-summary/, tsf/
        │   ├── jobs/                     durable jobs, one file each (pulse.ts ships with the template)
        │   ├── prompt_engineering/       agents/factory/ (SYSTEM_PROMPT.md, USER_PROMPT_cron, page_action, chat_images, job,
        │   │                             subagent_report), agents/subagent/USER_PROMPT_task.md, agents/tool-summary/
        │   ├── deploy/                   tsf.service (systemd), tsf.plist (launchd)
        │   ├── tests/                    factory.test.ts (faux, end to end)
        │   └── .data/                    agent.sqlite, tsf.sqlite, auth.json, models-cache.json, token, logs/, images/, server.pid, openrouter-models.json
        ├── tsf-client/                   Vue 3 + Vite; dist/ is served by the server; tests/ui/ checks the template's UI
        └── tsf-cli/                      the tsf command
```

## One process

`node src/main.ts` runs everything on one port (default 4900): the pi-durable harness with its root conversation (the factory agent) and one conversation per subagent, the cron ticker, the job runner, the trace projector, the tool summarizer, the settings and jobs watchers, the API, the SSE stream and the built client. Node 24 runs the TypeScript directly; there is no build step on the server.

## Data flow

```
browser ── /v1 + cookie ──┐                       ┌── settings.json (watched, validated)
CLI, curl ── /v1 + bearer ┼── routes ── services ──┼── tsf.sqlite: pages, folders, cron_runs, runs, steps
agent tools ──────────────┘   (agent, cron,        └── agent.sqlite: pi-durable (conversation, tasks, documents)
                               pages, settings,
                               traces)            commits ──> trace projector ──> runs, steps
                                                  commits ──> watchEvents ──> /v1/stream ──> every browser
```

- **Agentic access parity**: routes and agent tools call the same services. Anything the UI can do, an agent tool can do (`tsf_*` and `pages_*`); the table is in [../cookbooks/terminology.md](../cookbooks/terminology.md).
- **Settings are the agent**: on every settings change the server reconfigures the conversation (`configure()`): model, thinking, extensions, disabled tools, cwd. Applies from the next request.
- **Inputs**: chat (`pi.user`), cron prompts (`tsf.cron` entries wrapping the prompt), page buttons (`tsf.page`), job agent steps (`tsf.job`), subagent reports (`tsf.subagent-report`); a subagent's own task is `tsf.subagent` in its conversation. All are pi-durable input submissions with request ids, so retries never double-send.
- **Subagents**: ownerless conversations on the same harness, each with its own model, extensions (`subagent` first), tools and instructions. `SubagentService` watches spend (from traces) and time and stops one at its limit.
- **Jobs**: `JobService` loads `jobs/*.ts`, runs each run as code, and saves every step's result in `job_steps`. Cron jobs start runs; `tsf.job` entries hand steps to the agent.
- **Preferences**: one list in `tsf.sqlite`; a snapshot loads into the agent's prompt at boot, a new context, a compaction, or on request.
- **Stream**: `hello`, `agent.snapshot` then `agent.batch` (pi-durable agent events), `state` (whole factory state, coalesced), `page`, `page.deleted`, `ui` (focus, layout, toast, settings).

## Durability

- Every model turn, tool call, queued input and compaction is committed to `agent.sqlite` before it shows. A restart resumes an interrupted run from its checkpoint; a tool cut off mid-call returns "interrupted" unless it is replay safe.
- Cron runs are unique per entry and scheduled minute; the send (or the job run) carries the same pair as its request id.
- A job run the server was in the middle of continues after a restart: finished steps return their saved values, a subagent step reattaches, an agent step finds its submission.
- A running subagent picks up after a restart; its time limit counts from when it started.
- One process owns the databases (PID lock files beside them).

## Where it stops scaling

These are deliberate TSF shortcuts. Each has a better design at scale (Infinite Agentic Engineering):

| Shortcut | Breaks when |
|---|---|
| One factory agent, with one-off subagents | Work needs persistent specialists that keep their own context and talk to each other (agent teams) |
| Cron and jobs inside the server | You need retries with backoff, approvals inside a workflow, exactly-once external side effects, or runs across machines |
| Job steps memoized by key in SQLite | A job's code changes between a crash and its rerun, or a step's side effect is not idempotent |
| Preferences as weighted text, loaded per context | Preferences pile up past what fits in a prompt, or need retrieval, decay and conflict resolution (real memory) |
| `settings.json` as the config store | Several people or devices change config at once |
| Pages are agent-written HTML with baked data | Pages need live data, permissions or many users |
| SQLite on one box, one bearer token | You need multiple users, roles, audit, or high availability |
| The agent has `bash` in the codebase | The factory touches production or untrusted input |
