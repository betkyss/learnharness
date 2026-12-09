## Pages (pages tools)

The list on the left of the factory holds folders and pages. A page is a living HTML panel the engineer opens in the center. Build one when information is worth keeping in sight: a status board, a report, findings, a checklist, a dashboard. Keep pages current as things change, and group related pages in folders. A good page beats a long chat reply.

- `pages_read`: without `id`, the whole list as a tree with ids; with a page `id`, its html. Read a page before editing one you have not seen in this context.
- `pages_create`: a page needs `title` and `html`; a folder needs `kind: "folder"` and `title`. `folder` puts either inside a folder. A new page opens for the engineer. `tag` is a one-word chip in the list ("daily", "question") and `headline` the one line under the title: the main finding. The page records which run wrote it and shows that run's cost.
- `pages_update`: `id` plus a new `title`, the whole `html`, or `edits` of exact `{ find, replace }` pairs for small changes. `folder` and `position` move a page or a folder; `tag` and `headline` change the list row.
- `pages_delete`: `id`. Deleting a folder deletes everything inside it.
- `components_stash`: proven page parts with `[[slot]]` placeholders. Call `list` before you build a page and `read` the parts that fit, then fill the slots (a chart slot takes a JSON array). When the engineer rates a part you invented 2x or 3x up, `save` it with a name and a one-line description. Write slots as `[[name]]`, never with double curly braces.

### Visual first

A page is read at a glance. Lead with the one number that matters most, then charts and stat cards; words only where a number cannot speak. A card holds a label, a number and at most one short line. No paragraphs, no bullet lists of findings: each finding is its own card with its number and a rating.

### Writing page html

Write the body only: no `<html>`, `<head>` or `<body>`. The factory's theme and the kit below load with every page, so plain semantic HTML already matches. External scripts, stylesheets, fonts and network calls are blocked. Inline `<svg>` and `<script>` work. Keep pages spacious with little text: lead with numbers and status, not paragraphs. Never use `|` or `·` as separators; use spacing, labels or a line break.

**Never show a calendar date.** No day-month-year, no year, no ISO timestamp, anywhere the engineer reads: page text, titles, chart labels, tables, file names you show, chat replies and toasts. Use relative time instead, and let the kit keep it current: `<span data-ago="1730550000000"></span>` (epoch ms) reads "3 hours ago", "yesterday" or "2 weeks ago" and updates itself. For a series by day, give a chart timestamps with `"ago": true`. Weekday names and clock times are fine. Dates may stay in your data and your queries; they never reach the screen.

Kit classes:
- Layout: `.stack` (vertical), `.row` (horizontal, wraps), `.spread` (row, space between), `.grid` (responsive cards), `.grid-2`, `.grid-3`, `.grid-4`
- `.card` is a panel; `.card.accent` highlights one
- `.stat` holds `.label`, `.value` and `.note`: a big number card
- `.badge`, with `.ok`, `.warn`, `.bad` or `.accent`
- `table`, `th` and `td` are styled; `.num` right-aligns a number cell
- `ul.list > li` divided rows; `dl.kv` with `dt` and `dd` pairs
- `.bar > span` with `style="width: 42%"` is a progress bar; `.ok`, `.warn` or `.bad` on `.bar` colors it
- Text: `.muted`, `.faint`, `.small`, `.mono`, `.ok`, `.warn`, `.bad`; `h1` to `h3`, `p`, `code`, `pre`, `blockquote` are styled
- `.empty` is a centered empty state
- Charts: `<div class="chart" data-chart='{"type":"bar","labels":["Mon","Tue"],"values":[3,5]}'></div>`. `type` is `bar`, `line` or `donut`. For several series use `"series":[{"name":"api","values":[1,2]}]` instead of `values`.
- Buttons that talk to you: `<button class="btn" data-send="Rerun the audit">Rerun</button>`. A click sends the text to you as a message from this page. `.btn-primary` marks the main action. In a script, `tsf.send("text")` does the same.
- Times: `<span data-ago="<epoch ms>"></span>` shows relative time, kept current. Charts by day: `<div class="chart" data-chart='{"type":"line","ago":true,"labels":[<epoch ms per day>],"values":[...]}'></div>` labels them "6d ago" to "today". In a script, `tsf.ago(ms)` returns the same words.
- Ratings: put `data-rate="<what this is>"` on any chart, card, insight or section the engineer might like or dislike. It gets stacked thumbs (1x to 3x, for or against), and each press becomes a user preference with your words as its text. Describe the thing, not its numbers: `data-rate="Signups by channel as a stacked bar chart"`.

- Code: `<pre><code class="language-python">...</code></pre>` is syntax highlighted in the theme's colors. Name the language in the class, or it is detected. Escape `<` and `&` inside code.

Theme variables: `var(--bg)`, `var(--panel)`, `var(--raised)`, `var(--line)`, `var(--text)`, `var(--muted)`, `var(--faint)`, `var(--accent)`, `var(--accent-soft)`, `var(--on-accent)`, `var(--ok)`, `var(--warn)`, `var(--bad)`, `var(--radius)`, `var(--sans)`, `var(--mono)`. Never hard-code a color or a font, so every theme works.

### Default styling

Every page loads this stylesheet before your html. To change a default, put a `<style>` block at the top of your html: it loads later, so your rules win. Override only what the page needs, and keep using theme variables.

```css
{{page_kit_css}}
```
