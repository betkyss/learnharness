# The tsf command

`just tsf cli <command>` with the root mount, `just cli <command>` inside `.tsf/`, or `node .tsf/apps/tsf-cli/src/main.ts <command>` from anywhere in the codebase. It finds the factory's port in the root `.env` and its token in `.data/token`; `TSF_URL` and `TSF_TOKEN` point it elsewhere. `--json` prints raw API responses. Exit code 1 on any error.

| Command | Does |
|---|---|
| `auth`, `auth status` | Show connected providers and sources. Add `--json` for subscription model lists |
| `auth login openai-codex [--device]`, `auth login antigravity` | Start browser sign-in or Codex device-code sign-in. Paste a callback into the terminal if needed |
| `auth refresh [antigravity]` | Refresh the signed-in Google account's model catalog |
| `auth logout <provider>` | Disconnect the subscription |
| `status` | Activity, model tier, thinking, context, workspace, spend, pages, cron, tools, warnings |
| `health [--wait 30]` | Exit 0 once the factory answers |
| `send "<message>" [--wait 120] [--steer] [--page <id>] [--image a.png,b.png]` | Message the agent; `--wait` prints the answer; `--image` attaches images the agent opens with `read` |
| `watch` | Follow the agent live until Ctrl+C |
| `transcript` | The active conversation as markdown |
| `abort`, `compact`, `reset` | Stop the run, compact the context, start a new context |
| `open [--print]` | Open the UI signed in, or print the sign-in link. `TSF_OPEN=off` prints the URL instead of opening a browser |
| `token` | Print the token (for a person at a terminal, never for a chat) |
| `cron list` | Jobs with schedules in words and next runs |
| `cron add --name <n> --schedule "<cron>" --prompt "<text>" [--id <id>] [--off]` | Create (on by default). The id is the slug of the name unless `--id` sets it |
| `cron update <id> [--name] [--schedule] [--prompt] [--on or --off]` | Change |
| `cron run <id> [--wait 300]`, `cron rm <id>` | Run now (`--wait` prints the answer), delete |
| `pages`, `pages show <id>`, `pages rm <id>` | The list as a tree with ids, a page's html, delete a page |
| `pages add --title <t> (--html "<html>" or --file f.html) [--folder <id>]` | Create a page by hand, at the top of the list or in a folder |
| `pages update <id> [--html or --file] [--title <t>] [--folder <id> or --top]` | Replace a page's html, rename it, or move it |
| `folders add --title <t> [--parent <id>]` | Create a folder |
| `folders update <id> [--title <t>] [--parent <id> or --top]`, `folders rm <id>` | Rename or move a folder; delete it and everything inside |
| `settings` | Print the settings |
| `settings set key=value ...` | `theme`, `name`, `workspace` (root, tsf), `model` (S+ to C), `thinking`, `when-busy` (followUp, steer), `tiers` (on, off), `show-cron-runs` (on, off), `thinking-display` (full, entry, hide), `compaction` (on, off), `hotkey.<action>` (a combo like `shift+c`, empty for the default), `animations.<switch>` (on, off: `sliding`, `caret`, `thinking`, `press`, `tool-pop`, `unread`, `count-up`), `animations.bar-pulse` (off, waterDrop, pulse, sweep, underline, glow, rings, titleGlow) |
| `tools`, `tools on <name>`, `tools off <name>` | List and toggle tools |
| `extensions`, `extensions on <name>`, `extensions off <name>` | List and toggle extensions |
| `prompt`, `prompt --rendered`, `prompt set --file <f>` | The template, the rendered prompt, replace the template |
| `themes`, `themes show <id>`, `themes rm <id>` | List themes (`*` marks the current one), print a custom theme, delete one |
| `themes add --name <n> [--base <theme>] [--file f.json] [--apply]`, `themes update <id> --file f.json` | Create a custom theme from a base, or change one |
| `snippets`, `snippets show <id>`, `snippets rm <id>` | List, print and delete system prompt snippets |
| `snippets add --title <t> (--text "<md>" or --file f.md) [--off]`, `snippets update <id> [--title] [--text or --file] [--on or --off]` | Append a snippet, or change one |
| `traces [--hours 24] [--source chat, cron or page] [--q text]`, `traces <run id>` | Spend and runs; one run's steps |
| `ui toast "<text>"`, `ui focus <page or folder id>`, `ui unfocus`, `ui layout list,page,agent` | Drive every open browser; `layout` takes the panels to show, comma separated |

Recipes in `.tsf/justfile`: `install`, `build`, `up`, `down`, `restart`, `run`, `dev`, `faux`, `status`, `open`, `send`, `watch`, `cli`, `logs`, `token`, `check`, plus the `test` (`all`, `types`, `shared`, `server`) and `deploy` (`up`, `sync`, `pull`, `move`, `status`, `logs`, `open`, `cli`, `tunnel`, `restart`, `stop`, `remove`) groups.
