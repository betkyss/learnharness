# Terminology

## Purpose

The shared words for a Tiny Software Factory. Use them in code, prompts, docs, UI text and with the engineer: one term per idea. Read this before naming anything new, and add a row when a new idea earns a name.

## The factory

| Term | Meaning |
|---|---|
| Tiny Software Factory (TSF) | A software factory dedicated to one specific problem, where a proactive agent works around the clock in a durable environment, with you near the loop instead of in it. It lives in `.tsf/` at the root of a codebase so it can see into that codebase. |
| Empty Factory | The template. A tiny software factory with everything in place (durable agent, UI, cron, tools, settings) but no purpose yet. It is generic and empty on purpose, ships as a `.tsf/` dir plus one skill, and every factory starts here (initialize, configure). |
| Running Factory | An empty factory specialized to one use case. It has a mission, purpose-built tools, cron prompts, and pages, and it works around the clock on a list of something (tickets, signals, messages). Every running factory is designed for one purpose (specialize, turn on). |
| Init | Copying the Empty Factory into a target directory and specializing it into a Running Factory: [init.md](init.md). The template stays where it was cloned. |
| Initialize, configure, specialize | The three steps every factory goes through: install and boot it, set it up (models, theme, cron, tools), then give it its one purpose. |
| One purpose | Every running factory serves one use case. The mission in `SYSTEM_PROMPT.md` states it. |
| In loop | An engineer and an agent working back and forth in a chat, turn by turn. Your coding agent (Claude Code, Antigravity, Codex) with this skill is in loop. |
| Near loop | The engineer steps into a durable application where the agent already works on its own, then observes, steers and picks up results. The factory is near loop software. |
| In-loop agent | The coding agent that installs, changes and operates the factory through this skill, the CLI and the API. |
| Durable agent | The factory's agent, built on pi-durable. Every turn, tool call and queued input is saved before it shows, so it survives restarts. |
| Agent sandbox | The always-on machine a deployed factory runs on: the whole codebase, the factory as a service, a shell for the agent. One doc per provider in [agent-sandboxes](../agent-sandboxes/README.md), exe.dev by default. |
| Sandbox setup | `.tsf/sandbox-setup.sh`: the codebase's own setup on the sandbox (application dependencies, browsers, application services). Every deploy `up` and `sync` runs it. |
| Agentic access parity | Everything the engineer can do in the UI, the agent can do with a tool. Same as agentic access, agent parity and agent access. See the section below. |

## The screen

| Term | Meaning |
|---|---|
| The list | The left panel: a file tree of folders and pages. Every factory operates on a list of something, and in the template the list holds pages. `[` opens and closes it. Drag its edge to any width the open panels leave room for; with the page and the agent closed, it fills the screen. |
| Folder | Groups pages and other folders in the list. Deleting a folder deletes everything inside it. |
| Page | A living HTML panel the agent writes and keeps current (generative UI). It opens in the center. Formerly called a view. |
| Page kit | What every page gets around the agent's html: theme variables, the default stylesheet (`PAGE_KIT_CSS` in `shared/src/page-kit.ts`, also in the agent's prompt), charts, code highlighting and the `data-send` bridge. |
| Page button | A `data-send` button in a page. A click sends its text to the agent as a message from that page. |
| The page panel | The center panel, showing the open page. `\` opens and closes it. |
| The agent panel | The right panel: the conversation and the message box. `]` opens and closes it. |
| Agent settings | The Essentials tab: the context bar, the model tier with thinking and Full Model Names, tools as pills, when busy and workspace, each core four set marked with its icon. The Settings button under the message box and `S` open it. |
| Core four | Context, Model, Prompt and Tools: the four things that shape what an agent does. Settings groups their four tabs, each marked with the core four icon, its own circle lit. |
| Context bar | How full the context window is, with the background and force markers you drag. In Settings > Context (`C`). |
| Settings | The one settings dialog, in three sections: Essentials (Agent settings), Core four (Context, Model, Prompt, Tools) and Advanced (Cron, Traces, Harness, Theme, Animations, Nav Bars, Hotkeys). `,`. Each tab has its own key. |
| Custom theme | A theme made in Settings > Theme > Create theme or by the agent: hex colors, a radius and a font, kept in `settings.json` `customThemes`. |
| Nav bars | The four bars that start with a fixed title: Global Nav (the top bar), Pages, Center and Agent. Settings > Nav Bars (`N`): drag pieces within or between bars, click one to size, move or hide it, and Add searches every item: agent controls (model picker, compact now, new session, context), usage today, settings shortcuts and spacers. Kept in `settings.json` `navBars`. |
| Nav item width | Small fits its content, half takes half the bar, full takes a row of its own so the next item wraps. A spacer pushes the items after it to the end of the bar. |
| New session | The nav item that starts a new context after a confirm, hidden in the agent bar by default. Same as Settings > Context > New context. |
| Animations | Settings > Animations (`A`): one switch per animation (sliding panels, typing caret, thinking shimmer, press feedback, tool check pop, unread dot, counting numbers; all on by default) and the bar pulse style (water drop by default), kept in `settings.json` `animations`. |
| Bar pulse | How a panel's header shows that the panel updated (the list changes, the open page changes, or a message lands in the agent), picked in Settings > Animations: water drop (the default: a drop falls on the title and its color floods the header), background pulse, sweep, underline, glow, rings, title glow, or off. |
| Hotkey | Every panel and setting has one. Settings > Hotkeys (`?`) lists them, and Edit opens Press Key Combo to change one. Changes save to `hotkeys` in `settings.json`. |
| Key combo | Modifiers `mod` (Cmd or Ctrl), `alt`, `shift` in that order, then one key: `c`, `shift+c`, `mod+k`. |

## The agent

| Term | Meaning |
|---|---|
| Mission | The one problem the factory solves, in `prompt_engineering/agents/factory/SYSTEM_PROMPT.md`. |
| Cron prompt, cron job | A prompt the agent gets on a schedule (`cron` in `settings.json`). Recurring work in v1 is always a cron prompt. |
| User prompt format | The sections of every user prompt, in markdown and in order: Purpose, Variables, Instructions, Workflow, Definition Of Done. Cron prompts and the wrappers use it: [prompts.md](prompts.md#the-user-prompt-format). |
| Tier and grade | How models are named: SOTA (S+, S, S-), Workhorse (A+, A, A-, B+, B, B-), Lightweight (C+, C). The model stack maps each grade to a real model. Real names stay hidden unless the engineer asks. |
| Thinking level | How much the model reasons before it answers: off, minimal, low, medium, high, xhigh or max, clamped to what the model accepts. |
| Thinking in chat | How thinking shows in the agent panel: Full Thinking (every block open, each scrollable), Show Entry (a closed Thinking entry, the default) or Hide. Settings > Model, `models.thinkingDisplay`. |
| When busy | What a message does while the agent works. Queue (`followUp`) waits for the run to end, and steer joins the run at the next tool round. |
| Context window, compaction | The background point starts a summary while the agent keeps working, and the force point makes the next request wait for it. New context starts fresh, and the history stays in traces. |
| Workspace | Where the agent works: `root` (the codebase) or `tsf` (only `.tsf/`). |
| Extension | A bundle of tools and a prompt section in `harness_engineering/<name>/`. |
| Harness | All the extensions the agent runs, together. Settings > Harness (`E`) turns them on and off. |
| Tool | One capability the agent can call, such as `pages_create` or `tsf_cron`. |
| Tool definition | A tool's name, parameters and return type. Settings > Tools shows each as Minimal JSON, TypeScript or Python. |
| Prompt section | One part of the system prompt. Each carries attribution: **custom** (`SYSTEM_PROMPT.md` and snippets, written for this factory) or **extension** (an extension's `prompt.md`). |
| Snippet | A piece of markdown appended right after `SYSTEM_PROMPT.md` while enabled, kept in `settings.json`. |
| Traces, spend | Every run and step with tokens and estimated API-equivalent cost, from `tsf.sqlite`. |
| Faux model | A free scripted model for tests and demos (`just tsf faux`). |
| Image tools | `image_create` and `image_edit` through OpenRouter's Images API, GPT Image 2.5 Sunburst by default. Files land in `.data/images/` and pages show them at `/images/<file>`. |

## Agentic access parity

Anything the engineer can do in the UI, the agent can do for them with a tool. The UI routes and the agent's tools call the same factory services, so a change from either side streams live to the other. The CLI and the API reach the same actions.

**The rule:** a new UI control ships with its agent tool in the same change, plus a row in the table below. When a control has no tool yet, add one (see [add-tool.md](add-tool.md)) or extend the matching `tsf_*` or `pages_*` tool.

| In the UI | Agent tool | CLI |
|---|---|---|
| Open a page, or a folder in the list | `tsf_ui` focus | `tsf ui focus <id>` |
| Unfocus: close the open page | `tsf_ui` unfocus | `tsf ui unfocus` |
| Show or hide the list, the page, the agent | `tsf_ui` layout | `tsf ui layout list,page,agent` |
| Create, rename, move and delete pages and folders | `pages_read`, `pages_create`, `pages_update`, `pages_delete` | `tsf pages`, `tsf folders` |
| Model tier, thinking, when busy | `tsf_settings` | `tsf settings set` |
| Compaction points, automatic compaction | `tsf_settings` compaction | `tsf settings set compaction=on` |
| Compact now, New context | `tsf_context` | `tsf compact`, `tsf reset` |
| Show Cron Runs (Settings > Cron) | `tsf_settings` show_cron_runs | `tsf settings set show-cron-runs=on` |
| Provider connection, source and model lists | `tsf_settings` read | `tsf auth status --json` |
| Refresh the Antigravity catalog | `tsf_settings` update with `refresh_provider: "antigravity"` | `tsf auth refresh antigravity` |
| Model stack rows (provider, model, thinking), show as tiers | `tsf_settings` stack, show_models_as_tiers | `tsf settings set tiers=off` (stack rows: `PATCH /v1/settings`) |
| Thinking in chat | `tsf_settings` thinking_display | `tsf settings set thinking-display=entry` |
| Tools and extensions on or off | `tsf_settings` enable and disable lists | `tsf tools`, `tsf extensions` |
| System prompt | `tsf_settings` system_prompt | `tsf prompt set --file` |
| Snippets: add, edit, turn on or off, delete | `tsf_snippets` | `tsf snippets` |
| Theme, workspace, name | `tsf_settings` | `tsf settings set` |
| Custom themes: create, edit, delete | `tsf_themes` | `tsf themes` |
| Change a hotkey | `tsf_settings` hotkeys | `tsf settings set hotkey.<action>=<combo>` |
| Nav bars: show, hide, size, move | `tsf_settings` nav_bars | `PATCH /v1/settings` with `navBars` |
| Animations on or off | `tsf_settings` animations | `tsf settings set animations.sliding=off` |
| Cron: create, edit, turn on or off, run, delete | `tsf_cron` | `tsf cron` |
| Traces, spend | `tsf_traces` | `tsf traces` |
| Open a settings tab, show a toast, switch Board/Pages | `tsf_ui` settings, toast, mode, focus | `tsf ui toast` |
| Create, update, plan, note, attach proof, delete tickets | `kanban_tickets` | `tsf tickets` |
| Create, inspect, diff, clean up ticket worktrees | `kanban_worktree` | — |
| Capture Playwright proof screenshot for a ticket | `kanban_screenshot` | — |
| Request commit-pinned merge & deploy approval | `kanban_ask_approval` | — |
| Merge approved commit, build & deploy to MacBook | `kanban_merge_deploy`, `kanban_deploy_pending` | `tsf deploy` |
| Configure Kanban & MacBook deploy settings | `kanban_settings` | `tsf settings set kanban.<key>=<val>` |

Human gate answers (`Approve & Deploy` and `Needs work` on a ticket) are **human-only by design**: an agent that could approve its own merge would have no gate. Subscription OAuth login, submitting a callback URL or device code, cancelling login, and logout are human-only. The engineer controls which account the factory can use. Other human-only actions include stopping the agent (`Mod .`, `tsf abort`), resizing panels and pressing hotkeys.

## Old names

| Do not use | Use |
|---|---|
| view, generative view | page |
| tabs above the views | the list |
| `gen_ui`, the `gen-ui` extension | the `pages_*` tools, the `pages` extension |
| footer, agent settings popover | Settings > Agent settings |
| Extensions (the settings tab) | Harness |
