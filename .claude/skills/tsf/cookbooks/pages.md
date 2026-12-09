# Pages: generative UI

Pages are the left and center of the factory: the list on the left is a tree of folders and pages, and the page you open fills the center. They are HTML panels the agent builds with the `pages` tools and keeps current. They are how a near-the-loop engineer sees the work without reading the chat.

## Get a page

Ask the agent; it measures, then builds:

```bash
tsf send "Build a page called Release Board: open PRs grouped by reviewer, a stat card for PRs older than 3 days, and a bar chart of PRs merged per day this week. Measure with gh first." --wait 300
```

Iterate in plain words: "make the stat cards bigger", "drop the chart", "add a Refresh button". Pages update in place in every open browser.

## How they work

- Stored in `tsf.sqlite`, versioned; every change streams to the UI. The agent reads the list and a page's html with `pages_read`, and changes them with `pages_create`, `pages_update` and `pages_delete`.
- Rendered in a sandboxed iframe: scripts run, nothing else. No network, no external scripts, styles or fonts. Data is baked in when the agent writes the page; cron jobs keep it fresh.
- The theme's variables and the kit stylesheet load with every page, so plain HTML matches the factory in every theme.
- Buttons talk back: `<button class="btn" data-send="Rerun the audit">Rerun</button>` sends that text to the agent as a message from the page. In a script, `tsf.send("text")`; `tsf.page` is the page's id.
- Charts without libraries: `<div class="chart" data-chart='{"type":"bar","labels":["Mon","Tue"],"values":[3,5]}'></div>` (`bar`, `line`, `donut`; `series` for several lines). With `"ago": true`, `labels` are timestamps (epoch ms) shown as "6d ago" to "today".
- Times that stay true: `<span data-ago="<epoch ms>"></span>` reads "3 hours ago", "yesterday" or "2 weeks ago" and updates every 30 s; `tsf.ago(ms)` in a script. A page never shows a calendar date.
- Ratings: anything with `data-rate="<what it is>"` gets stacked thumbs on hover (1x to 3x, for or against). A press saves a user preference with those words ([preferences.md](preferences.md)); the factory posts the page's ratings back in, so every screen agrees.

The default stylesheet is `PAGE_KIT_CSS` in `.tsf/apps/shared/src/page-kit.ts`. The client loads it into every page, and `harness_engineering/pages/prompt.md` carries it word for word through `{{page_kit_css}}`, so the agent always sees the defaults and overrides them with a `<style>` block in its html. Charts and the button bridge live in `.tsf/apps/tsf-client/src/lib/page-kit.ts`. Code blocks (`<pre><code class="language-python">`) are highlighted by `src/lib/highlight.ts` in theme colors. Images from `image_create` and `image_edit` show with `<img src="/images/<file>">`. Change the classes and the prompt together, then `just tsf build` (client) and the next request picks up the prompt.

## Folders

Folders group related pages in the list and can hold other folders. Ids are unique across folders and pages. Ask the agent ("put the CI pages in a folder called CI"), or use `tsf folders`. Deleting a folder deletes everything inside it.

## By hand

```bash
tsf pages                                         # the list as a tree, with ids
tsf pages show release-board > /tmp/release-board.html
# edit the file
tsf pages update release-board --file /tmp/release-board.html
tsf folders add --title "Releases"
tsf pages update release-board --folder releases  # --top moves it back to the top of the list
tsf pages add --title "Notes" --file notes.html
tsf pages rm release-board
tsf folders rm releases                           # and everything inside it
```

In the UI: double-click a row to rename it, drag it onto a folder (or the list's head for the top), hover for the delete button, `[` to open or close the list, `1` to `9` to open pages in list order.

## Rules for pages (yours and the agent's)

- Spacious, little text: numbers, status and short labels first.
- Theme variables only (`var(--accent)`, `var(--ok)`, `var(--warn)`, `var(--bad)`, `var(--muted)`, `var(--line)`), never hard-coded colors.
- Never `|` or `·` as separators.
- Never a calendar date: relative time with `data-ago`, charts by day with `"ago": true`. Weekdays and clock times are fine.
- `data-rate` on each chart, card and insight the engineer might react to.
- One page per question the engineer asks often; a folder per area when pages pile up. A page the agent never updates is a stale screenshot: give it a cron job or delete it.
- Start from the component stash (`components_stash list`): built-in parts (hero number, stat row, trend chart, bar compare, funnel, insight card, ranked list) in `harness_engineering/pages/components/`, and the ones the agent saved. Slots are `[[name]]`; a chart slot takes a JSON array. A part the engineer rates 2x or 3x up is worth saving.
- A page in a list that works as a feed (reports, briefs) gets a `tag` (a one-word chip) and a `headline` (the main finding). The page records the run that wrote it, so its header shows how long ago it was made and links the job run.
- At most 200 pages and 24 folders, 400 KB of html per page.
