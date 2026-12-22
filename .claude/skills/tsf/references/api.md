# API

Base `http://127.0.0.1:4900`. One server, one token, for the whole team.

**Members.** Every route in the first table is a member's and mounts once per member under `/m/<id>`: `/m/member-1/v1/state`, `/m/lead/v1/stream`, and so on. Unprefixed `/v1/...` reaches the Lead, so Level 2 scripts keep working. An unknown member is a 404 that lists the members. The team's own routes (second table) never take a prefix. A client for one member is `new TsfClient(base + "/m/<id>", token)` from `@tsf/shared`; `memberBase(id)` builds the prefix.

Every route except `/v1/health` (and `/m/<id>/v1/health`) needs `Authorization: Bearer <token>` (the token is `.tsf/apps/tsf-server/.data/token`, or `TSF_TOKEN`). Browsers use the session cookie from `GET /auth?token=...`. Errors are `{ "error": { "code", "message" } }`: 400 invalid, 401 unauthorized, 404 not found, 500 internal. The route table is `apps/shared/src/routes.ts` and the types are `apps/shared/src/api.ts`.

| Route | Does |
|---|---|
| `GET /v1/health` | `{ ok, name, member, version }`, open. Unprefixed it is the team's: `{ ok, name (the team's), members, version }` |
| `GET /images/<file>` | A generated image, open (pages load it from a sandboxed frame); file names hold 64 random bits |
| `GET /v1/state` | The whole factory state: settings, agent, active provider, provider statuses, optional `authLogin`, models, tools, extensions, folders, pages, cron (prompts and jobs, with `kind`), subagents, jobs, job runs, preferences and which are loaded, the classifier's backend, spend, today's usage (runs, tool calls, tokens, average run), warnings |
| `GET /v1/auth` | Provider status, auth source, subscription model lists and current login |
| `POST /v1/auth/:provider/login` | Start OAuth with `{ method: "browser" }` or `"device_code"` (Codex only) |
| `POST /v1/auth/:provider/code` | Submit `{ code }` with the callback URL or provider authorization code |
| `POST /v1/auth/:provider/cancel` | Cancel or dismiss the active login |
| `POST /v1/auth/:provider/refresh` | Refresh Antigravity or relay models |
| `POST /v1/auth/:provider/test` | Send a small test using the configured API key |
| `PUT /v1/auth/:provider/key`, `DELETE /v1/auth/:provider/key` | Save `{ key }` or remove the member's saved key. The response omits the key |
| `DELETE /v1/auth/:provider` | Sign out and clear that provider's cached catalog |
| `GET /v1/stream` | Server-Sent Events, see below |
| `POST /v1/agent/messages` | `{ content, mode?: "followUp" or "steer", requestId?, waitMs?, pageId?, images? }` to `{ submissionId, status, answer? }`. `images` lists file names from `POST /v1/uploads` (up to 10); with images, `content` may be empty |
| `POST /v1/uploads` | `{ data }` (a png, jpg, webp or gif as a data URL, up to 8 MB) to `{ file, url, path }`: saved in `.data/images`, served at `url` |
| `POST /v1/agent/abort` | Stop the current run |
| `POST /v1/agent/compact` | `{ instructions? }` to `{ taskId }` |
| `POST /v1/agent/reset` | New context |
| `GET /v1/agent/transcript` | `{ items }`, or markdown with `?format=markdown` |
| `GET /v1/agent/prompt` | `{ path, template, rendered, sections, tokens }`; each section is `{ key, kind (custom or extension), source, origin, text }` |
| `PUT /v1/agent/prompt` | `{ template }`: replace the member's `prompt_engineering/members/<id>/SYSTEM_PROMPT.md` (validated). The `conversation` section in `GET` is the team's conversation prompt (`PUT /v1/team/conversation-prompt` changes it) |
| `GET /v1/themes` | `{ current, builtIn, custom }` |
| `POST /v1/themes` | `{ name, base?, mode?, colors?, radius?, font?, apply? }`: a custom theme from `base` (default: the current theme) |
| `PATCH /v1/themes/:id` | Any of `name`, `mode`, `colors`, `radius`, `font` |
| `DELETE /v1/themes/:id` | Remove it; the default theme takes over if it was in use |
| `GET /v1/snippets` | The snippets, in prompt order |
| `POST /v1/snippets` | `{ title, text, enabled?, id? }`: append a snippet (variables validated) |
| `PATCH /v1/snippets/:id` | `{ title?, text?, enabled? }` |
| `DELETE /v1/snippets/:id` | Remove it |
| `GET /v1/settings`, `PATCH /v1/settings` | Read the member's settings with the team's look merged in, or deep-merge a patch (arrays replace). `theme`, `hotkeys`, `animations`, `brand` and custom themes write the team's `look`; `memberTheme: { accent?, tint? }` writes the member's entry in the team settings |
| `PATCH /v1/tools/:name`, `PATCH /v1/extensions/:name` | `{ enabled }` |
| `GET /v1/cron`, `POST /v1/cron` | List with next and last run, cron prompts and cron jobs (`kind`, `suggested`); create a cron prompt `{ name, schedule, prompt, enabled?, id? }` or a cron job `{ name, schedule, job, enabled?, id? }` |
| `PATCH /v1/cron/:id`, `DELETE /v1/cron/:id`, `POST /v1/cron/:id/run` | Change (a suggested entry is saved on its first change), delete, run now (`{ waitMs? }` returns the answer, or the job run) |
| `GET /v1/jobs` | Every job file: `{ id, name, description, schedule?, file, error? }` |
| `POST /v1/jobs/:id/run` | `{ input?, waitMs?, requestId? }` to the run, at once (202) or finished |
| `GET /v1/job-runs`, `GET /v1/job-runs/:id`, `POST /v1/job-runs/:id/stop` | `?job&limit`; one run with its steps; stop it |
| `GET /v1/subagents`, `GET /v1/subagents/:id` | The newest; one with its budget line and transcript `items` |
| `POST /v1/subagents` | `{ name, prompt, systemPrompt?, model?, thinking?, extensions?, tools?, maxSpend?, maxMinutes?, notify?, waitMs?, requestId? }` |
| `POST /v1/subagents/:id/stop` | Stop it; what it said so far is kept |
| `GET /v1/preferences`, `POST /v1/preferences` | List; create `{ text, weight, load?, condition? }` |
| `PATCH /v1/preferences/:id`, `DELETE /v1/preferences/:id` | Change `{ text?, weight?, load?, condition? }`; delete |
| `POST /v1/preferences/rate` | `{ pageId, text, weight }`: a page's thumb; weight 0 clears it |
| `POST /v1/preferences/load` | Load eager preferences into the agent's context now |
| `POST /v1/classify` | `{ state, questions: [{ id, type, instructions, options?, levels? }], caller? }` to `{ answers, cost, model, ms }` |
| `GET /v1/agent/tool-summaries` | The agent's tool summaries: `{ callIds, text, model, cost, at }` |
| `GET /v1/agent/tool-summaries/prompt` | `{ shipped }`: the summarizer's default system prompt (settings `toolSummary.prompt` with `custom` on replaces it) |
| `GET /v1/agent/tool-summaries/total` | `{ cost, count }`: what every tool summary so far has cost |
| `GET /v1/components`, `PUT /v1/components/:name`, `DELETE /v1/components/:name` | The component stash: every part `{ name, description, html, builtIn }`; save one `{ description, html }` (slots as `[[name]]`); delete a saved one |
| `GET /v1/pages`, `POST /v1/pages` | The list as `{ folders, pages }`; create `{ title, html, folder?, id? }` |
| `GET /v1/pages/:id`, `PATCH /v1/pages/:id`, `DELETE /v1/pages/:id` | Read with html; change `{ title?, html?, folder?, position? }` (`folder: null` is the top of the list); delete |
| `POST /v1/folders`, `PATCH /v1/folders/:id`, `DELETE /v1/folders/:id` | Create `{ title, parent?, id? }`; change `{ title?, parent?, position? }` (`parent: null` is the top); delete it and everything inside, to `{ folders, pages }` removed |
| `GET /v1/traces` | `?hours&source&status&q&limit&offset` to `{ stats, runs, total }` |
| `GET /v1/traces/:id` | `{ run, steps }` |
| `POST /v1/ui` | `{ action: "focus", id }` (a page, a folder to open in the list, or an item of the member's list such as a conversation `C-n`), `{ action: "unfocus" }` (close the open item), `{ action: "layout", panels }` (`list`, `page`, `agent`), `{ action: "toast", text, tone? }`, `{ action: "settings", tab? }`, `{ action: "member", id }` (bring a member to the front on every open screen, through the team stream) |

## The team's routes

| Route | Does |
|---|---|
| `GET /v1/team` | `{ name, lead, settings, members, openConversations, archivedConversations, warnings }`: the team settings and every member's card, in switcher order. A card is `{ id, role, lead, name, agentName, description, list, agent: { status, activity?, queued }, line?, view: { label, total, counts, preview }, spendToday, tier, cronOn, theme: { accent, tint, vars, mode }, activityAt }` |
| `PATCH /v1/team` | `{ name?, members?: [{ id, role?, description?, theme? }], communication?, switcher? }` to the new `GET /v1/team`. The roster, `list`, `extensions` and `lead` are file edits and a restart |
| `GET /v1/team/stream` | Server-Sent Events for the whole team, see below |
| `GET /v1/team/conversations` | `?status&q&limit&offset&archived`: the conversations, newest activity first, without the archived ones (`archived=include` adds them, `only` lists just them): `{ id, title, kind, participants, status, createdBy, createdAt, updatedAt, summary?, archivedAt?, messageCount, last? }` |
| `POST /v1/team/conversations` | `{ to?, title, text, refs?, requestId? }`: the engineer starts a conversation (to who the text @mentions, else the Lead) to `{ conversation, message, delivered, duplicate }` |
| `GET /v1/team/conversations/:id` | `?after&limit&offset`: the conversation with its `messages` (oldest first, the newest page by default) and `earlier`, how many come before the page |
| `POST /v1/team/conversations/:id/messages` | `{ text, to?, refs?, requestId? }`: the engineer posts, to who the text @mentions plus `to`, or with neither to everyone in it. The engineer can always post, past the message cap too |
| `PATCH /v1/team/conversations/:id` | `{ title?, status?, summary?, archived? }`: rename, mark `waiting` or `open`, close (`done` needs a one-line `summary`), or archive and unarchive (out of the Lead's list, and back) |
| `GET /v1/team/conversation-prompt`, `PUT /v1/team/conversation-prompt` | `{ path, template }`: the team's conversation prompt (`prompt_engineering/team/CONVERSATION_PROMPT.md`); `PUT` takes `{ template }`, rendered with a member's variables to check it |

A message is `{ id: "M-n", conversationId, from, to, text, refs: [{ member, item, title? }], at, undelivered? }`; `from` is a member id or `engineer`; `undelivered` lists `{ member, error }` for recipients it failed to reach (a restart retries them). Mentions in `text` (`@Member-1`, an id, an agent's name, `@all`) add their members to `to`. Each recipient gets it as a `tsf.team` entry in its conversation (data `{ conversationId, messageId, from, role, title, text }`); transcripts and traces show it with source `team` and the label "<role> in C-n".

## Stream frames

A member's stream, `GET /m/<id>/v1/stream` (unprefixed: the Lead's). `event: <type>` with JSON `data`, a `: ping` comment every 15 s:

| Frame | When |
|---|---|
| `hello` | First: `{ apiVersion, serverTime, conversationId }` |
| `agent.snapshot` | The agent's view at attach: entries, live generation and tools, inbox, usage |
| `agent.batch` | pi-durable agent events per commit (`message_update`, `tool_execution_start`, `run_end`, ...) |
| `state` | The whole factory state when it changes (coalesced, at least once a minute) |
| `page`, `page.deleted` | A page's content changed, or it was removed (folders arrive in `state`) |
| `toolSummary` | A new tool summary for the agent panel |
| `ui` | A command for the interface from the agent or `POST /v1/ui` |

Feed `agent.*` frames to `AgentModel` from `@tsf/shared` to get a rendered transcript.

The team's stream, `GET /v1/team/stream` (`teamStream()` on `TsfClient`), also pings every 15 s:

| Frame | When |
|---|---|
| `hello` | First: `{ serverTime }` |
| `team` | Every member's card and the team settings, as `GET /v1/team` returns them, when anything on them changes (coalesced, at least once a minute) |
| `conversation` | A conversation changed: `{ conversation, message? }` with the new message when one was posted, or the message again when a delivery of it failed. An archived conversation arrives with `archivedAt` |
| `ui` | `{ command: { action: "member", id } }`: bring a member to the front |

## curl

```bash
TOKEN=$(cat .tsf/apps/tsf-server/.data/token)    # into a variable, never echoed
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"content":"What changed today?","waitMs":120000}' http://127.0.0.1:4900/v1/agent/messages
curl -N -H "authorization: Bearer $TOKEN" http://127.0.0.1:4900/m/member-1/v1/stream
curl -s -H "authorization: Bearer $TOKEN" http://127.0.0.1:4900/v1/team
```
