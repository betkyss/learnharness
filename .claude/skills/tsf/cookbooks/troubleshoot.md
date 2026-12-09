# Troubleshoot

Start with `tsf health`, `tsf status` (it lists warnings) and `just tsf logs`.

| Symptom | Cause | Fix |
|---|---|---|
| `The factory is not running at http://127.0.0.1:4900` | Server down | `just tsf up`; if it exits, read `just tsf logs` |
| `No token` from the CLI | The server never started in this checkout | `just tsf up` once; it writes `.data/token` |
| Browser shows the lock screen | No session cookie for this origin | `tsf open` (it signs in); or paste the token from `just tsf token` yourself |
| Banner: `OPENROUTER_API_KEY is not set` | Active grade (or enabled Tool Summary) uses OpenRouter and the key is missing from the codebase root `.env` | Add `OPENROUTER_API_KEY` to `.env` and `just tsf restart`, or pick a grade on a connected subscription in Settings > Model (or Settings > Tool Summary) |
| Banner: `OpenAI Codex is not connected` or `Google Antigravity is not connected` | Active grade (or enabled Tool Summary) uses a subscription that is not signed in | Sign in under Settings > Model > Providers, run `tsf auth login openai-codex` or `tsf auth login antigravity`, or switch to a grade on a connected provider |
| Requests fail with 401, or spend lands on another account, though `.env` holds a good key | A key exported in your shell wins over `.env` (factory, `just` and deploy) | Compare fingerprints with the snippet in [init.md](init.md#1-init-copy-the-template), never the keys; then `env -u OPENROUTER_API_KEY just tsf restart`, or remove the export from the shell profile |
| Banner: `<tier> is unavailable on <provider>` | A stack model id is wrong, retired, or not enabled on the signed-in account | Turn on Full Model Names in Settings > Model to pick an available model, refresh Antigravity (`tsf auth refresh antigravity`), or edit `models.stack` |
| Banner: `settings.json ...` | A hand edit is invalid; the old value is in use | Fix the field named in the banner and save |
| `The factory database is already open in process N` | Another server owns `agent.sqlite` | `just tsf down`, or kill N if it is a stale dev server |
| `EADDRINUSE` in the log | Port taken (often `just tsf dev` and `up` together) | Stop one, or set `TSF_PORT` in `.env` |
| `Node 24 or newer is required` | Old Node | `nvm install 24 && nvm use 24`, then `just tsf install` |
| UI says the client is not built | No `dist/` | `just tsf build` |
| Cron job never runs | Off, invalid schedule, wrong time zone, or the server was down at the time | `tsf cron list` (shows next run and errors); set `TZ` in `.env`; missed runs are skipped by design |
| Cron runs pile up | A frequent job slower than its interval | Longer interval, or a shorter prompt |
| Agent stuck working | A long tool call or a provider retry | `tsf watch`; `tsf abort` (`Mod .`) to stop |
| Answers ignore earlier context | Compaction summarized it | `tsf compact` on purpose before big tasks; raise the points on the context bar (Settings > Context, `C`) |
| Agent cannot see the codebase | Workspace is `.tsf` only | `tsf settings set workspace=root` |
| A page is blank | A script error, or it tried to load something external (blocked) | Ask the agent to rebuild it with inline SVG and the kit; `tsf pages show <id>` to inspect |
| Hotkeys do nothing | The message box has focus | `Esc` first |
| Deploy: `sudo: a password is required` | Linux user without passwordless sudo | Use exe.dev or a box with `NOPASSWD` for systemctl |
| Deploy: `Permission denied (publickey)` | ssh key not on the device | `ssh-copy-id user@host`; for exe.dev `ssh exe.dev whoami` |
| Deploy: service up but `deploy open` fails | Tunnel port busy | `TSF_TUNNEL_PORT=4911 just tsf deploy open <target>` |
| Deploy: `The box has no git credential` | Git mode without a token on the first `up` | Set `TSF_DEPLOY_GIT_TOKEN` for that run |
| Deploy: `Authentication failed` from git on the box | The token was rotated or revoked | Run `deploy up` again with the new `TSF_DEPLOY_GIT_TOKEN` |
| Deploy: `The box has its own commits or edits...` | The agent committed on the box, or edits there conflict with the branch | `just tsf deploy pull <target>`, push, then `sync`; or drop them in `~/tsf/<codebase-name>` |
| Deploy: `The box has a git checkout (git mode)` | A sync without `TSF_DEPLOY_GIT_URL` | Set it for every sync of a git mode box |
| Deploy: `OpenRouter rejects the OPENROUTER_API_KEY` | The key the box would get is revoked. Your shell's key wins over the root `.env` | Fix the key where it comes from, then `deploy up` |
| On the box: `zsh: command not found` from just | A justfile sets `shell := ["zsh", ...]`; sandboxes have bash | Use `set shell := ["bash", "-cu"]` |

## Reset levels

1. `tsf reset`: new context; history, pages, cron and settings stay.
2. Delete a page, a folder or a job: `tsf pages rm <id>`, `tsf folders rm <id>`, `tsf cron rm <id>`.
3. Start fresh, keeping config: `just tsf down`, delete `.tsf/apps/tsf-server/.data/agent.sqlite*` and `tsf.sqlite*`, `just tsf up`. Ask the user before deleting data.
