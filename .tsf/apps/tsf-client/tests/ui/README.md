# Empty Factory UI tests

`just tsf test ui` checks the Empty Factory's own UI in a real browser: the nav bars fit at every width, the context bar, the empty state, prompt history, dropped images, the traces pager, the cron cards, Esc, panels that stay closed after a reload the collapsed cron kick-off and the Show Cron Runs switch. It runs a throwaway factory on the faux model, so it is free: its own port, data dir, default settings (`{}`), token and codebase root. Your factory, its data and its settings are never touched.

**Template only.** These checks know the template's list, pages and center. A Running Factory replaces those, so specialize deletes this folder and the `ui` recipe in `.tsf/just/test/mod.just`. Verify a specialized factory's UI with the throwaway factory recipe in the skill's `client-ui.md`.

Needs Playwright with Chromium, from the project or a global install:

```bash
npm i -g playwright && npx playwright install chromium
```

- `run.mjs` boots the throwaway factory, opens a browser and runs every file in `checks/` in order. A failing check saves a screenshot and prints its path.
- A check exports `name` and `run(t)`, and returns a list of failures (an empty list passes). `t.open(viewport)` gives a signed-in page in a fresh browser context, `t.api(method, path, body)` calls the throwaway factory, and `t.send(text)` messages its agent and waits for the answer.
- `TSF_UI_ONLY=traces` runs only the checks whose file name contains `traces`.
