# Configure: from Empty Factory to Running Factory

Goal: an initialized factory ([init.md](init.md)) turned into a **Running Factory** for one use case, from one prompt: `/tsf configure <prompt or prompt file>`, run in the target codebase. In loop: you, the coding agent, build it. Then the factory's own near-loop agent and the engineer keep specializing it.

Two shapes: a kanban engineer (`tsf-1-kanban`: tickets on the left, the ticket in the center, a gated work-the-board cron prompt) and a product Analytics Agent (reports on the left, the report in the center, a daily report cron job that pulls numbers in code, flags what moved with the classifier model, digs in with subagents and writes the report). The smallest correct wiring for a list of your own is [templates/specialize](../templates/specialize/README.md).

## 0. Read the configure prompt

Level 3 builds a team, so a configure prompt has one section per member (the Lead and each specialist), each with the sections below, plus the team's name and look. Build each member to its section and follow [team.md](team.md) for the roster: rename `member-1` to `member-3` to their lanes, set each entry's role, list, description, extensions and member theme, and write each mission in `prompt_engineering/members/<id>/SYSTEM_PROMPT.md`. A member's own list kind needs a `ListProvider` on the server and a list view in the client ([team.md](team.md#lists-a-new-kind)).

A member's section is markdown in the user prompt format with these sections. When one is missing, ask the [mission.md](mission.md) interview for it; when nobody can be asked, take the default and list it in the report.

| Section | What it settles | Default |
|---|---|---|
| Purpose | The one use case and who it serves | none: ask |
| The list | What sits on the left: the items the factory works through (tickets, reports, signals) | keep pages |
| The focus | What one item looks like in the center | keep the page |
| The data | Where the factory reads (and never writes) the product's data: a database, an API, files, with read-only access | none: ask |
| The agent | Mission, name, tier, thinking, which extensions stay on | Lead S+ medium, members A high |
| The jobs | Each durable job: its steps (code, classifier, subagents, agent), what it produces, its schedule | none |
| Cron | Cron prompts and cron jobs, on or off | jobs off until proven |
| Near loop | How the engineer steps in: rates, approves, asks, hands work over | thumbs on everything rateable |
| Rules | What the factory must never do (spend limits, no calendar dates, read-only data) | the skill's rules |
| Definition Of Done | What must be true when configure ends | the Verify list below |

## 1. Plan before you build

Restate the prompt as the list, the focus, the store, the tools, the jobs and the cron entries, and check each against the rules: agentic access parity (a tool for every UI control), no calendar dates on screen, read-only access to the product's data, every job's cost per run. Keep the plan in the report.

## 2. Build it

Decide first what the list is.

- **The output is HTML the agent writes** (reports, briefs, digests, dashboards): keep pages and relabel them. `tsf settings set pages.label=Reports pages.folders=off` makes the list a feed, newest first; each page gets a `tag` and a `headline` from `pages_create`; the page header shows how long ago it was made and links its job run. Skip steps 1 and 3 below and the page-line rewrite in step 5: pages stay on. This is the fast path, minutes instead of most of a build.
- **The work is a thing with state** (tickets on a board, runs, customers): replace the generative-UI **list** and **page** with the real thing, as below.

Either way, give the factory its product's look: `brand.icon` (the product's icon in the top bar), `brand.favicon` (the tab) and a custom theme from the product's colors (`tsf themes add --file ... --apply`).

Then build, in this order (each step names where it lives):

1. **Data**: the list as a store in `tsf.sqlite`. Copy [templates/specialize](../templates/specialize/README.md) and rename "item". Its wiring points, in `.tsf/apps/`:
   - a new entry at the end of `MIGRATIONS` in `tsf-server/src/factory/db.ts`. Never edit one that has shipped.
   - the store in `tsf-server/src/factory/<thing>.ts`: it emits a frame with the whole item and calls `bus.changed()` so the list updates.
   - its error class sets `this.name`, and that name goes in `CALLER_ERRORS` in `src/http/errors.ts`. The compiler does not catch a missing one: every domain error becomes a 500 "Internal error".
   - the store on `FactoryDeps` (`src/factory/deps.ts`), built in `openFactory` and listed in `state()` (`src/factory/factory.ts`). `openFactory` opens one member: build the store when `deps.member.entry().list` (or its extensions) calls for it, so other members never open it.
   - its `ListProvider` in `LIST_PROVIDERS` (`src/factory/lists.ts`), so switcher cards, `team_members` and `team_read` read the list ([team.md](team.md#lists-a-new-kind)).
   - the types in their own shared file exported from `shared/src/index.ts`, the list in `FactoryState` and the frame in `Frame` (`shared/src/api.ts`).
   - routes in `shared/src/routes.ts`, handlers in `tsf-server/src/http/routes.ts` (a route without one does not compile).
   - the frame in `apply()` and the list in `treeShape` (`tsf-client/src/lib/store.ts`), and the kind's items in `listItems()` and `openItem()`. Not compiler-checked either: a frame `apply()` ignores never shows.
   - no enums and no parameter properties: the apps compile with `erasableSyntaxOnly`.

   Configuration the engineer edits goes in the member's settings (`.tsf/members/<id>/settings.json`), in five places: `Settings` and `SettingsPatch` (`shared/src/api.ts`), `DEFAULT_SETTINGS`, `applyPatch` (strict: it throws `SettingsError`) and `normalize` (lenient: it warns and keeps the old value) in `tsf-server/src/factory/settings.ts`. Without `normalize` a hand edit is silently dropped. `tsf_settings` and `tsf settings set` do not learn a new section on their own: give it a tool and CLI keys of its own.
2. **The extension**: `harness_engineering/<thing>/` with a tool for every operation the UI offers (agentic access parity) and a `prompt.md` that teaches the workflow: what each state means, how to work one item, what never to do. See [add-extension.md](add-extension.md).
3. **The UI**: register the member's list and focus components in `LISTS` (`tsf-client/src/lib/lists.ts`) under its list kind; `App.vue` picks them for the member in front; add nav items and a settings tab for the thing's configuration. The digit hotkeys, `tsf_ui` focus and unfocus ask the store's `listItems()` and `openItem()`, and the bar labels ask the `LISTS` entry, so teach each the new kind. Work through [Replace the list and the page](client-ui.md#replace-the-list-and-the-page). A list whose items are HTML the agent writes (reports, briefs, digests) can keep `PageFrame.vue` for the focus: the page kit, charts, thumbs (`data-rate`) and live relative times (`data-ago`) come with it. It takes anything with an `id`, a `title` and `html`, and a frame that is not a page sends its title with ratings and `data-send` buttons (`pageTitle`), so both work for reports with no server change.
4. **The CLI**: `tsf <thing>` commands over the same routes; with `-m <id>` they reach the member that has the thing. `parseArgs` runs with `strict: false`, so add every new flag to its `options`, or its value lands in the positionals.
5. **The mission**: rewrite `## Mission` in the member's `prompt_engineering/members/<id>/SYSTEM_PROMPT.md`; name the factory, pick the model and thinking, and leave out extensions that do not apply (its team entry's `extensions`), or turn them off:

```bash
tsf -m sdlc settings set name="Hues Kanban" model=S+ thinking=high
tsf -m sdlc extensions off pages
```

   With pages off, about a dozen template lines still send the agent to pages. Find every one, then rewrite each for the list ([mission.md](mission.md#2-write-the-mission)):

```bash
cd .tsf/apps/tsf-server && grep -rniE "page" prompt_engineering harness_engineering/*/prompt.md harness_engineering/*/tools | grep -v "^harness_engineering/pages/"
```

   Expect: the intro, "How you work" and the no-dates line in the member's `SYSTEM_PROMPT.md`; `USER_PROMPT_cron.md` and both lines of `USER_PROMPT_page_action.md`; "sign a page" in `identity/prompt.md`; two lines in `preferences/prompt.md`; the `tsf_ui` line in `tsf/prompt.md` with the `tsf_ui` description and its `id` parameter; the extensions description of `subagent_run`.

6. **The work job** (skip when the prompt has no cron prompts): one cron prompt that works the list ([cron.md](cron.md)), and a gate in `factory.ts` (set only for the member that works the list) so it fires only when there is work and never on top of a run in progress. The Lead's cron already carries the team catch-up gate (`openTeam`). The gate knows the job by id: create it with `tsf cron add --id`, keep the id in a constant, and rename the job freely. At SOTA prices an idle five minute job costs dollars a day; gated, an idle list costs nothing.

```ts
cron.setGate((job) => {
  if (job.id !== "work-the-board") return undefined;
  if (agent && agent.info().status !== "idle") return "the agent is busy";
  return tickets.actionable("Agent") ? undefined : "the board has no work";
});
```

   A board waits for people to fill it. A watcher finds its own work with a scan (`npm audit`, an API, CI), and the gate is synchronous, so it cannot scan. Gate on what the last scan found, or on the scan being due, and let the run scan first:

```ts
cron.setGate((job) => {
  if (job.id !== WORK_JOB) return undefined;
  if (agent && agent.info().status !== "idle") return "the agent is busy";
  if (signals.actionable().length) return undefined;
  if (signals.scanDue(settings.get().deps.scanHours)) return undefined;
  return "no signal to work, and the last scan is fresh";
});
```

   Record every scan with its time and whether it worked. A failed scan (no network) never clears items.

7. **Tests**: `tests/boot.ts` boots the whole team on copies of the live team and member settings (`f.api` is the first pages member that does not lead, `member-1` in the Empty Factory, or the one `member` names; `f.client(id)` any member, `f.root` the team and the Lead), so every choice you made is test input. Tests of the Empty Factory's own behavior boot it with `fresh: true` (every file `{}`, the template's missions from `tests/fixtures/empty-factory/`): pages off, images off and a cron job each break template tests. The template's own tests already call `templateDefaults(f)` (every extension and tool back on) and check sections with `inOrder`, so turning extensions off or adding one does not break them; new tests that check the Empty Factory's defaults do the same (`tests/boot.ts`). Add one test for the store, its routes and the gate. `just test all` stays free. The template's UI tests (`.tsf/apps/tsf-client/tests/ui/` and the `ui` recipe in `.tsf/just/test/mod.just`, run as `just tsf test ui`) test the Empty Factory's UI only, so configure deletes both.
8. **Verify the UI** with the throwaway-factory recipe in [client-ui.md](client-ui.md), on a copy of the target's `settings.json`.


9. **Jobs** (when the prompt has them): one file per job in the member's `.tsf/apps/tsf-server/jobs/<member>/`, from [templates/job.ts](../templates/job.ts) and [jobs.md](jobs.md). Code does the reading and the numbers, the classifier model the small judgments, subagents the open digging, the factory agent the writing. Give each job a test on the faux model (a jobs dir in the test with `boot(undefined, { jobsDir })`, as `tests/level2.test.ts` does) and run it once for real with `tsf -m <member> jobs run <job id> --wait 600` (Settings > Jobs shows the steps fill in live). Report its cost per step. The template's `jobs/<member>/pulse.ts` writes the Pulse page: in a member with pages off, delete it (and its test in `tests/level2.test.ts` when it was `member-1`'s). A tool that records where its work came from (a report's run, its cost so far, the job run that asked for it) reads `deps.agent().origin()`, and `job.agent()` returns its step's `cost`. Schedule it as a cron job (`tsf -m <member> cron add --job <job id>`), off until the engineer turns it on, unless the prompt says otherwise.
10. **The sandbox** (when the factory will run on one): write `.tsf/sandbox-setup.sh` so `just tsf deploy up exe:<name>` brings the product up next to the factory: it calls the product's own setup recipe (install, build, seed, start as a service). See [deploy.md](deploy.md).

Commit: `tsf configure: <what the factory became>`.

## APIs at a glance

What a configure build reaches for, so it reads less:

- **A job:** `defineJob({ name, description, schedule?, run(job) })` from `#jobs`. `job.step(key, fn, { note })`, `job.classify(key, state, { id: { type: "noul", instructions } })` returns `{ answers: { id: { noul } } }`, `job.subagent(key, { name, prompt, systemPrompt?, extensions?, tools?, maxSpend, maxMinutes })` returns `{ status, result, spend }`, `job.agent(key, prompt)` returns `{ text, status, cost }`, `job.preferences()`, `job.note(text)`, `job.runId`, `job.factory` (every service of its member, and `job.factory.team` for the rest of the team: `job.factory.pages.pages()` lists page metas with `tag` and `updatedAt`, `job.factory.pages.get(id).html` reads one, so a job can skip what its earlier reports already hold). [templates/job.ts](../templates/job.ts) is a working example. For picking what moved, `compare(series, recent, prior)` (a window against the one before it, with a `z`) and `rateZ(now, before)` (a step rate, no move under 10 people) come from `#jobs` too.
- **A cron prompt in markdown:** write it to a file and pass it whole: `tsf cron add --name "<Name>" --schedule "<cron>" --prompt "$(cat <file>)"`.
- **Code a tool, the CLI and a job share:** `.tsf/apps/shared/src/node/` (exported as `@tsf/shared/node`), since the CLI cannot import the server. Server-only code shared by tools and jobs can use a `#alias` in tsf-server's `package.json` instead.
- **A test:** `boot(undefined, { jobsDir })` from `tests/boot.ts` runs a real team on the faux model (`jobsDir` is `member-1`'s; `{ jobs: "real" }` gives every member its real jobs dir); `send(f.api, "...")` messages it; `templateDefaults(f)` turns every extension back on. The mock classifier answers from a hash of the state: set `process.env.TSF_MOCK_NOUL = "0.9"` (or `"0.1"`) to force a job's busy or quiet path.
- **A prompt section with your own variables:** `fileSection(key, file, deps, () => ({ name: value }))` (`harness_engineering/section.ts`); the codebase root is `deps.config.paths.rootDir`, the factory's `.tsf/` is `deps.config.paths.tsfDir`.
- **node:sqlite rows** have a null prototype: compare their fields in tests, not whole rows with `deepEqual`.
- **Where a tool's work came from:** `deps.agent().origin()` gives the run, its cost so far and the job run that asked.
- **Pages as the list:** `pages_create` takes `tag` and `headline`; settings `pages.label`, `pages.folders` and `brand` restyle the list and the top bar.

## 3. Specialize, from here on

Configure ends with a working Running Factory; specializing never ends, and both agents do it:

- **In loop** (you, through this skill): new tools, new jobs, new list features, prompt changes, tests.
- **Near loop** (the factory's agent, with the engineer): its name (`agent_identity`), preferences from thumbs and corrections, cron schedules, subagent defaults, settings, pages.

## Patterns worth reusing

The kanban factory proved these; most running factories want them.

- **Plan before build.** A plan step between "ready" and "in progress" where the agent writes the plan onto the item as subtasks and checks them off as it goes. The item shows where the work stands without opening the chat.
- **Proof on the item.** The agent screenshots what it built (a `screenshot` tool over Playwright) and posts it on the item before it counts as done; the engineer can paste screenshots too. No proof, no ship.
- **A human gate that never blocks.** Before anything hard to undo (merge, deploy, send, spend), the agent asks on the item ("Can we deploy?") with a tool that returns at once, and moves on. The answer arrives as a message and drives the next step; "Needs work" sends the item back with the note. This is the engineer near the loop, not in it.
  - **The one exception to agentic access parity.** SKILL.md Rule 9 says every UI control ships with an agent tool. The gate's answer (Approve, Needs work) is the one control that must not: an agent that can answer its own question has no gate. List it in [terminology.md](terminology.md#agentic-access-parity) as left out on purpose.
  - **Enforce it.** The agent has `bash`, so a plain `git merge` or `npm install` on main walks around any ask tool. Put a guard hook in the work extension that blocks writes to main outside the item's worktree ([add-extension.md](add-extension.md#hooks)), and make the merge a tool that refuses without the recorded Approve. Turning that extension off removes the guard with it.
  - **Pin the approval to a commit.** Store the branch's commit when the agent asks. The merge takes exactly that commit, and refuses (and asks again) when the branch moved since.
  - **Label the answer.** Sent with `agent().send()`, the answer shows as "You" in the transcript and in traces. To show where it came from, submit it the way `sendCron` does in `src/factory/agent.ts`, with its own entry kind (`tsf.answer`), and teach that kind to `inputSource` (`shared/src/transcript.ts`), `TraceSource` (`shared/src/api.ts`), the `tsf_traces` source filter, and the source chips in `Transcript.vue` and `TracesTab.vue`.
- **Work the factory finds itself.** A watcher has nobody filling its list. A scan the factory runs as plain code, with no model, adds items, clears the ones that stop showing and reopens the ones that come back. It is free and repeatable, and the agent spends only on the work. Gate on actionable items, or on no good scan within the interval (step 6).
- **A worktree per item.** The factory runs from the codebase's own checkout, so switching branches there would swap the factory's code and settings under it. Each item's branch lives in its own worktree (`.worktrees/<item>`, git ignored); main moves only on an approved merge.
- **State on the item.** Plan, branch, progress notes, proof, questions and answers all live on the item, so any engineer or agent can pick it up cold.

## 4. Hand it work

Put the first items on the list, prompt the agent once, and watch one item go end to end:

```bash
tsf tickets add --title "..." --file spec.md --status queue      # or the factory's own command
tsf send "Work the board now: start with the top of the queue."
tsf watch
```

Write items as specs: the goal, the details, and **done when** with the checks that prove it. Report what the first item cost (`tsf traces`), and what the job costs while the list has work.

## Verify

```bash
tsf status                 # the factory's name, its model, its jobs and cron entries
tsf cron list              # cron prompts and cron jobs, apart
tsf jobs                   # every job loads; the newest runs
just tsf test all          # green
git log --oneline          # tsf init, then tsf configure
```

Report in the skill's format: the target, the commits, what replaced the list and the focus, the tools, the jobs with one real run each and its cost, the cron entries and their state, and what the engineer does next near the loop.
