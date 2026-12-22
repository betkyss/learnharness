# Init: the Empty Factory in a new home

Goal: this template (the **Empty Factory**) copied into a target codebase, booted on its own port with its provider connection ready, its recipes mounted, and committed. Init stops there. The next step is [configure.md](configure.md), run in the target: `/tsf configure <prompt or prompt file>` (or `$tsf configure ...` in Codex) turns it into a **Running Factory** for one use case.

Every factory goes through three steps. **Initialize** (this cookbook, in loop) and **configure** ([configure.md](configure.md), in loop) are one command each. **Specialize** never ends: the in-loop agent and the factory's own near-loop agent keep tuning it to how you work (preferences, its name, jobs, cron, tools).

Worked example: `tsf-1-kanban` (a kanban SDLC engineer for Hues). Its git history is this recipe: the app's starter, `tsf init`, `tsf configure`.

## 0. Ask where it goes

- **Target directory**: the codebase the factory will work on, as an absolute path. `/tsf init` without one asks for it; never guess. The template stays where it was cloned; init always copies into the target. Init in place only when the engineer says they are building a new factory next to this template's own `.tsf/`, `.claude/` and `.agents/`.
- **Port**: chosen for you, never asked. Init takes the first free pair from 4920, 4930, 4940 and on (the server on the round number, the client dev server on the next), as step 1 shows. "Free" means nothing listens on either port and no factory nearby claims it in its `.env`, so a stopped factory keeps its port. When the engineer names one (`/tsf init <dir> with port 4980`), use theirs. 4900 is the template's and 4910 the deploy tunnel's.
- **The use case waits.** Init does not ask what the factory is for: configure does.

The target should be a git repo. If it is not, `git init` it, and ask whether it has a remote.

### When nobody can be asked

An agent running init alone takes these defaults and lists each one it took in the report:

- **Target**: a new directory next to the template, named for the use case (`tsf-1-<use-case>`).
- **Remote**: none. `git init -b main`, commit locally, deploy in rsync mode. Never add a remote or push.
- **Keys and subscriptions**: copy the template's `OPENROUTER_API_KEY` if present for OpenRouter grades, image tools, and the OpenRouter classifier (and `TYPESAFE_API_KEY` if present). Keep OAuth credentials local to each factory; stop before any live agent run until the engineer connects a subscription or key.
- **Limits**: never push, never add a remote, never spend beyond what a boot needs.

## 1. Init: copy the template

```bash
TEMPLATE=/path/to/tsf-template            # this repo
TARGET=/path/to/target
for line in .env node_modules/ dist/ .data/ '*.log' .worktrees/; do      # adds only the lines it lacks
  grep -qxF "$line" "$TARGET/.gitignore" 2>/dev/null || echo "$line" >> "$TARGET/.gitignore"
done
rsync -a --exclude node_modules --exclude .data --exclude dist --exclude .env --exclude '*.log' --exclude settings.json \
  "$TEMPLATE/.tsf/" "$TARGET/.tsf/"
mkdir -p "$TARGET/.claude/skills" "$TARGET/.agents/skills"
rsync -a "$TEMPLATE/.claude/skills/tsf/" "$TARGET/.claude/skills/tsf/"
ln -sfn ../../.claude/skills/tsf "$TARGET/.agents/skills/tsf"
echo '{}' > "$TARGET/.tsf/settings.json"
for d in "$TARGET"/.tsf/members/*/; do echo '{}' > "$d/settings.json"; done
```

- **Never carry a `settings.json`.** The team's (`.tsf/settings.json`) holds the template owner's look and roster choices: custom themes, the brand, hotkeys. Each member's (`.tsf/members/<id>/settings.json`) holds snippets, cron jobs, nav bars, tools. `--exclude settings.json` keeps all of them out (rsync still copies the member dirs), and the empty `{}` written to each reads as every default: the Empty Factory's Lead and three blank members, the Lead's catch-up job on.
- **Never delete them either.** The server finds `.tsf/` by its `settings.json`; without one it does not start. A member without its file starts on the defaults and writes one.

Keys and ports go in the target's root `.env` (git ignored), with a committed `.env.example` listing the names only. The target may already have both (its app's own keys and ports): add only the names it is missing, never overwrite.

```bash
cd "$TARGET" && touch .env .env.example && chmod 600 .env
# zsh, the macOS default, stops on a glob with no match; this makes the globs below safe there. Bash ignores it.
[ -n "${ZSH_VERSION:-}" ] && setopt null_glob
# The factory's ports: the target's own when it has them, else the first pair from 4920 up that nothing listens on and
# no codebase nearby (next to the target, one folder up) claims in its .env.
claimed() { grep -qsE "^[[:space:]]*(export[[:space:]]+)?TSF(_CLIENT)?_PORT[[:space:]]*=[[:space:]]*\"?$1\"?[[:space:]]*$" "$(dirname "$TARGET")"/*/.env "$(dirname "$(dirname "$TARGET")")"/*/.env "$(dirname "$(dirname "$TARGET")")"/*/*/.env; }
taken() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 || claimed "$1"; }
PORT=${PORT:-$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?TSF_PORT[[:space:]]*=[[:space:]]*"?([0-9]+).*/\2/p' .env | tail -1)}   # set PORT first when the engineer names one
if [ -z "$PORT" ]; then PORT=4920; while taken $PORT || taken $((PORT + 1)); do PORT=$((PORT + 10)); done; fi
echo "port $PORT, client $((PORT + 1))"
for f in .env .env.example; do [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ] && echo >> "$f"; done   # end each with a newline
has() { grep -qE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$2"; }
if [ -f "$TEMPLATE/.env" ]; then
  for key in OPENROUTER_API_KEY TYPESAFE_API_KEY; do
    has "$key" .env || grep -E "^[[:space:]]*(export[[:space:]]+)?$key[[:space:]]*=" "$TEMPLATE/.env" >> .env || true   # copies keys without printing them
  done
fi
for kv in TSF_PORT=$PORT TSF_CLIENT_PORT=$((PORT + 1)); do has "${kv%%=*}" .env || echo "$kv" >> .env; done
for k in OPENROUTER_API_KEY TSF_PORT TSF_CLIENT_PORT; do has "$k" .env.example || echo "$k=" >> .env.example; done
```

`OPENROUTER_API_KEY` is optional when running on subscriptions; the engineer can add it later for OpenRouter grades, image tools, or the OpenRouter classifier (never ask for a key in the chat).

**A key exported in the shell wins.** The factory, `just` and deploy all read the shell before `.env`, so an old `export OPENROUTER_API_KEY=...` in a shell profile silently replaces the target's key. Compare fingerprints, never the keys:

```bash
fp() { printf %s "$1" | shasum -a 256 | cut -c1-8; }
echo "shell $(fp "${OPENROUTER_API_KEY:-}")  .env $(fp "$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*=[[:space:]]*["'\'']?([^"'\''[:space:]#]*).*/\2/p' "$TARGET/.env" | tail -1)")"
```

`shell e3b0c442` means the shell sets none. When the two differ, start with `env -u OPENROUTER_API_KEY just up` (the same prefix works for `just tsf deploy ...`), or remove the export from the profile.

Install, mount and boot:

```bash
cd "$TARGET/.tsf" && just install && TSF_OPEN=off just up && node apps/tsf-cli/src/main.ts status
```

One command, in this order: `up` needs the packages and the client build that `install` makes, so never run them as parallel calls.

Check `tsf auth status` for the Lead and `tsf -m <id> auth status` for each member. The default grades use OpenRouter. To use subscriptions or relays, connect them under Settings > Model > Providers for each relevant member and remap grades under Full Model Names. Include the active agent, subagents and Tool Summary. For terminal login, use `tsf -m <id> auth login openai-codex --device` or `tsf -m <id> auth login antigravity`.

Mount the recipes in the target's root `justfile` with `mod tsf '.tsf'` (create the justfile if there is none; follow the codebase's conventions). Then commit:

```bash
git add .tsf .claude/skills/tsf .agents/skills/tsf .gitignore .env.example justfile && git commit -m "tsf init: the Empty Factory template from <template repo> <sha>"
```

## Verify

```bash
tsf status                 # the Empty Factory's four members, the Lead first, each idle, on its own port
just tsf test all          # green
git log --oneline -1       # tsf init
```

Report in the skill's format: the target, the port, the commit, and the next step in one line: `cd <target>` then `/tsf configure <prompt or prompt file>`.
