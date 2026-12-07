# Init: from Empty Factory to Running Factory

Goal: a **Running Factory** for one use case, mounted in its own target directory, built from this template (the **Empty Factory**). Two phases, two commits: **init** copies the template in and boots it; **specialize** turns it into the thing that works on one problem. Then hand it work.

Worked example: `tsf-1-kanban`, a kanban SDLC engineer that builds Hues (an image app) from tickets. Its git history is this recipe: `tsf init`, the app's starter, `tsf specialize`. The smallest correct wiring for a list of your own is [templates/specialize](../templates/specialize/README.md).

## 0. Ask where it goes

- **Target directory**: the codebase the factory will work on, as an absolute path. The template stays where it was cloned; init always copies into the target. Init in place only when the engineer says they are building a new factory next to this template's own `.tsf/`, `.claude/` and `.agents/`.
- **The one use case**: what the factory keeps doing, and **the list** it works through (tickets, CI runs, customers). Ask the [mission.md](mission.md) interview now; its answers drive phase 2.
- **Port**: each factory on a machine needs its own. The template's factory uses 4900; pick another (the kanban factory uses 4920, its client dev server 4921).

The target should be a git repo. If it is not, `git init` it, and ask whether it has a remote.

### When nobody can be asked

An agent running init alone takes these defaults and lists each one it took in the report:

- **Target**: a new directory next to the template, named for the use case (`tsf-1-<use-case>`).
- **Remote**: none. `git init -b main`, commit locally, deploy in rsync mode. Never add a remote or push.
- **Port**: the first free of 4920, 4930, 4940 and on (`lsof -nP -iTCP:<port> -sTCP:LISTEN` prints nothing when it is free). 4900 is the template's and 4910 the deploy tunnel's. The client dev port is the next number.
- Copy the template's `OPENROUTER_API_KEY` if present for B, B-, C and the image tools. Keep OAuth credentials local to each factory.
- **The mission interview**: answer it from the request, one line per question, and put the answers in the report.
- Keep Workhorse A with xhigh thinking. Boot and verify with free tests. Leave the work job disabled and stop before the first agent run until the engineer connects a subscription and selects its grade.
- **Limits**: the agent never pushes, never merges to main without an approval and never spends beyond what a proof needs. The human gate stays even when nobody is there to answer it.

## 1. Init: copy the template

```bash
TEMPLATE=/path/to/tsf-template            # this repo
TARGET=/path/to/target
for line in .env node_modules/ dist/ .data/ '*.log' .worktrees/; do      # adds only the lines it lacks
  grep -qxF "$line" "$TARGET/.gitignore" 2>/dev/null || echo "$line" >> "$TARGET/.gitignore"
done
rsync -a --exclude node_modules --exclude .data --exclude dist --exclude .env --exclude '*.log' --exclude settings.json \
  "$TEMPLATE/.tsf/" "$TARGET/.tsf/"
mkdir -p "$TARGET/.claude/skills" "$TARGET/.agents/skills"
rsync -a "$TEMPLATE/.claude/skills/tsf/" "$TARGET/.claude/skills/tsf/"
ln -sfn ../../.claude/skills/tsf "$TARGET/.agents/skills/tsf"
echo '{}' > "$TARGET/.tsf/settings.json"
```

- **Never carry `settings.json`.** It holds the template owner's choices: custom themes, snippets, cron jobs, nav bars, hotkeys. The empty `{}` reads as every default.
- **Never delete it either.** The server finds `.tsf/` by its `settings.json`; without one it does not start.

Keys and ports go in the target's root `.env` (git ignored), with a committed `.env.example` listing the names only:

```bash
touch "$TARGET/.env" && chmod 600 "$TARGET/.env"
if [ -f "$TEMPLATE/.env" ] && ! grep -qE '^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*=' "$TARGET/.env"; then
  grep -E '^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*=' "$TEMPLATE/.env" >> "$TARGET/.env" || true
fi
printf 'TSF_PORT=4920\nTSF_CLIENT_PORT=4921\n' >> "$TARGET/.env"
printf 'OPENROUTER_API_KEY=\nTSF_PORT=\nTSF_CLIENT_PORT=\n' > "$TARGET/.env.example"
```

The engineer can add an OpenRouter key later for OpenRouter grades or image tools.

**A key exported in the shell wins.** The factory, `just` and deploy all read the shell before `.env`, so an old `export OPENROUTER_API_KEY=...` in a shell profile silently replaces the target's key. Compare fingerprints, never the keys:

```bash
fp() { printf %s "$1" | shasum -a 256 | cut -c1-8; }
echo "shell $(fp "${OPENROUTER_API_KEY:-}")  .env $(fp "$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*=[[:space:]]*["'\'']?([^"'\''[:space:]#]*).*/\2/p' "$TARGET/.env" | tail -1)")"
```

`shell e3b0c442` means the shell sets none. When the two differ, start with `env -u OPENROUTER_API_KEY just up` (the same prefix works for `just tsf deploy ...`), or remove the export from the profile.

Install, mount and boot:

```bash
cd "$TARGET/.tsf" && just install
TSF_OPEN=off just up && node apps/tsf-cli/src/main.ts status
```

After boot, check `tsf auth status`. In an interactive init, have the engineer connect Antigravity and/or Codex in Settings > Model or with `tsf auth login antigravity` / `tsf auth login openai-codex`. Workhorse A uses Antigravity by default. With only Codex connected, pick S, S-, A- or C+ (for example, `tsf settings set model=S`), or turn on Full Model Names in Settings > Model and change grade A to Codex.

Mount the recipes in the target's root `justfile` with `mod tsf '.tsf'` (create the justfile if there is none; follow the codebase's conventions). Then commit:

```bash
git add .tsf .claude .agents .gitignore .env.example justfile && git commit -m "tsf init: the Empty Factory template from <template repo> <sha>"
```

## 2. Specialize: the Running Factory

Decide first what replaces the generic UI. Most running factories replace the generative-UI **list** and **page** with the real thing they work on: the board and the ticket, the run list and the run, the customer list and the customer. Keep pages when the output really is reports.

Then build, in this order (each step names where it lives):

1. **Data**: the list as a store in `tsf.sqlite`. Copy [templates/specialize](../templates/specialize/README.md) and rename "item". Its wiring points, in `.tsf/apps/`:
   - a new entry at the end of `MIGRATIONS` in `tsf-server/src/factory/db.ts`. Never edit one that has shipped.
   - the store in `tsf-server/src/factory/<thing>.ts`: it emits a frame with the whole item and calls `bus.changed()` so the list updates.
   - its error class sets `this.name`, and that name goes in `CALLER_ERRORS` in `src/http/errors.ts`. The compiler does not catch a missing one: every domain error becomes a 500 "Internal error".
   - the store on `FactoryDeps` (`src/factory/deps.ts`), built in `openFactory` and listed in `state()` (`src/factory/factory.ts`).
   - the types in their own shared file exported from `shared/src/index.ts`, the list in `FactoryState` and the frame in `Frame` (`shared/src/api.ts`).
   - routes in `shared/src/routes.ts`, handlers in `tsf-server/src/http/routes.ts` (a route without one does not compile).
   - the frame in `apply()` and the list in `treeShape` (`tsf-client/src/lib/store.ts`). Not compiler-checked either: a frame `apply()` ignores never shows.
   - no enums and no parameter properties: the apps compile with `erasableSyntaxOnly`.

   Configuration the engineer edits goes in `settings.json`, in five places: `Settings` and `SettingsPatch` (`shared/src/api.ts`), `DEFAULT_SETTINGS`, `applyPatch` (strict: it throws `SettingsError`) and `normalize` (lenient: it warns and keeps the old value) in `tsf-server/src/factory/settings.ts`. Without `normalize` a hand edit is silently dropped. `tsf_settings` and `tsf settings set` do not learn a new section on their own: give it a tool and CLI keys of its own.
2. **The extension**: `harness_engineering/<thing>/` with a tool for every operation the UI offers (agentic access parity) and a `prompt.md` that teaches the workflow: what each state means, how to work one item, what never to do. See [add-extension.md](add-extension.md).
3. **The UI**: replace `PagesList.vue` and `PageStage.vue` in `App.vue` with the list and the focused item; add nav items and a settings tab for the thing's configuration. Pages reach further than those two files: the digit hotkeys, `tsf_ui` focus, unfocus and the bar labels all assume pages. Work through [Replace the list and the page](client-ui.md#replace-the-list-and-the-page).
4. **The CLI**: `tsf <thing>` commands over the same routes. `parseArgs` runs with `strict: false`, so add every new flag to its `options`, or its value lands in the positionals.
5. **The mission**: rewrite `## Mission` in `SYSTEM_PROMPT.md`; name the factory, pick the model and thinking, and turn off extensions that no longer apply:

```bash
tsf settings set name="Hues Kanban" model=S+ thinking=high
tsf extensions off pages
```

   With pages off, the template's prompts still send the agent to pages: the intro's "presses a button in a page you built", two lines of "How you work" (`pages_create`, "keep the pages it owns current") and "Every page `JOB` keeps is current." in `USER_PROMPT_cron.md`. Rewrite each for the list ([mission.md](mission.md#2-write-the-mission)).

6. **The work job**: one cron prompt that works the list ([cron.md](cron.md)), and a gate in `factory.ts` so it fires only when there is work and never on top of a run in progress. The gate knows the job by id: create it with `tsf cron add --id`, keep the id in a constant, and rename the job freely. At SOTA prices an idle five minute job costs dollars a day; gated, an idle list costs nothing.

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

7. **Tests**: `tests/factory.test.ts` boots on a copy of the live `.tsf/settings.json`, so every choice you made is test input: pages off, images off and a cron job each break template tests. Update the section and tool lists, and where a test covers an extension the factory turns off, turn it back on first: `await f.api.call("settingsPatch", { body: { agent: { disabledExtensions: [] } } });`. Add one test for the store, its routes and the gate. `just test all` stays free. The template's UI tests (`.tsf/apps/tsf-client/tests/ui/` and the `ui` recipe in `.tsf/just/test/mod.just`, run as `just tsf test ui`) test the Empty Factory's UI only, so specialize deletes both.
8. **Verify the UI** with the throwaway-factory recipe in [client-ui.md](client-ui.md), on a copy of the target's `settings.json`.

Commit: `tsf specialize: <what the factory became>`.

## Patterns worth reusing

The kanban factory proved these; most running factories want them.

- **Plan before build.** A plan step between "ready" and "in progress" where the agent writes the plan onto the item as subtasks and checks them off as it goes. The item shows where the work stands without opening the chat.
- **Proof on the item.** The agent screenshots what it built (a `screenshot` tool over Playwright) and posts it on the item before it counts as done; the engineer can paste screenshots too. No proof, no ship.
- **A human gate that never blocks.** Before anything hard to undo (merge, deploy, send, spend), the agent asks on the item ("Can we deploy?") with a tool that returns at once, and moves on. The answer arrives as a message and drives the next step; "Needs work" sends the item back with the note. This is the engineer near the loop, not in it.
  - **Human gate.** SKILL.md Rule 9 says every UI control ships with an agent tool. The gate's answer (Approve, Needs work) stays with the engineer: an agent that can answer its own question has no gate. List it in [terminology.md](terminology.md#agentic-access-parity) as left out on purpose.
  - **Enforce it.** The agent has `bash`, so a plain `git merge` or `npm install` on main walks around any ask tool. Put a guard hook in the work extension that blocks writes to main outside the item's worktree ([add-extension.md](add-extension.md#hooks)), and make the merge a tool that refuses without the recorded Approve. Turning that extension off removes the guard with it.
  - **Pin the approval to a commit.** Store the branch's commit when the agent asks. The merge takes exactly that commit, and refuses (and asks again) when the branch moved since.
  - **Label the answer.** Sent with `agent().send()`, the answer shows as "You" in the transcript and in traces. To show where it came from, submit it the way `sendCron` does in `src/factory/agent.ts`, with its own entry kind (`tsf.answer`), and teach that kind to `inputSource` (`shared/src/transcript.ts`), `TraceSource` (`shared/src/api.ts`), the `tsf_traces` source filter, and the source chips in `Transcript.vue` and `TracesTab.vue`.
- **Work the factory finds itself.** A watcher has nobody filling its list. A scan the factory runs as plain code, with no model, adds items, clears the ones that stop showing and reopens the ones that come back. It is free and repeatable, and the agent spends only on the work. Gate on actionable items, or on no good scan within the interval (step 6).
- **A worktree per item.** The factory runs from the codebase's own checkout, so switching branches there would swap the factory's code and settings under it. Each item's branch lives in its own worktree (`.worktrees/<item>`, git ignored); main moves only on an approved merge.
- **State on the item.** Plan, branch, progress notes, proof, questions and answers all live on the item, so any engineer or agent can pick it up cold.

## 3. Hand it work

Put the first items on the list, prompt the agent once, and watch one item go end to end:

```bash
tsf tickets add --title "..." --file spec.md --status queue      # or the factory's own command
tsf send "Work the board now: start with the top of the queue."
tsf watch
```

Write items as specs: the goal, the details, and **done when** with the checks that prove it. Report what the first item cost (`tsf traces`), and what the job costs while the list has work.

## Verify

```bash
tsf status                 # the factory's name, its model, the work job
tsf cron list              # the job, on
just tsf test all          # green
git log --oneline          # tsf init, then tsf specialize
```

Report in the skill's format: the target, the two commits, what replaced the list and the page, the tools, the job and its gate, and the first item's cost.
