# API

Base `http://127.0.0.1:4900`. Every `/v1` route except `/v1/health` needs `Authorization: Bearer <token>` (the token is `.tsf/apps/tsf-server/.data/token`, or `TSF_TOKEN`). Browsers use the session cookie from `GET /auth?token=...`. Errors are `{ "error": { "code", "message" } }`: 400 invalid, 401 unauthorized, 404 not found, 500 internal. The route table is `apps/shared/src/routes.ts` and the types are `apps/shared/src/api.ts`.

| Route | Does |
|---|---|
| `GET /v1/health` | `{ ok, name, version }`, open |
| `GET /images/<file>` | A generated image, open (pages load it from a sandboxed frame); file names hold 64 random bits |
| `GET /v1/state` | The whole factory state: settings, agent, active provider, provider statuses, optional `authLogin`, models, tools, extensions, folders, pages, cron (prompts and jobs, with `kind`), subagents, jobs, job runs, preferences and which are loaded, the classifier's backend, spend, today's usage (runs, tool calls, tokens, average run), warnings |
| `GET /v1/auth` | Provider status, auth source, subscription model lists and current login |
| `POST /v1/auth/:provider/login` | Start OAuth with `{ method: "browser" }` or `"device_code"` (Codex only) |
| `POST /v1/auth/:provider/code` | Submit `{ code }` with the callback URL or provider authorization code |
| `POST /v1/auth/:provider/cancel` | Cancel or dismiss the active login |
| `POST /v1/auth/antigravity/refresh` | Discover the signed-in account's models |
| `DELETE /v1/auth/:provider` | Sign out and clear that provider's cached catalog |
| `GET /v1/stream` | Server-Sent Events, see below |
| `POST /v1/agent/messages` | `{ content, mode?: "followUp" or "steer", requestId?, waitMs?, pageId?, images? }` to `{ submissionId, status, answer? }`. `images` lists file names from `POST /v1/uploads` (up to 10); with images, `content` may be empty |
| `POST /v1/uploads` | `{ data }` (a png, jpg, webp or gif as a data URL, up to 8 MB) to `{ file, url, path }`: saved in `.data/images`, served at `url` |
| `POST /v1/agent/abort` | Stop the current run |
| `POST /v1/agent/compact` | `{ instructions? }` to `{ taskId }` |
| `POST /v1/agent/reset` | New context |
| `GET /v1/agent/transcript` | `{ items }`, or markdown with `?format=markdown` |
| `GET /v1/agent/prompt` | `{ path, template, rendered, sections, tokens }`; each section is `{ key, kind (custom or extension), source, origin, text }` |
| `PUT /v1/agent/prompt` | `{ template }`: replace `SYSTEM_PROMPT.md` (validated) |
| `GET /v1/themes` | `{ current, builtIn, custom }` |
| `POST /v1/themes` | `{ name, base?, mode?, colors?, radius?, font?, apply? }`: a custom theme from `base` (default: the current theme) |
| `PATCH /v1/themes/:id` | Any of `name`, `mode`, `colors`, `radius`, `font` |
| `DELETE /v1/themes/:id` | Remove it; the default theme takes over if it was in use |
| `GET /v1/snippets` | The snippets, in prompt order |
| `POST /v1/snippets` | `{ title, text, enabled?, id? }`: append a snippet (variables validated) |
| `PATCH /v1/snippets/:id` | `{ title?, text?, enabled? }` |
| `DELETE /v1/snippets/:id` | Remove it |
| `GET /v1/settings`, `PATCH /v1/settings` | Read, or deep-merge a patch (arrays replace). PATCH waits for durable agent reconfiguration |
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
| `POST /v1/ui` | `{ action: "focus", id }` (a page, or a folder to open in the list), `{ action: "unfocus" }` (close the open page), `{ action: "layout", panels }` (`list`, `page`, `agent`), `{ action: "toast", text, tone? }`, `{ action: "settings", tab? }` |

## Stream frames

`event: <type>` with JSON `data`, a `: ping` comment every 15 s:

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

## curl

```bash
TOKEN=$(cat .tsf/apps/tsf-server/.data/token)    # into a variable, never echoed
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"content":"What changed today?","waitMs":120000}' http://127.0.0.1:4900/v1/agent/messages
curl -N -H "authorization: Bearer $TOKEN" http://127.0.0.1:4900/v1/stream
```
