# Operate the factory

`tsf` is `just tsf cli`, or `node .tsf/apps/tsf-cli/src/main.ts` from anywhere in the codebase. Add `--json` to any command for the raw API response.

## Run it

| Do | Command |
|---|---|
| Start in the background and open the browser signed in | `just tsf up` |
| Stop | `just tsf down` |
| Restart (after server code changes) | `just tsf restart` |
| Is it up? | `tsf health` (exit 0 when up; `--wait 30` polls) |
| What is it doing? | `tsf status` |
| Open the UI signed in | `tsf open` (`--print` prints the link instead) |
| Server log | `just tsf logs` (`.tsf/apps/tsf-server/.data/logs/server.log`) |
| Foreground server | `just tsf run` |
| Free scripted model, foreground | `just tsf faux` (stop `up` first: same port) |
| Server and client with hot reload | `just tsf dev` (stop `up` first), UI on `http://127.0.0.1:4901` |

The server is a single Node process on `TSF_PORT` (default 4900): API, stream and built client. It restores everything from SQLite on start, and an interrupted run continues from its last checkpoint.

## Talk to the agent

```bash
tsf send "Find the slowest test file and tell me why" --wait 180   # waits up to 180 s, prints the answer
tsf send "Also check the e2e suite" --steer                       # joins the current run instead of queueing
tsf send "Why does this look broken?" --image shot.png            # attaches images (comma separated); the agent opens them with read
tsf watch                                                         # follow live until Ctrl+C; the agent keeps working
tsf transcript                                                    # the active conversation as markdown
tsf abort                                                         # stop the current run (queued messages are withdrawn)
tsf compact                                                       # summarize the context in the background
tsf reset                                                         # new context; history stays stored and in traces
```

- Without `--wait` the message is queued and the command returns at once. A message sent while the agent works waits for the run to end (`followUp`) or joins it after the current tool round (`steer`). The default lives in `settings.agent.whenBusy` (`tsf settings set when-busy=steer`).
- `--page <id>` sends as if a button in that page was pressed; the agent sees which page it came from.
- The agent answers in a few sentences and puts lasting information into pages.

## Read state

```bash
tsf status            # activity, model tier, context, workspace, spend, pages, cron, tools, warnings
tsf pages             # the list as a tree; tsf pages show <id> prints a page's html
tsf cron list
tsf tools             # tsf extensions
tsf traces            # last 24 h; tsf traces <run id> for steps
tsf prompt --rendered # the whole system prompt the next request carries
```

## Drive the screen

```bash
tsf ui toast "Deploy finished"        # every open browser shows it
tsf ui focus <id>                     # open a page, or a folder in the list
tsf ui unfocus                        # close the open page
tsf ui layout page,agent              # any of list, page and agent, comma separated
```

## Reach a factory on another machine

- On a device deployed with [deploy.md](deploy.md): `just tsf deploy cli <target> status` runs the CLI on the device over ssh. No token handling needed.
- Over a tunnel or a URL: `TSF_URL=http://127.0.0.1:4910 TSF_TOKEN=... tsf status`. The token is in the device's `.tsf/apps/tsf-server/.data/token`; read it into a variable, never print it.

## Hotkeys in the UI

`[` open or close the list, `]` open or close the agent (the page fills the space), `\` open or close the page (the agent fills the space), `` ` `` unfocus (close the open page), `/` message box, `Mod .` stop, `1` to `9` pages in list order, `S` agent settings, `C` context, `B` queue or steer, `,` settings, `R` cron, `O` traces, `M` models, `T` tools, `P` prompt, `E` harness, `H` theme, `A` animations, `N` nav bars, `?` all hotkeys. These are the defaults: Settings > Hotkeys > Edit changes any of them (saved to `settings.json` `hotkeys`), and so do `tsf_settings` and `tsf settings set hotkey.<action>=<combo>`.
