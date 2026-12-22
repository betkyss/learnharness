# Architecture

## Layout

```
<codebase>/
├── .env                                  OPENROUTER_API_KEY (and TSF_PORT, TZ, tool secrets)
├── justfile                              optional: mod tsf '.tsf'
├── .claude/skills/tsf/                   this skill (canonical, discovered by Claude Code)
├── .agents/skills/tsf -> ../../.claude/skills/tsf   symlink for Antigravity and Codex
└── .tsf/
    ├── settings.json                     the team: name, members, the Lead, the look, communication (committed)
    ├── members/<id>/settings.json        each member's settings, the Level 2 schema (committed; init writes {})
    ├── sandbox-setup.sh                  optional: the application's setup on an agent sandbox (deploy)
    ├── justfile, just/test, just/deploy  recipes: just tsf <recipe>
    └── apps/
        ├── shared/                       @tsf/shared: api.ts, wire.ts, routes.ts, models.ts, themes.ts, compaction.ts,
        │                                 cron.ts, format.ts, transcript.ts, agent-model.ts, client.ts, node/
        ├── tsf-server/
        │   ├── src/main.ts               boot: config, the team, HTTP, shutdown
        │   ├── src/config.ts             paths, port, provider, token, warnings
        │   ├── src/durable/              the pi-durable module: harness, model catalog (OpenRouter, Codex, Antigravity), antigravity.ts,
        │   │                             provider-store.ts, credentials.ts, models-store.ts, tools, prompts, faux, lock
        │   ├── src/images/               the image client: OpenRouter's Images API, saves to .data/images/
        │   ├── src/classifier/           the classifier model client (#classifier): OpenRouter decisions, TypeSafe, mock
        │   ├── src/jobs/                 the job API job files import (#jobs): defineJob, JobContext
        │   ├── src/team/                 team.ts (openTeam: every member, cards), settings.ts (team settings), service.ts
        │   │                             (conversations, team messages, status lines, the Lead's cursor), db.ts (team.sqlite), handle.ts
        │   ├── src/factory/              factory.ts (one member's wiring), agent.ts, auth.ts, settings.ts, snippets.ts, themes.ts, cron.ts, pages.ts,
        │   │                             traces.ts, subagents.ts, jobs.ts, preferences.ts, summaries.ts, lists.ts, db.ts, bus.ts, deps.ts
        │   ├── src/http/                 app.ts, auth.ts, routes.ts, sse.ts, errors.ts
        │   ├── harness_engineering/      index.ts (catalog), section.ts, factory/, identity/, coding/, pages/, images/, preferences/,
        │   │                             subagents/ (subagents and the subagent-only base), jobs/, classifier/, tool-summary/, tsf/,
        │   │                             team/ (the team tools, prompt.md, lead.md)
        │   ├── jobs/<id>/                each member's durable jobs, one file each (lead/team-catch-up.ts, member-n/pulse.ts)
        │   ├── prompt_engineering/       members/<id>/SYSTEM_PROMPT.md (each member's mission), agents/factory/ (USER_PROMPT_cron,
        │   │                             page_action, chat_images, job, subagent_report, team_message), agents/subagent/USER_PROMPT_task.md,
        │   │                             agents/tool-summary/, team/CONVERSATION_PROMPT.md (how the team talks, in every member's prompt)
        │   ├── deploy/                   tsf.service (systemd), tsf.plist (launchd)
        │   ├── tests/                    boot.ts (a whole team on the faux model), factory, level2, team and cli tests
        │   └── .data/                    team.sqlite, members/<id>/ (agent.sqlite, tsf.sqlite, auth.json, models-cache.json, openrouter-models.json), token, logs/,
        │                                 images/ (team-wide), server.pid
        ├── tsf-client/                   Vue 3 + Vite; dist/ is served by the server; tests/ui/ checks the template's UI
        └── tsf-cli/                      the tsf command
```

## One process

`node src/main.ts` runs the whole team on one port (default 4900). `openTeam` (`src/team/team.ts`) reads the team settings, opens `team.sqlite`, then opens each member with `openFactory`, the Lead first, and closes them in reverse. Each member is its own Level 2 factory: a pi-durable harness on its own `agent.sqlite` with its root conversation (the member's agent) and one conversation per subagent, its own `tsf.sqlite`, settings and watcher, cron ticker, job runner, trace projector, tool summarizer and model catalog. The team shares the config, the HTTP server and token, `team.sqlite`, the generated images and the logger. One API, the SSE streams and the built client serve all of it. Node 24 runs the TypeScript directly; there is no build step on the server.

## Data flow

```
browser ── /m/<id>/v1 + cookie ──┐                       ┌── members/<id>/settings.json, the team's look (watched, validated)
CLI -m, curl ── /m/<id>/v1 ──────┼── routes ── services ──┼── tsf.sqlite: pages, folders, cron_runs, runs, steps
agent tools ─────────────────────┘   (one member's)       └── agent.sqlite: pi-durable (conversation, tasks, documents)
                                                          commits ──> trace projector ──> runs, steps
                                                          commits ──> watchEvents ──> /m/<id>/v1/stream ──> browsers on that member

team tools, /v1/team ──> team service ──> team.sqlite ──> tsf.team inputs in each recipient's conversation
every member's changes, conversations ──> /v1/team/stream ──> every browser (switcher cards, conversations)
```

- **Agentic access parity**: routes and agent tools call the same services. Anything the UI can do, an agent tool can do (`tsf_*`, `pages_*`, `team_*`); the table is in [../cookbooks/terminology.md](../cookbooks/terminology.md). Unprefixed `/v1` reaches the Lead.
- **Settings are the agent**: on every settings change the server reconfigures the conversation (`configure()`): model, thinking, extensions, disabled tools, cwd. Applies from the next request.
- **Inputs**: chat (`pi.user`), cron prompts (`tsf.cron` entries wrapping the prompt), page buttons (`tsf.page`), job agent steps (`tsf.job`), subagent reports (`tsf.subagent-report`), team messages (`tsf.team`); a subagent's own task is `tsf.subagent` in its conversation. All are pi-durable input submissions with request ids, so retries never double-send.
- **Team**: `TeamService` stores conversations, team messages, deliveries and status lines in `team.sqlite`, and delivers each message into each recipient's conversation (`AgentService.sendTeam`) to who it @mentions plus its `to`. The Lead is in every conversation; its catch-up job reads what it was not sent. Every member's prompt carries the team's conversation prompt (`prompt_engineering/team/CONVERSATION_PROMPT.md`). See [../cookbooks/team.md](../cookbooks/team.md).
- **Subagents**: ownerless conversations on the same harness, each with its own model, extensions (`subagent` first), tools and instructions. `SubagentService` watches spend (from traces) and time and stops one at its limit.
- **Jobs**: each member's `JobService` loads its `jobs/<id>/*.ts`, runs each run as code, and saves every step's result in `job_steps`. Cron jobs start runs; `tsf.job` entries hand steps to the agent.
- **Preferences**: one list in `tsf.sqlite`; a snapshot loads into the agent's prompt at boot, a new context, a compaction, or on request.
- **Streams**: a member's `/m/<id>/v1/stream`: `hello`, `agent.snapshot` then `agent.batch` (pi-durable agent events), `state` (that member's whole state, coalesced), `page`, `page.deleted`, `ui` (focus, layout, toast, settings). The team's `/v1/team/stream`: `hello`, `team` (every member's card, coalesced), `conversation` (a conversation and its newest message), `ui` (bring a member to the front).

## Durability

- Every model turn, tool call, queued input and compaction is committed to `agent.sqlite` before it shows. A restart resumes an interrupted run from its checkpoint; a tool cut off mid-call returns "interrupted" unless it is replay safe.
- Cron runs are unique per entry and scheduled minute; the send (or the job run) carries the same pair as its request id.
- A job run the server was in the middle of continues after a restart: finished steps return their saved values, a subagent step reattaches, an agent step finds its submission.
- A running subagent picks up after a restart; its time limit counts from when it started.
- A team message and its deliveries commit together before any is sent. Each message carries a request id (a retry returns it), and each delivery its own (`team:<M-n>:<recipient>`); deliveries still pending at a restart, and ones that failed, are sent on boot, never twice. A failed one shows on its message until then.
- The Lead's catch-up cursor moves only after its agent step finishes, so a restart never skips or reads twice.
- One process owns the databases (PID lock files beside each member's `agent.sqlite`).

## Where it stops scaling

These are deliberate TSF shortcuts. Each has a better design at scale (Infinite Agentic Engineering):

| Shortcut | Breaks when |
|---|---|
| One process holds every member, and a member's failure can take the team down | A member crashes the process, a member's load starves the others, or the team outgrows one machine: members need their own processes, supervision and a message bus between them |
| A fixed roster in a settings file, changed with a restart | Members come and go at runtime, or factories build factories (lesson 4) |
| Cron and jobs inside the server | You need retries with backoff, approvals inside a workflow, exactly-once external side effects, or runs across machines |
| Job steps memoized by key in SQLite | A job's code changes between a crash and its rerun, or a step's side effect is not idempotent |
| Preferences as weighted text, loaded per context | Preferences pile up past what fits in a prompt, or need retrieval, decay and conflict resolution (real memory) |
| JSON settings files as the config store | Several people or devices change config at once |
| Pages are agent-written HTML with baked data | Pages need live data, permissions or many users |
| SQLite on one box, one bearer token | You need multiple users, roles, audit, or high availability |
| The agent has `bash` in the codebase | The factory touches production or untrusted input |
