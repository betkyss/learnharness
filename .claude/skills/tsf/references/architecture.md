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
        │   ├── src/durable/              the pi-durable module: harness, models.ts, antigravity.ts (isolated adapter), credentials.ts, models-store.ts, tools, prompts, faux, lock
        │   ├── src/images/               the image client: OpenRouter's Images API, saves to .data/images/
        │   ├── src/factory/              factory.ts (wiring), auth.ts (subscriptions), agent.ts, settings.ts, snippets.ts, themes.ts, cron.ts, pages.ts, traces.ts,
        │   │                             db.ts, bus.ts, deps.ts
        │   ├── src/http/                 app.ts, auth.ts, routes.ts, sse.ts, errors.ts
        │   ├── harness_engineering/      index.ts (catalog), section.ts, factory/, coding/, pages/, images/, tsf/
        │   ├── prompt_engineering/       agents/factory/SYSTEM_PROMPT.md, USER_PROMPT_cron.md, USER_PROMPT_page_action.md
        │   ├── deploy/                   tsf.service (systemd), tsf.plist (launchd)
        │   ├── tests/                    factory.test.ts (faux, end to end)
        │   └── .data/                    agent.sqlite, tsf.sqlite, token, auth.json, models-cache.json, logs/, images/, server.pid, openrouter-models.json
        ├── tsf-client/                   Vue 3 + Vite; dist/ is served by the server; tests/ui/ checks the template's UI
        └── tsf-cli/                      the tsf command
```

## One process

`node src/main.ts` runs everything on one port (default 4900): the pi-durable harness and its root conversation (the factory agent), the cron ticker, the trace projector, the settings watcher, the API, the SSE stream and the built client. Node 24 runs the TypeScript directly; there is no build step on the server.

## Data flow

```
browser ── /v1 + cookie ──┐                       ┌── settings.json (watched, validated)
CLI, curl ── /v1 + bearer ┼── routes ── services ──┼── tsf.sqlite: pages, folders, cron_runs, runs, steps
agent tools ──────────────┘   (agent, cron,        └── agent.sqlite: pi-durable (conversation, tasks, documents)
                               pages, settings,
                               traces)            commits ──> trace projector ──> runs, steps
                                                  commits ──> watchEvents ──> /v1/stream ──> every browser
```

- **Agentic access parity**: routes and agent tools call the same services. The agent reads provider status, edits grade mappings and refreshes the Antigravity catalog. People handle OAuth sign-in, callbacks and logout. Other UI actions have matching tools (`tsf_*` and `pages_*`); the table is in [../cookbooks/terminology.md](../cookbooks/terminology.md).
- **Settings are the agent**: on every settings change the server reconfigures the conversation (`configure()`): model, thinking, extensions, disabled tools, cwd. Settings writes and catalog refreshes apply in order. PATCH /v1/settings and tsf_settings wait for configuration of the durable conversation.
- **Inputs**: chat (`pi.user`), cron (`tsf.cron` entries wrapping the job's prompt), page buttons (`tsf.page`). All are pi-durable input submissions with request ids, so retries never double-send.
- **Stream**: `hello`, `agent.snapshot` then `agent.batch` (pi-durable agent events), `state` (whole factory state, coalesced), `page`, `page.deleted`, `ui` (focus, layout, toast, settings).

## Durability

- Every model turn, tool call, queued input and compaction is committed to `agent.sqlite` before it shows. A restart resumes an interrupted run from its checkpoint; a tool cut off mid-call returns "interrupted" unless it is replay safe.
- Cron runs are unique per job and scheduled minute; the send carries the same pair as its request id.
- One process owns the databases (PID lock files beside them).

## Where it stops scaling

These are deliberate TSF shortcuts. Each has a better design at scale (Infinite Agentic Engineering):

| Shortcut | Breaks when |
|---|---|
| One agent, one conversation | Work needs parallel specialists, or one long run blocks everything behind it |
| Cron inside the server, prompts only | You need retries, approvals, multi-step workflows or exactly-once side effects |
| `settings.json` as the config store | Several people or devices change config at once |
| Pages are agent-written HTML with baked data | Pages need live data, permissions or many users |
| SQLite on one box, one bearer token | You need multiple users, roles, audit, or high availability |
| The agent has `bash` in the codebase | The factory touches production or untrusted input |
