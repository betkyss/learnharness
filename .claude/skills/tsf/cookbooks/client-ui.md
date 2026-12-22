# Change the web client

Vue 3 and Vite in `.tsf/apps/tsf-client/`. The server serves the built `dist/` on port 4900; there is no separate web process in production.

## Map

| File | What it is |
|---|---|
| `src/App.vue` | The frame: top bar, the list, the open page, resize handle, agent pane, settings, toasts, lock screen |
| `src/lib/store.ts` | The one store: stream connection, factory state, transcript reducer, page html, layout, toasts, every API action. Each member's view (`MemberView`: layout, widths, open item, filter) is saved per member in localStorage `tsf.view.<id>`, and the URL names the member in front and its open item (`?m=lead&open=C-4`) |
| `src/lib/hotkeys.ts` | The key handler: one function per action in `ACTIONS`, combos from `settings.hotkeys` over the defaults in `apps/shared/src/hotkeys.ts` |
| `src/lib/page-kit.ts` | What every page gets: theme variables, the kit CSS (`PAGE_KIT_CSS` from `@tsf/shared`), charts, the button bridge (`tsf.send`, `tsf.page`), the `.tsf-page` wrapper, absolute `/images/` urls |
| `src/lib/highlight.ts` | highlight.js for code blocks in pages, agent replies and the system prompt view; token colors are theme variables |
| `src/components/BarPulse.vue` | The bar pulse in each panel header, in the style from `settings.animations.barPulse` (CSS `.p-<style>` in `app.css`). It plays when `pulses[panel]` in `lib/store.ts` goes up: the list's shape, the open page's html or title, or a new message in the conversation. Settings > Animations previews it |
| `src/components/TopBar.vue` | The factory's name, then the Global Nav bar's items |
| `src/components/ConfirmDialog.vue` | The themed confirm dialog. Ask with `await ask({ title, message, confirm, danger })` from `lib/store.ts`; never the browser's `confirm()`. Enter confirms, Esc cancels |
| `src/components/NavItems.vue`, `ModelPicker.vue`, `lib/nav-icons.ts` | One nav bar's visible items in order and at their width, used by the top bar, the list, the page and the agent heads. A new item gets an entry in `NAV_ITEMS` (`apps/shared/src/nav-bars.ts`: group, home bar, description), an icon in `nav-icons.ts` and a branch here |
| `src/components/settings/NavBarsTab.vue`, `NavAddModal.vue` | Settings > Nav Bars: each bar as a strip of pieces to drag between bars, the picked piece's width, bar and hide controls, and Add, a searchable list of every item by group |
| `src/lib/settings-tabs.ts` | The Settings tabs in menu order with icon, core four part and hotkey, shared by the Settings menu and the settings shortcut items |
| `src/components/settings/ToolsTab.vue`, `shared/src/tool-signature.ts` | Settings > Tools: search, Title Only, Description and Params toggles (Title Only is a compact grid), tools by extension with on and off switches, each tool definition highlighted as Minimal JSON, TypeScript or Python (`toolSignature`) |
| `src/components/PagesList.vue`, `PageStage.vue`, `PageFrame.vue` | The list (folders and pages as a tree), the open page in the center with the empty state, the sandboxed frame |
| `src/components/AgentPanel.vue`, `Transcript.vue`, `ToolCall.vue`, `Composer.vue` | The conversation and the message box, Stop and Send under it on the right. Images dropped on the box upload (`POST /v1/uploads`), wait above it as thumbnails, and go with the next message. Up and Down walk the prompt history (sent and cleared prompts, newest last, in localStorage `tsf.promptHistory`) |
| `src/components/settings/AgentTab.vue`, `TierBadge.vue`, `TierPicker.vue` | Settings > Agent settings, opened by the Settings button under the message box: context, thinking and model tier, the whole system prompt rendered with Open Prompt, tools as pills, when busy and workspace |
| `src/components/settings/ContextTab.vue`, `ContextBar.vue` | Settings > Context: the context bar with its draggable markers, automatic compaction, compact now, new context |
| `src/components/CoreFourIcon.vue` | The core four mark: Context (blue), Tools (yellow), Model (pink) and Prompt (green) as four overlapping circles, the page's own circle filled. Its four colors are the core four's identity and the one exception to theme variables only. Prefixes the four core tabs in the menu and their headings |
| `src/components/HotkeyCapture.vue` | Press Key Combo: the dialog behind Edit in Settings > Hotkeys |
| `src/lib/settings-tabs.ts`, `src/components/SettingsModal.vue`, `settings/*Tab.vue` | `SETTINGS_TABS` in menu order with a `group` per tab, and `VIEWS` in `SettingsModal.vue` mapping each tab to its view: Essentials (Agent settings), Core four (Context, Model, Prompt, Tools) and Advanced (Cron, Traces, Harness in `HarnessTab.vue`, Theme, Animations, Nav Bars, Hotkeys). Hotkeys are grouped by `group` in `HOTKEY_ACTIONS`: Panels, Agent, Settings, General |
| `src/components/ThemeEditor.vue` | Create theme and Edit theme: name, start from, mode, font, radius, the thirteen colors, a live preview |
| `src/styles/app.css` | Every style; colors and radius only through theme variables |

## Develop

```bash
just tsf down        # free port 4900
just tsf dev         # server with --watch plus Vite with hot reload; opens http://127.0.0.1:4901 signed in
```

When done: `just tsf build`, then `just tsf up`. `just tsf test types` runs `vue-tsc`.

## Rules

- Spacious and low on text: numbers and state first, labels short, no explanatory paragraphs on the main screen.
- Never `|` or `·` as separators. Use spacing, labels or line breaks.
- Models show as `TierBadge` (icon, tier, grade). Never print a model id unless `settings.models.showAsTiers` is false.
- Motion: `<Transition>` and `<TransitionGroup>` with the shared classes (`fade`, `modal`, `tab`, `list`, `toast`) and the `--ease` curve. Animate opacity and transform, keep it under 500 ms.
- Every user action has an agent equivalent (a tool in the `tsf` extension). A new control in the UI needs a route in `apps/shared/src/routes.ts`, a handler in `apps/tsf-server/src/http/routes.ts` calling a factory service, and the same service behind an agent tool.

## Add a settings tab

1. `src/components/settings/MyTab.vue` with a `tab-head` (title and one line of purpose).
2. Add its id to `SettingsTab` in `src/lib/store.ts`, and its view to `VIEWS` in `SettingsModal.vue`.
3. Give it a hotkey first (below): a tab names its hotkey, and an id missing from `HOTKEY_ACTIONS` is a type error.
4. Add its row to `SETTINGS_TABS` in `src/lib/settings-tabs.ts`, in menu order: id, group, label, an icon from `@lucide/vue` (or `part` for a core four tab) and the hotkey.
5. Add an `open<Tab>` item to `NAV_ITEMS` in `apps/shared/src/nav-bars.ts` so a nav bar can carry a shortcut to it.
6. Add its id to `TABS` in `harness_engineering/tsf/tools/ui.ts` so the agent can open it.

## Add a hotkey

Add the action with its default combo to `HOTKEY_ACTIONS` in `apps/shared/src/hotkeys.ts`, and its function to `ACTIONS` in `src/lib/hotkeys.ts`. Settings > Hotkeys lists it with an Edit button, and the server validates overrides against it. A combo is `mod`, `alt`, `shift` in that order, then one key: `c`, `shift+c`, `mod+k`. Combos without `mod` only fire when no text field has focus. Keys pressed inside a page are forwarded to the app.

## Replace the list and the page

Level 3: each member's `list` kind (team settings) picks its list and center from `LISTS` in `src/lib/lists.ts`; the Lead's is `conversations` (`components/team/ConversationsList.vue`, `ConversationStage.vue`). A Running Factory member usually brings its own kind: the board and the ticket, the signals and the signal. `PagesList.vue` and `PageStage.vue` are only the visible part; everything below assumes pages too. [templates/specialize](../templates/specialize/README.md) has a list component and the store wiring to start from.

| What assumes pages | Where | Change it to |
|---|---|---|
| The two panels | `LISTS` in `src/lib/lists.ts` (`App.vue` renders the member's entry) | The list component and the center component, under the member's list kind |
| The list's title | The `<span class="title">` in the list component | The list's name |
| The bars' names | The `bars` of the kind's `LISTS` entry (`NAV_BARS` in `apps/shared/src/nav-bars.ts` is the fallback) | New labels (Board, Ticket). Keep the ids `pages` and `center`: `navBars` stores items under them |
| The list bar's buttons | `unselect` and `newFolder` in `DEFAULT_NAV_BARS` and `NAV_ITEMS` (`apps/shared/src/nav-bars.ts`), their buttons in `NavItems.vue`, their icons in `src/lib/nav-icons.ts` | The list's own buttons (the kanban board has `boardView` and `newTicket`) |
| Keys 1 to 9 | `listItems()` and `openItem()` in `src/lib/store.ts`, read by the digit branch in `src/lib/hotkeys.ts` | The kind's items, in list order |
| The open item in the URL and the saved view | `openItemId()`, `MemberView` and the `linked` branch in `src/lib/store.ts` | The kind's open item, so `?open=<id>` opens it and each member keeps it |
| Focus and unfocus | `command()` and `closePage()` in `src/lib/store.ts`. The Unselect button, the unfocus hotkey and `tsf_ui` unfocus all reach `closePage()` | Open and close the kind's items |
| The agent's focus | `tsf_ui` in `harness_engineering/tsf/tools/ui.ts`: focus accepts page and folder ids and any id the member's `ListProvider` can `read` | Give the kind a `ListProvider` (`src/factory/lists.ts`, [team.md](team.md#lists-a-new-kind)) and focus works |
| The first open | Nothing opens on its own: the center starts on its empty state, and `syncPages()` in `src/lib/store.ts` only replaces an open page that was deleted | Keep it, or open the first item |
| The empty center | The empty states in `PageStage.vue` (EMPTY FACTORY, the first requests) | The center's own empty state |

## Verify a UI change

**In the Empty Factory: `just tsf test ui`.** It boots a throwaway factory on the faux model (free) with its own port, data dir, default settings, token and codebase root, then checks the template's UI in Chromium: every nav item fits its bar, the context bar's room, the empty state, prompt history, dropped images, the traces pager, the cron cards, Esc, panels that stay closed after a reload the collapsed cron kick-off and the Show Cron Runs switch. When you change one of those, update or add its check in `.tsf/apps/tsf-client/tests/ui/checks/` ([README](../../../../.tsf/apps/tsf-client/tests/ui/README.md)). The checks know the template's list and center, so they are for the template only: configure deletes `tests/ui/` and the `ui` recipe.

**In a Running Factory**, or for anything the checks do not cover, run a throwaway factory by hand. Free, and it never touches the live factory or its data: the faux model, a spare port (not 4910 or 4911, which deploy tunnels use), its own data dir, settings copy, token and codebase root. `TSF_ROOT` matters once the factory has services that work in the codebase (a scan, worktrees): point it at an empty dir, or at a copy of the codebase, never the real one.

```bash
just tsf build
P=4977; while lsof -iTCP:$P -sTCP:LISTEN >/dev/null 2>&1; do P=$((P+1)); done; D=$(mktemp -d) && cp .tsf/settings.json $D/ && mkdir $D/root && openssl rand -hex 24 > $D/token && chmod 600 $D/token
(cd .tsf/apps/tsf-server && TSF_PORT=$P TSF_PROVIDER=faux TSF_DATA_DIR=$D TSF_SETTINGS=$D/settings.json TSF_ROOT=$D/root \
  TSF_TOKEN="$(cat $D/token)" TSF_ENV_FILE=none nohup node src/main.ts > $D/server.log 2>&1 &)
export P D TSF_URL=http://127.0.0.1:$P TSF_TOKEN="$(cat $D/token)"
```

Seed it with the factory's own commands, so the list has something to show: `tsf folders add` and `tsf pages add --file` in the template, the specialized list's own (`tsf tickets add --status queue`, for example) in a running factory.

Then drive it with Playwright when it is installed: in the project, globally (`npm i -g playwright`), or as the global `@playwright/cli`. Browsers come from `npx playwright install chromium`. The script finds whichever is there and reads the token itself, so it is never printed:

```js
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
const g = execSync("npm root -g").toString().trim();
const { chromium } = await import("playwright")
  .catch(() => import(`${g}/playwright/index.mjs`))
  .catch(() => import(`${g}/@playwright/cli/node_modules/playwright-core/index.mjs`));
const D = process.env.D;
const token = readFileSync(`${D}/token`, "utf8").trim();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.goto(`http://127.0.0.1:${process.env.P}/auth?token=${encodeURIComponent(token)}`);
await page.waitForSelector(".composer-actions");
await page.keyboard.press("s");                                  // drive it like a person: keys, clicks
await page.screenshot({ path: `${D}/shot.png` });                // then read the screenshot back
await browser.close();
```

- A page renders in an iframe: reach inside with `page.frameLocator(".page-frame")`.
- Make locators unique: `.empty h2` also matches the agent panel's empty state.
- Folders start closed in a fresh browser: click the folder before its pages.
- Without Playwright, restart the live factory and ask the user to look.

Clean up: `kill $(lsof -ti tcp:$P); rm -rf $D`.
