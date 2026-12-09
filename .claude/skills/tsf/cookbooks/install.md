# Install the factory

Goal: `.tsf/` installed in this codebase, a provider connection in place, the free tests green, the factory open in a browser. Then say **BAM**.

## 1. Find or bring `.tsf/`

- If `.tsf/settings.json` exists at the codebase root, go to step 2.
- Otherwise ask the user where the TSF template lives: a local path to a template checkout, or a git URL. Clone a URL into a temp directory first. Copy only the factory and the skill, never dependencies, data or secrets:

```bash
TEMPLATE=/path/to/tsf-template            # or the temp clone
rsync -a --exclude node_modules --exclude .data --exclude dist --exclude .env "$TEMPLATE/.tsf/" ./.tsf/
mkdir -p .claude/skills .agents/skills && rsync -a "$TEMPLATE/.claude/skills/tsf/" ./.claude/skills/tsf/ && ln -sfn ../../.claude/skills/tsf ./.agents/skills/tsf
```

`.tsf/.gitignore` keeps `node_modules/`, `dist/`, `.data/` and `.env` out of git, so nothing else needs ignoring.

## 2. Check the ground

```bash
node -v                                   # must be v24 or newer
command -v just || echo "no just"         # optional, recommended: brew install just
grep -qE '^\s*(export\s+)?OPENROUTER_API_KEY\s*=\s*\S' .env 2>/dev/null && echo "key set" || echo "key missing"
```

- Node older than 24: stop and tell the user (`nvm install 24`). The server runs TypeScript natively on Node 24.
- Key missing: no problem if the engineer plans to use OpenAI Codex and/or Google Antigravity subscriptions (connected in step 6). `OPENROUTER_API_KEY` in the codebase root `.env` is needed only for OpenRouter grades (`B`, `B-`, `C`), image tools, and the OpenRouter classifier (the classifier also accepts `TYPESAFE_API_KEY`). Never ask the user to paste any key into the chat.
- Optional keys in the same `.env`: `TSF_PORT` (default 4900), `TZ` (cron time zone, default the machine's).
- A key exported in the shell wins over `.env`. When `echo ${OPENROUTER_API_KEY:+set}` prints `set`, compare the two by fingerprint ([init.md](init.md#1-init-copy-the-template)) and start with `env -u OPENROUTER_API_KEY just tsf up` when they differ.

## 3. Install

```bash
cd .tsf && just install                   # npm ci in every app, then builds the client
```

Without just:

```bash
cd .tsf && for app in shared tsf-server tsf-client tsf-cli; do (cd apps/$app && npm ci --no-audit --no-fund); done && (cd apps/tsf-client && npm run build)
```

## 4. Offer the `just tsf` commands

Ask the user: "Add `just tsf <command>` to the root justfile?" (use an interactive question tool when available). On yes:

- Root `justfile` exists and has no `mod tsf` line: append

```just

# Tiny Software Factory: just tsf <recipe>
mod tsf '.tsf'
```

- No root `justfile`: create one

```just
# List recipes
default:
    @just --list --list-submodules

# Tiny Software Factory: just tsf <recipe>
mod tsf '.tsf'
```

Verify with `just --list --list-submodules`; the `tsf` group lists `up`, `down`, `status`, `send`, `deploy`, `test` and more.

## 5. Prove it for free

```bash
just tsf test all                         # or: cd .tsf && just test all
```

Types for four apps, shared unit tests, and the server end to end on the faux model. No model calls, no spend.

## 6. Start it

```bash
just tsf up                               # starts in the background, waits for health, opens the browser signed in
```

On a headless box, or when the user is busy on this machine, add `TSF_OPEN=off` to the root `.env` first: `up` and `open` then print the URL instead of opening a browser.

Without just: `cd .tsf/apps/tsf-server && mkdir -p .data/logs && nohup node --disable-warning=ExperimentalWarning src/main.ts >> .data/logs/server.log 2>&1 < /dev/null &`, then `node .tsf/apps/tsf-cli/src/main.ts open`.

Check `tsf auth status` after boot. Have the engineer sign in under Settings > Model > Providers, or run `tsf auth login openai-codex` for ChatGPT and `tsf auth login antigravity` for Google. SOTA `S` (agent) and Lightweight `C+` (Tool Summary) use Codex by default while Workhorse `A` (subagents) uses Antigravity. With only Antigravity connected, switch both agent and Tool Summary to Antigravity grades (for example `tsf settings set model=S+ tool-summary.model=B+`, or `tsf extensions off tool-summary`) or remap rows under Full Model Names; with only Codex connected, point `subagents.model` to `A-` or remap `A`.

The agent works at the codebase root by default (`workspace: "root"`). To keep it inside `.tsf/`, run `tsf settings set workspace=tsf`.

## 7. Point it at a problem (offer)

Ask what the factory should work on. If the user has an answer, continue with [mission.md](mission.md). If not, suggest the first prompts the empty factory shows: a codebase map page, a git activity page, a weekday TODO check.

## Verify

```bash
tsf health && tsf status                  # idle, SOTA S, pages none, cron codebase-pulse (off)
```

Report: what was installed, the test result, the URL (`http://127.0.0.1:4900`), and `just tsf open` to get back in. Then: BAM, the tiny software factory is up.
