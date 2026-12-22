# Point the factory at a problem

A fresh factory is a generic agent next to your code. A useful one has one problem, a list it works through, a cadence, and pages that show progress. This recipe turns the first into the second.

## 1. Interview (short)

Ask only what changes the build:

1. **Problem**: what should the factory keep doing for you? ("watch CI on main", "triage new GitHub issues", "keep our API docs in sync")
2. **Inputs**: what does it read? Files in this codebase, a CLI (`gh`, `kubectl`), an HTTP API (needs a key in `.env` and probably a tool), logs.
3. **The list**: what does the factory operate on? Every factory works through a list of something: CI runs, issues, customers, data sets. Decide what one page stands for (one per item, or one per report) and how folders group them.
4. **Outputs**: what should you see when you open the factory? One to three pages to start.
5. **Cadence**: when should it run without you? (cron)
6. **Limits**: what must it never do on its own? (push, deploy, delete, spend)

## 2. Write the mission

Edit the member's `.tsf/apps/tsf-server/prompt_engineering/members/<id>/SYSTEM_PROMPT.md` (the Lead's is `members/lead/`). Replace the body of `## Mission`; keep the other sections and every `{{variable}}`.

```markdown
## Mission

Keep main green. Every 10 minutes, check the latest CI runs on main with `gh run list`. When a run fails, read its logs, find the failing step and the likely commit, and keep the CI page current. Never re-run or cancel CI yourself; propose the command instead.
```

The other sections assume pages. When the factory turns the `pages` extension off (a Running Factory with its own list, [configure.md](configure.md)), rewrite these too, or they point the agent at tools it no longer has:

- the intro's "or someone presses a button in a page you built";
- in `## How you work`, "Put information worth keeping in sight into pages (pages_create)" and "keep the pages it owns current";
- in `USER_PROMPT_cron.md`'s `## Definition Of Done`, "Every page `JOB` keeps is current."

It applies from the agent's next request, no restart. Check: `tsf prompt --rendered | head -30`. Editing through the API validates variables first: `tsf prompt set --file SYSTEM_PROMPT.md`.

Name the factory: `tsf settings set name="CI Guard"` (top bar and prompt).

## 3. Give it what it cannot do yet

- Shell tools already work through `bash` in the workspace (`gh`, `git`, `curl`, `npm`). If the user's machine has the CLI and its auth, prefer it: no new code.
- A secret-backed API or anything the agent should call often and safely: add a tool with [add-tool.md](add-tool.md).

## 4. Schedule it

```bash
tsf cron add --name "CI check" --schedule "*/10 * * * *" --prompt "Check the latest CI runs on main. Update the CI page: last 10 runs with status and duration, and for any failure the failing step, the likely commit and a proposed fix. Reply in one sentence: green, or what broke."
```

Write cron prompts as instructions to the agent's future self: what to check, which page to keep current, what to report. See [cron.md](cron.md) for cost per day.

## 5. Build the first pages

Let the agent build them so they match what it will keep updating:

```bash
tsf send "Build the CI page: a status card for main, the last 10 runs as a table with status badges and duration, and a bar chart of durations. Measure with gh first." --wait 300
```

Shape the list the same way: "Keep one page per failing run in a folder called Failures, newest first." The agent creates folders and moves pages with its `pages_*` tools, and you can drag them in the list.

Check the result in the browser (`tsf open`) and iterate in plain words ("bigger numbers, drop the chart"). Details: [pages.md](pages.md).

## 6. Prove one full cycle

```bash
tsf cron run ci-check --wait 300   # run now, whatever the schedule says, and print the answer
tsf watch                      # see it work; Ctrl+C when it answers
tsf traces --source cron       # the run, its tool calls and its cost
```

Report the per-run cost and the daily cost at that schedule (runs per day times cost per run).
