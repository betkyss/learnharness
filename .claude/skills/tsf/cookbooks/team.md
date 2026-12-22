# The team: a Lead and its members

Goal: work with Level 3, a **small agent team**. One `.tsf/`, one process (`node src/main.ts`), one port, one token and one UI hold several member factories. Each member is a full Level 2 factory: its own settings, mission, durable agent, list, focus, extensions, cron, jobs, traces and preferences. A **Lead** sits on top, and the members talk in **conversations**. The engineer works through one UI and moves between members with the **SAT switcher** (`` ` ``).

The Empty Factory ships four members: `lead` (list: Conversations) and three blank page members, `member-1` to `member-3`. Configure renames and specializes them ([configure.md](configure.md)).

## Where a member lives

| What | Where |
|---|---|
| Its entry: id, role, list, description, extensions, member theme | `.tsf/settings.json` `members[]` (the team settings) |
| Its settings, the Level 2 schema | `.tsf/members/<id>/settings.json` (`{}` reads as the defaults: its name is its role, a member runs on Workhorse A at high thinking, the Lead on SOTA S+ at medium thinking. Once any setting changes, the file holds every value, so it pins the tier it had) |
| Its mission | `.tsf/apps/tsf-server/prompt_engineering/members/<id>/SYSTEM_PROMPT.md` |
| Its durable jobs | `.tsf/apps/tsf-server/jobs/<id>/` |
| Its data | `.tsf/apps/tsf-server/.data/members/<id>/` (`agent.sqlite`, `tsf.sqlite`, the model cache) |
| Its routes | `/m/<id>/v1/...`; unprefixed `/v1/...` reaches the Lead |
| Its CLI | `tsf -m <id> <command>`: every command, every operation; no `-m` reaches the Lead |

The team shares only what it must: the config (port, token, provider, time zone), the HTTP server, `.data/team.sqlite`, the generated images in `.data/images/`, and the logger (each line carries `member`). Everything else is per member. `src/team/team.ts` (`openTeam`) opens the Lead first, then the rest in team order, each with `openFactory`, and closes them in reverse.

A member id is lowercase letters, digits and dashes. It names the four places above.

## The Lead

- **Its list is Conversations**: every thread on the team that is not archived, newest activity first. Each row shows its id, title and age, the last message (or its summary once closed), who is in it, its status, kind and message count. The filter (all, open, waiting, done) is a nav bar item, `conversationFilter`, full width after Unselect by default. The center shows one as a chat room with each sender's role chip in its accent, @mentions in the mentioned member's accent, refs as links, Rename, Close and Archive, and a composer that posts as the Engineer.
- **Settings > Team** shows while the Lead is in front: **Collaboration** (`i`: your name and two colors), **Conversations** (`v`: every conversation with the archived ones, search, Open, Archive, Unarchive) and **Conversation Prompt** (`k`, below).
- **It customizes, it never does the work.** It installs no work extension (`pages`, `images`, and in a Running Factory `kanban`, `support`, `analytics`). It reads every member, prompts them, interrupts them and changes their settings. Its mission says it in words: delegate, coordinate, decide, report. A test proves its tool list holds no member work tool.
- **Its coding tools** (`coding-tools`) are installed and on in the Empty Factory. A Running Factory turns them off by default in the Lead's member settings and never removes them, so one toggle brings them back: `tsf -m lead extensions off coding-tools` writes `agent.disabledExtensions` in `.tsf/members/lead/settings.json`.
- **It always knows the state** (below): it is in every conversation, members keep status lines, and its catch-up job reads what is new.

## Conversations and team messages

- A conversation (`C-<n>`) has a title, participants, a kind (direct for two agents, group for three or more; the engineer does not count), a status (open, waiting, done) and, once closed, a one-line summary. It lives in `team.sqlite`.
- A team message (`M-<n>`) reaches the members its text **@mentions** plus any in `to` (member ids, or `all`). A handle is the member's role with dashes (`@Lead`, `@Member-1`); its id or its agent's name also match, and `@all` is everyone. `parseMentions` in `apps/shared/src/team.ts` reads them for the server and the client. With neither, an agent's message into an existing conversation answers the sender of the message it is working on (each agent tracks the team message that started its run), so a reply never wakes members it is not for; the engineer's reaches everyone in it. `to` may also name `engineer`: the engineer reads the thread, so an answer to the engineer wakes no agent, and the Lead learns of it from its catch-up. Everyone in a conversation can read the whole thread.
- **Who answers.** A message without a mention is left to each recipient's judgment under the conversation prompt (below): it answers when the message names it, falls in its lane, or asks the whole team ("team check-in"). The wrapper's `ADDRESSED` line tells each recipient whether it was mentioned, `@all` was, others were, or no one was. Typing `@` in the Lead's conversation composer, or in any agent's message box, opens the member picker (`apps/tsf-client/src/lib/mentions.ts`); in an agent's own box a mention only tells that agent whom you mean.
- **Archive** (`archived_at` in `team.sqlite`) takes a conversation out of the Lead's list and its counts: the Archive button, `team_conversations archive` and `unarchive` (the Lead; members are refused), `tsf conversations archive C-n`, `PATCH /v1/team/conversations/:id` `{ "archived": true }`. Settings > Team > Conversations, `tsf conversations --archived` (or `--all`) and `GET /v1/team/conversations?archived=only` (or `include`) still list it. A new message brings it back. `GET /v1/team` counts them in `archivedConversations`.
- **The Lead is in every conversation**, direct ones between two members included, so its list shows them all. A message whose `to` names the Lead wakes it at once. A message between other members is stored and visible but does **not** wake the Lead: its catch-up job brings it over.
- **Delivery** is an in-process call into each recipient's durable conversation: `AgentService.sendTeam` submits an input with entry kind `tsf.team` (data `{ conversationId, messageId, from, role, title, text }`), wrapped in `prompt_engineering/agents/factory/USER_PROMPT_team_message.md` (who sent it, the conversation, the participants, the last few messages, and a Definition Of Done: reply with `team_send` only with an answer, a result, a question or a blocker, never a bare acknowledgement). A working recipient gets it after its run (`communication.deliverWhenBusy`, `followUp` by default); the Lead's `team_interrupt` steer joins the run.
- **Never twice.** Each message has a request id (`tool:<member>:<task>` from a tool, `engineer:<id>` from the UI or CLI), so a retry returns the stored message. Each delivery has its own (`team:<M-n>:<recipient>`) and is stored before it is sent, so a restart sends what was pending and never doubles one.
- **Never lost quietly.** A delivery that fails is marked failed and the message shows it ("Not delivered to Member 3: ...", `undelivered` on the message). A restart retries every failed delivery, under the same request id. A common cause: a server still running old code while a prompt file gained a variable; restart it.
- **Sending never blocks.** `team_send` returns the message id at once; answers arrive later as `tsf.team` inputs, the same pattern as a subagent's report.
- In a transcript a team message is one collapsed row with its source chip ("From Lead in C-3") in the sender's accent, opening to the full text. Traces list it with source `team`.

## The tools

The `team` extension (`harness_engineering/team/`) is installed on every member and locked on; subagents never run it. Its `prompt.md` section renders the roster (each member's id, role, agent name, description and list) and how the tools work; the `conversation` section is the team's conversation prompt (below); the Lead also gets `lead.md`.

**The conversation prompt** is one file for the whole team: `apps/tsf-server/prompt_engineering/team/CONVERSATION_PROMPT.md`. Every member's prompt carries it (section `conversation`, kind custom, source "Conversation prompt"), rendered with that member's `{{member_handle}}`, `{{member_role}}`, `{{team_name}}` and the system prompt's variables. It holds the etiquette: prefer short, concise messages unless detail is requested; respond when mentioned, when `@all`, when named or in your lane; stay quiet otherwise. Change it in Settings > Team > Conversation Prompt, with `tsf_settings` `conversation_prompt` (the team's, like the theme), `tsf team prompt set --file CONVERSATION_PROMPT.md`, or `PUT /v1/team/conversation-prompt` `{ template }`. Every member reads it from its next request.

| Tool | Who | What |
|---|---|---|
| `team_members` | everyone | The roster: id, role, agent name, description, idle or working and on what, status line, list label and counts, tier, cron entries on, spend today |
| `team_send` | everyone | Post to a new conversation (a title, and `to` or @mentions) or an existing one (`conversation`), with optional `refs` (`{ member, item }`). Returns at once |
| `team_conversations` | everyone (a member sees the ones it is in) | `list` (`archived` adds archived ones), `read` (paged with `after`, `limit`, `offset`), `rename`, `wait`, `reopen`, `close` with a summary, and for the Lead `archive`, `unarchive` |
| `team_status` | everyone | Set your own status line: `idle`, `working`, `waiting`, `needs-engineer` or `done`, a short text, and the conversation |
| `team_read` | Lead | Read any member, read-only: its list (newest, or a search), one item with its body, settings, cron, job runs, traces and spend, the tail of its transcript |
| `team_settings` | Lead | Change another member's model, thinking, when busy, tools and extensions on or off, cron entries on, off or rescheduled, subagent defaults, agent name, list label, member theme. Takes a reason, and posts the member a notice ("The Lead changed model from SOTA S to Workhorse B, because ...") in one open "Settings for <role>" conversation |
| `team_interrupt` | Lead | `abort` a member's run (text, when given, follows as a message), or `steer` it with a message that joins the run |
| `team_ask` | Lead | Ask the engineer to decide: a decision card in the conversation (`yes-no`, `choice` of 2 to 8 options, `multi`, or `amount` on a slider with `min`, `max`, `step`, `default`, `unit`), each with Other for the engineer's own words. Returns at once; the answer comes back as the engineer's message, which wakes the Lead |

Lead-only tools register only on the member the team settings name as `lead`.

**The engineer** is the human, id `engineer`, never an agent. Settings > Team > Collaboration (Lead only, `i`) holds their name (`engineerName`, empty shows You) and two colors (`engineerColors`). The roster lists them first, agents tag them as @Name (or @engineer while unnamed), a tag adds `engineer` to the message's recipients without waking any agent, and their tags, name and waiting decisions show in their colors. A decision card answered in the UI (or `tsf decide`) is kept on its message and posted back as the engineer's message; the list marks a conversation with a decision waiting (Decide).

## Guards

Enforced in `src/team/service.ts`, each refusal saying what to do instead:

- A conversation at `communication.maxMessagesPerConversation` (24) refuses agent messages: summarize to the engineer and close it. The engineer can always post.
- With `communication.maxOpenConversations` (12) open, a new conversation is refused until one closes. The Lead's settings notices skip this limit so a notice always lands.
- A member cannot send to itself. Unknown member ids are refused, listing the members.
- A message holds at most 8000 characters: put detail in your own list and send a ref.

## The Lead always knows the state

1. **The Lead is in every conversation** (above).
2. **Status lines.** `team_status` writes `member_status` in `team.sqlite`, with history. The line shows on the member's switcher card, in the member chip and in `team_members`. The team prompt asks for one at every milestone: started, waiting on someone, needs the engineer, done. Members message the Lead only when it asked for the work, when blocked, when the engineer is needed, or when done.
3. **The catch-up job.** `jobs/lead/team-catch-up.ts`, a cron job every minute, on by default (the Lead's default settings carry the entry; turn it off with `tsf -m lead cron update team-catch-up --off`). Its companion `jobs/lead/team-check-in.ts` is a call and response: the Lead asks every member for its last 24 hours in one conversation and sums it up (suggests 9:00 daily, off; run it from the Run a job nav item or `tsf -m lead jobs run team-check-in`).
   - Code reads the messages after the Lead's cursor (`lead_cursor`) that it was not sent and did not send, and other members' status changes, from open conversations and ones active in the last day. Nothing new: the run ends there, no model call, nothing spent.
   - Something new: one agent step gets at most 40 messages, each clipped to 600 characters, plus a count of older unseen ones per conversation (`team_conversations read` pages them). The Lead acts only when something needs it, and replies in one line.
   - The cursor moves only after that step finishes. Steps are saved, so a restart never skips or reads twice.
   - A tick is skipped while the Lead works or while the last catch-up is still running (the cron gate set in `openTeam`).

## Lists: a new kind

Each member's `list` (`pages`, `conversations`, and in a Running Factory `kanban` or `support`) picks its left list and center focus.

- **Server:** a `ListProvider` (`src/factory/lists.ts`): `{ kind, label(), counts(), total(), preview(n), read(id), search(q, limit) }` returning plain items `{ id, title, status?, tag?, updatedAt }`. Register it in `LIST_PROVIDERS`. Switcher cards, `team_members`, `team_read` and jobs read any member's list through it (`deps.list`, or `deps.team.member(id).list`). A member whose kind has no provider fails at boot with a clear error.
- **Client:** a list and a center component, registered in `LISTS` in `apps/tsf-client/src/lib/lists.ts` (with the nav bars' names), and the kind's items in `listItems()` and `openItem()` in `src/lib/store.ts`, so keys 1 to 9, `tsf_ui` focus and unfocus, and the bar labels work. The rest of the wiring is [configure.md](configure.md) step 1 and [client-ui.md](client-ui.md#replace-the-list-and-the-page).

## Member themes and the look

The base theme, custom themes, brand, animations and hotkeys are the **team's** (`look` in `.tsf/settings.json`). Changing them from any member (Settings, `tsf_settings`, `tsf -m <id> settings set theme=...`) changes every member. A member's own file never holds them.

**The SAT switcher** (`` ` ``) is centered over the screen, each card drifting a little on its own timing (off with Animations > Sliding off). A card's title is its agent's name once it has one. While it is open, the arrows move through the stack, Enter opens the front card, and `1` to `6` open a member in team order with the Lead on `1` (`switcherMember1` to `switcherMember6` in Settings > Hotkeys, scope switcher: bare digits are fine there, and outside the switcher `1` to `9` still open list items). The member chip's dots show each member idle (a hollow ring), active (a pulsing ring) or focused (solid with a halo).

**Each member's view** is its own in a browser: which panels show, their widths, the open page or conversation, open folders and the conversation filter, saved as `tsf.view.<id>` and loaded when it comes to the front. The URL names the member and its open item (`?m=member-1&open=pulse`, `?m=lead&open=C-4`), and a link opens them. The browser tab's title is the team's name.

Each member wears a subtle variant (`memberTheme` in `apps/shared/src/themes.ts`): its `theme.accent` (a hex color, or a palette slot `slot-1` to `slot-4` of the base theme) replaces the accent, and `theme.tint` (default 0.05, at most 0.1) leans the surfaces toward it. Text, status colors, radius, font and mode never change, and text keeps WCAG AA on every built-in theme and slot (`apps/shared/tests/themes.test.ts`). `slot-1` is the theme's own accent and returns the base theme unchanged. Change it in Settings > Theme > This member, with `tsf_settings` `member_theme`, the Lead's `team_settings` `member_theme`, or `tsf -m <id> settings set member-theme.accent=slot-3 member-theme.tint=0.06`.

## Configure a member

**Role, description, theme** change live: `PATCH /v1/team` with `{ "members": [{ "id": "member-1", "role": "Support", "description": "...", "theme": { "accent": "slot-2", "tint": 0.05 } }] }`, or edit `.tsf/settings.json` (hot reloaded). Team name, `communication` and `switcher` change the same way.

**List, extensions, Lead, adding or removing a member** are edits of `.tsf/settings.json` and a restart (`just tsf restart`); the server warns until it restarts. A member entry:

```json
{ "id": "support", "role": "Support", "list": "support", "description": "Answers the people who use Hues.", "extensions": ["factory", "support", "team", "identity", "preferences", "subagents", "classifier", "jobs", "tool-summary", "tsf", "coding-tools"], "theme": { "accent": "#0f8f7e", "tint": 0.05 } }
```

`extensions` lists catalog ids (`harness_engineering/index.ts`, each extension's `name`) in any order; the member installs them in catalog order. `["*"]` installs every catalog extension. `factory` and `team` are always installed, and the `subagent` base whenever subagents run. The member's own `agent.disabledExtensions` and `agent.disabledTools` still turn installed ones off.

**Mission**: rewrite its `prompt_engineering/members/<id>/SYSTEM_PROMPT.md` ([mission.md](mission.md)), or `tsf -m <id> prompt set --file <file>`. Its prompt takes `{{member_id}}`, `{{member_role}}` and `{{team_name}}` besides the Level 2 variables.

**Rename a member's id** with the server stopped. `.tsf/settings.json` must list the members first: a `{}` team file reads as the template's four, so write them out while the factory runs:

```bash
tsf --json team | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log(JSON.stringify(JSON.parse(s).settings,null,2)))' > .tsf/settings.json.new && mv .tsf/settings.json.new .tsf/settings.json
```

Then, from the codebase root, for `member-1` to `support`:

```bash
just tsf down
git mv .tsf/members/member-1 .tsf/members/support
git mv .tsf/apps/tsf-server/prompt_engineering/members/member-1 .tsf/apps/tsf-server/prompt_engineering/members/support
git mv .tsf/apps/tsf-server/jobs/member-1 .tsf/apps/tsf-server/jobs/support
[ -d .tsf/apps/tsf-server/.data/members/member-1 ] && mv .tsf/apps/tsf-server/.data/members/member-1 .tsf/apps/tsf-server/.data/members/support
# Edit .tsf/settings.json: the entry's "id": "support" (and "lead" when it leads).
just tsf test all
just tsf up
```

Inside `.tsf/` without the root mount, the recipes are `just down`, `just test all` and `just up`. The server tests follow the rename: `tests/boot.ts` reads the members from `.tsf/settings.json` and runs Level 2 tests against the first pages member that does not lead (`LEVEL2_MEMBER`), and `fresh` team tests boot the Empty Factory's own missions from `tests/fixtures/empty-factory/` (through `TSF_MISSIONS_DIR`). A test that reads a member's own file by path uses `LEVEL2_MEMBER`. A deployed team keeps the device's settings: push yours once with `TSF_DEPLOY_SETTINGS=push` ([deploy.md](deploy.md)).

Hot add and remove are out of scope: the roster changes with a restart. Lesson 4 is the factory factory, factories that build factories; nothing here gets in its way.

## Verify

```bash
tsf team                         # every member: role, status, list, tier, cron, spend
tsf status                       # one block per member, the Lead first
tsf conversations                # the Lead's list
tsf -m <id> tools                # a member's own tools; the Lead has no work tools
just tsf test all                # tests/team.test.ts and tests/cli.test.ts included
```
