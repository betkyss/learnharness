#!/usr/bin/env bash
# Run this codebase's factory on a sandbox that never sleeps: an exe.dev VM or any Mac or Linux box you can ssh into.
# The box gets the whole codebase (the agent works on the box's copy), the factory installs, and a service keeps it up.
# The code goes by rsync from this machine. With TSF_DEPLOY_GIT_URL set, the box clones and pulls that repo instead,
# and commits the agent makes there can come back here with `pull`.
#
#   deploy.sh up      <target>   create (exe.dev), provision Node 24 and just, code, install, env, setup, service, share
#   deploy.sh sync    <target>   ship code changes (rsync, or pull the pushed branch) and restart
#   deploy.sh pull    <target>   git mode: fast-forward this checkout to the commits made on the box
#   deploy.sh status  <target>   service, health and the factory's status
#   deploy.sh logs    <target>   follow the server log
#   deploy.sh restart|stop|start <target>
#   deploy.sh open    <target>   open the remote factory in a browser, signed in
#   deploy.sh tunnel  <target>   forward 127.0.0.1:4910 to the device (for a box that serves on localhost)
#   deploy.sh cli     <target> <tsf args>   run the tsf CLI on the device: cli exe:my-vm status
#   deploy.sh remove  <target>   remove the service and the box's git credential (keeps the code and data)
#   deploy.sh move    <target>   stop the factory here and move its data (tsf.sqlite, images, provider files) to the device
#
# A target is exe:<vm-name> for an exe.dev VM, or user@host for anything over ssh.
# TSF_DEPLOY_GIT_URL    https clone URL with a username and no token: https://reader@git.example.com/team/repo.git
# TSF_DEPLOY_GIT_TOKEN  that user's read token, written to a mode 600 credential file on the box (never into the URL)
# TSF_DEPLOY_BRANCH (default the current branch), TSF_DEPLOY_PORT (default 4900), TSF_DEPLOY_ENV_KEYS (extra .env keys).
# TSF_DEPLOY_ENV_KEYS, TSF_DEPLOY_GIT_* and the keys come from this shell, else from the codebase root .env.
# .tsf/sandbox-setup.sh, when the codebase has one, runs on the box from the codebase root after the factory installs:
# the application's own dependencies, browsers and services.
set -euo pipefail

cmd="${1:-}"
target="${2:-}"
[ -n "$cmd" ] && [ -n "$target" ] || { awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; exit 1; }
shift 2 || true

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NAME="$(basename "$ROOT" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-\n' '-')"
REMOTE_DIR="tsf/$NAME"
PORT="${TSF_DEPLOY_PORT:-4900}"
TUNNEL_PORT="${TSF_TUNNEL_PORT:-4910}"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30)

if [[ "$target" == exe:* ]]; then
  KIND=exe
  VM="${target#exe:}"
  HOST="$VM.exe.xyz"
  BIND=0.0.0.0
else
  KIND=ssh
  HOST="$target"
  BIND=127.0.0.1
fi

say() { printf '\033[1m%s\033[0m %s\n' "tsf" "$*"; }
remote() { ssh "${SSH_OPTS[@]}" "$HOST" "bash -s" ; }

# A value from this shell, else from the codebase root .env: the order the factory, just and node --env-file use.
# POSIX classes: macOS sed reads \s as a literal s.
env_value() {
  local key="$1" value="${!1:-}"
  if [ -z "$value" ] && [ -f "$ROOT/.env" ]; then
    value="$(grep -E "^[[:space:]]*(export[[:space:]]+)?$key[[:space:]]*=" "$ROOT/.env" | tail -1 | sed -E "s/^[[:space:]]*(export[[:space:]]+)?$key[[:space:]]*=[[:space:]]*//; s/^['\"]//; s/['\"][[:space:]]*$//")" || true
  fi
  printf '%s' "$value"
}

# Stop before touching the box when OpenRouter rejects the key it would get.
check_openrouter_key() {
  local key code
  key="$(env_value OPENROUTER_API_KEY)"
  [ -n "$key" ] || return 0
  code="$(curl -s -o /dev/null -w '%{http_code}' -K <(printf 'header = "Authorization: Bearer %s"\n' "$key") https://openrouter.ai/api/v1/key)" || true
  [ "$code" != 401 ] || { echo "OpenRouter rejects the OPENROUTER_API_KEY in your shell (or $ROOT/.env when the shell has none). Fix it, then run this again." >&2; exit 1; }
}

EXTRA_KEYS="$(env_value TSF_DEPLOY_ENV_KEYS)"
ENV_KEYS="OPENROUTER_API_KEY TYPESAFE_API_KEY TSF_CLASSIFIER_MODEL ${EXTRA_KEYS//,/ }"

# Git mode: the box clones TSF_DEPLOY_GIT_URL over https. The token lives only in the box's credential file.
GIT_URL="$(env_value TSF_DEPLOY_GIT_URL)"
BRANCH="${TSF_DEPLOY_BRANCH:-$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)}"
CRED="git-credentials-$NAME"
if [ -n "$GIT_URL" ]; then
  [[ "$GIT_URL" =~ ^https://[^/:@]+@[^/@]+/.+ ]] || { echo "TSF_DEPLOY_GIT_URL must look like https://<user>@<host>/<repo path>, with the token in TSF_DEPLOY_GIT_TOKEN and not in the URL" >&2; exit 1; }
  GIT_USER="${GIT_URL#https://}" && GIT_USER="${GIT_USER%%@*}"
  GIT_HOST="${GIT_URL#https://*@}" && GIT_HOST="${GIT_HOST%%/*}"
fi
export GIT_SSH_COMMAND="ssh ${SSH_OPTS[*]}"

# The remote prelude: Node 24 on PATH (nvm if the system node is older), and where the factory lives.
prelude() {
  cat <<EOF
set -euo pipefail
export NVM_DIR="\${NVM_DIR:-\$HOME/.nvm}"
[ -s "\$NVM_DIR/nvm.sh" ] && . "\$NVM_DIR/nvm.sh" >/dev/null 2>&1 || true
NODE="\$(command -v node || true)"
if [ -z "\$NODE" ] || [ "\$("\$NODE" -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  if command -v nvm >/dev/null 2>&1 && nvm which 24 >/dev/null 2>&1; then NODE="\$(nvm which 24)"; fi
fi
[ -n "\$NODE" ] && export PATH="\$(dirname "\$NODE"):\$PATH"
CODE="\$HOME/$REMOTE_DIR"
TSF="\$CODE/.tsf"
APP="\$TSF/apps/tsf-server"
EOF
}

service_name() { if [ "$1" = launchd ]; then echo "dev.tsf.$NAME"; else echo "tsf-$NAME"; fi; }
detect_service() { ssh "${SSH_OPTS[@]}" "$HOST" 'uname -s' | grep -q Darwin && echo launchd || echo systemd; }

ensure_vm() {
  [ "$KIND" = exe ] || return 0
  if ssh "${SSH_OPTS[@]}" exe.dev ls --json | grep -q "\"vm_name\":\"$VM\""; then
    say "exe.dev VM $VM exists"
  else
    say "creating exe.dev VM $VM"
    ssh "${SSH_OPTS[@]}" exe.dev new "--name=$VM" >/dev/null
  fi
  for _ in $(seq 1 60); do ssh "${SSH_OPTS[@]}" "$HOST" true 2>/dev/null && return 0; sleep 2; done
  echo "Cannot reach $HOST over ssh" >&2
  exit 1
}

provision() {
  say "provisioning Node 24 and just on $HOST"
  { cat <<'EOF'
set -euo pipefail
if command -v apt-get >/dev/null 2>&1 && ! { command -v rsync && command -v git; } >/dev/null 2>&1; then
  sudo -n apt-get update -qq >/dev/null && sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq rsync git curl >/dev/null
fi
# just runs the codebase's recipes for the agent. Distro packages lag behind (no [default] or [working-directory]).
if ! command -v just >/dev/null 2>&1 && [ "$(uname -s)" = Linux ]; then
  curl -fsSL https://just.systems/install.sh | sudo -n bash -s -- --to /usr/local/bin >/dev/null 2>&1 || echo "warning: could not install just"
fi
command -v just >/dev/null 2>&1 && echo "$(just --version)"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
NODE="$(command -v node || true)"
if [ -n "$NODE" ] && [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 24 ]; then echo "node $("$NODE" -v)"; exit 0; fi
if [ ! -s "$NVM_DIR/nvm.sh" ]; then curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | PROFILE=/dev/null bash >/dev/null 2>&1; fi
. "$NVM_DIR/nvm.sh"
nvm install 24 >/dev/null 2>&1
echo "node $(nvm which 24)"
EOF
  } | remote
}

# The box's git credential: one line in a mode 600 file under ~/.config/tsf, written over ssh stdin. Without a token
# the box keeps the credential it has.
git_credential() {
  local token
  token="$(env_value TSF_DEPLOY_GIT_TOKEN)"
  if [ -z "$token" ]; then
    ssh "${SSH_OPTS[@]}" "$HOST" "test -s ~/.config/tsf/$CRED" && return 0
    echo "The box has no git credential for $GIT_USER on $GIT_HOST. Set TSF_DEPLOY_GIT_TOKEN and run this again." >&2
    exit 1
  fi
  say "writing the box's git credential for $GIT_USER on $GIT_HOST (mode 600)"
  printf 'https://%s:%s@%s\n' "$GIT_USER" "$token" "$GIT_HOST" |
    ssh "${SSH_OPTS[@]}" "$HOST" "umask 077; mkdir -p ~/.config/tsf && cat > ~/.config/tsf/$CRED.tmp && mv ~/.config/tsf/$CRED.tmp ~/.config/tsf/$CRED && chmod 600 ~/.config/tsf/$CRED"
}

# The box checks out origin/<branch>, with this checkout's git identity so the agent can commit there. Its
# .tsf/settings.json wins over the repo's (TSF_DEPLOY_SETTINGS=push takes the repo's) and stays out of the box's
# commits. A box with its own commits or conflicting edits stops the pull.
pull_code() {
  git_credential
  say "pulling $BRANCH from $GIT_HOST on $HOST"
  local out head name email
  name="$(git -C "$ROOT" config user.name || true)"
  email="$(git -C "$ROOT" config user.email || true)"
  out="$({ cat <<EOF
set -euo pipefail
CODE="\$HOME/$REMOTE_DIR"
S=.tsf/settings.json
mkdir -p "\$CODE" && cd "\$CODE"
[ -d .git ] || git init -q
git config --unset-all credential.helper >/dev/null 2>&1 || true
git config --add credential.helper ""
git config --add credential.helper "store --file \$HOME/.config/tsf/$CRED"
if git remote get-url origin >/dev/null 2>&1; then git remote set-url origin "$GIT_URL"; else git remote add origin "$GIT_URL"; fi
EOF
    [ -z "$name" ] || printf '[ -n "$(git config user.name)" ] || git config user.name %q\n' "$name"
    [ -z "$email" ] || printf '[ -n "$(git config user.email)" ] || git config user.email %q\n' "$email"
    cat <<EOF
GIT_TERMINAL_PROMPT=0 git fetch -q origin "$BRANCH"
keep=""
if [ "${TSF_DEPLOY_SETTINGS:-}" != push ] && [ -f "\$S" ]; then keep="\$(mktemp)"; cp "\$S" "\$keep"; fi
restore() { if [ -n "\$keep" ]; then cp "\$keep" "\$S"; rm -f "\$keep"; fi; git update-index --skip-worktree "\$S" 2>/dev/null || true; }
git update-index --no-skip-worktree "\$S" 2>/dev/null || true
if git rev-parse -q --verify HEAD >/dev/null; then
  git checkout -q -- "\$S" 2>/dev/null || true
  git checkout -q "$BRANCH" 2>/dev/null || git checkout -q -b "$BRANCH" "origin/$BRANCH"
  if ! git merge -q --ff-only "origin/$BRANCH" >&2; then
    restore
    echo "The box has its own commits or edits that conflict with origin/$BRANCH. Bring its commits here with: just tsf deploy pull $target (or drop them on the box), then sync again." >&2
    exit 1
  fi
else
  git checkout -q -f -B "$BRANCH" "origin/$BRANCH"
  git branch -q --set-upstream-to="origin/$BRANCH"
fi
restore
git rev-parse HEAD
EOF
  } | remote)"
  head="$(tail -1 <<<"$out")"
  say "the box is at ${head:0:7} on $BRANCH"
  if [ "$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)" != "$head" ]; then
    if git -C "$ROOT" merge-base --is-ancestor "$head" HEAD 2>/dev/null; then say "warning: your checkout is ahead of the box; push to ship your commits"
    else say "the box has commits this checkout lacks; bring them here with: just tsf deploy pull $target"; fi
  fi
  [ -z "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ] || say "warning: uncommitted changes here are not deployed"
  return 0
}

# Git mode: fast-forward this checkout to the box's branch over ssh, so commits the agent made there can be pushed to
# the git host from here. A read-only credential on the box is enough.
pull_commits() {
  ssh "${SSH_OPTS[@]}" "$HOST" "test -d ~/$REMOTE_DIR/.git" || { echo "The box has no git checkout (rsync mode). Deploy with TSF_DEPLOY_GIT_URL to let the agent commit there." >&2; exit 1; }
  local here n
  here="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
  [ "$here" = "$BRANCH" ] || { echo "Check out $BRANCH here first (this checkout is on $here)." >&2; exit 1; }
  say "fetching $BRANCH from $HOST"
  git -C "$ROOT" fetch -q "$HOST:$REMOTE_DIR" "$BRANCH"
  n="$(git -C "$ROOT" rev-list --count HEAD..FETCH_HEAD)"
  if [ "$n" = 0 ]; then say "this checkout already has every commit on the box"; return 0; fi
  git -C "$ROOT" merge -q --ff-only FETCH_HEAD || { echo "This checkout and the box both have new commits. Merge them here (git merge FETCH_HEAD), push, then run deploy sync." >&2; exit 1; }
  say "pulled $n commit(s) from the box; ship them to your git host with git push"
}

# The codebase's own setup on the box: .tsf/sandbox-setup.sh, from the codebase root, with Node 24 on PATH.
sandbox_setup() {
  ssh "${SSH_OPTS[@]}" "$HOST" "test -f ~/$REMOTE_DIR/.tsf/sandbox-setup.sh" || return 0
  say "running .tsf/sandbox-setup.sh on $HOST"
  { prelude; echo 'cd "$CODE" && bash .tsf/sandbox-setup.sh < /dev/null'; } | remote
}

sync_code() {
  if [ -n "$GIT_URL" ]; then pull_code; return; fi
  if ssh "${SSH_OPTS[@]}" "$HOST" "test -d ~/$REMOTE_DIR/.git"; then
    echo "The box has a git checkout (git mode). Set TSF_DEPLOY_GIT_URL so it pulls; rsync would overwrite the agent's work there." >&2
    exit 1
  fi
  say "syncing $ROOT to $HOST:~/$REMOTE_DIR"
  ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$REMOTE_DIR"
  local keep_settings=()
  if ssh "${SSH_OPTS[@]}" "$HOST" "test -f ~/$REMOTE_DIR/.tsf/settings.json"; then
    keep_settings=(--exclude /.tsf/settings.json)
    [ "${TSF_DEPLOY_SETTINGS:-}" = push ] && keep_settings=()
  fi
  rsync -az --delete -e "ssh ${SSH_OPTS[*]}" \
    --exclude .git/ --exclude node_modules/ --exclude .data/ --exclude dist/ --exclude /.env --exclude /.tsf/.env \
    --exclude .DS_Store ${keep_settings[@]+"${keep_settings[@]}"} --filter=':- .gitignore' \
    "$ROOT/" "$HOST:$REMOTE_DIR/"
}

install_apps() {
  say "installing the factory on $HOST"
  { prelude; cat <<'EOF'
cd "$TSF"
export NPM_CONFIG_UPDATE_NOTIFIER=false
for app in shared tsf-server tsf-client tsf-cli; do
  (cd "apps/$app" && npm ci --no-audit --no-fund --loglevel=error >/dev/null) || { echo "npm ci failed in $app"; exit 1; }
done
(cd apps/tsf-client && npm run build --silent >/dev/null) || { echo "the client build failed"; exit 1; }
mkdir -p "$APP/.data/logs"
echo "installed with $(node -v)"
EOF
  } | remote
}

write_env() {
  say "writing ~/$REMOTE_DIR/.env (TSF keys only)"
  local body="TSF_HOST=$BIND
TSF_PORT=$PORT"
  local key value
  for key in $ENV_KEYS; do
    value="$(env_value "$key")"
    [ -z "$value" ] || body="$body
$key=$value"
  done
  printf '%s\n' "$body" | ssh "${SSH_OPTS[@]}" "$HOST" "umask 077; mkdir -p ~/$REMOTE_DIR; cat > ~/$REMOTE_DIR/.env.tmp && mv ~/$REMOTE_DIR/.env.tmp ~/$REMOTE_DIR/.env && chmod 600 ~/$REMOTE_DIR/.env"
  grep -q OPENROUTER_API_KEY <<<"$body" || say "Connect a subscription with just tsf deploy open $target or just tsf deploy cli $target auth login openai-codex --device. OpenRouter grades, image tools, and the OpenRouter classifier use OPENROUTER_API_KEY."
}

install_service() {
  local kind
  kind="$(detect_service)"
  local svc
  svc="$(service_name "$kind")"
  say "installing the $kind service $svc"
  local template
  if [ "$kind" = launchd ]; then template="$(cat "$ROOT/.tsf/apps/tsf-server/deploy/tsf.plist")"; else template="$(cat "$ROOT/.tsf/apps/tsf-server/deploy/tsf.service")"; fi
  { prelude; cat <<EOF
LOG="\$APP/.data/logs/server.log"
fill() { sed -e "s#__NODE__#\$NODE#g" -e "s#__APP__#\$APP#g" -e "s#__LOG__#\$LOG#g" -e "s#__PATH__#\$(dirname "\$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin#g" -e "s#__HOME__#\$HOME#g" -e "s#__USER__#\$(id -un)#g" -e "s#__LABEL__#$svc#g" -e "s#__NAME__#$NAME#g"; }
TEMPLATE='$(printf '%s' "$template" | sed "s/'/'\\\\''/g")'
if [ "$kind" = launchd ]; then
  P="\$HOME/Library/LaunchAgents/$svc.plist"
  mkdir -p "\$HOME/Library/LaunchAgents"
  printf '%s\n' "\$TEMPLATE" | fill > "\$P"
  launchctl bootout "gui/\$(id -u)/$svc" 2>/dev/null || true
  for i in \$(seq 1 30); do launchctl print "gui/\$(id -u)/$svc" >/dev/null 2>&1 || break; sleep 1; done
  launchctl bootstrap "gui/\$(id -u)" "\$P"
else
  printf '%s\n' "\$TEMPLATE" | fill | sudo -n tee /etc/systemd/system/$svc.service >/dev/null
  sudo -n systemctl daemon-reload
  sudo -n systemctl enable $svc >/dev/null 2>&1
  sudo -n systemctl restart $svc
fi
echo "service $svc runs \$NODE"
EOF
  } | remote
}

service_action() {
  local action="$1" kind svc
  kind="$(detect_service)"
  svc="$(service_name "$kind")"
  if [ "$kind" = launchd ]; then
    case "$action" in
      restart) ssh "${SSH_OPTS[@]}" "$HOST" "launchctl kickstart -k gui/\$(id -u)/$svc" ;;
      stop) ssh "${SSH_OPTS[@]}" "$HOST" "launchctl bootout gui/\$(id -u)/$svc 2>/dev/null || true" ;;
      start) ssh "${SSH_OPTS[@]}" "$HOST" "launchctl bootstrap gui/\$(id -u) ~/Library/LaunchAgents/$svc.plist" ;;
      remove) ssh "${SSH_OPTS[@]}" "$HOST" "launchctl bootout gui/\$(id -u)/$svc 2>/dev/null || true; rm -f ~/Library/LaunchAgents/$svc.plist" ;;
      status) ssh "${SSH_OPTS[@]}" "$HOST" "launchctl print gui/\$(id -u)/$svc 2>/dev/null | grep -E '^\s*(state|pid) =' || echo 'not loaded'" ;;
    esac
  else
    case "$action" in
      remove) ssh "${SSH_OPTS[@]}" "$HOST" "sudo -n systemctl disable --now $svc 2>/dev/null || true; sudo -n rm -f /etc/systemd/system/$svc.service; sudo -n systemctl daemon-reload" ;;
      status) ssh "${SSH_OPTS[@]}" "$HOST" "systemctl is-active $svc || true" ;;
      *) ssh "${SSH_OPTS[@]}" "$HOST" "sudo -n systemctl $action $svc" ;;
    esac
  fi
}

wait_healthy() {
  say "waiting for the factory to answer"
  for _ in $(seq 1 60); do
    if ssh "${SSH_OPTS[@]}" "$HOST" "curl -fsS http://127.0.0.1:$PORT/v1/health" >/dev/null 2>&1; then say "healthy"; return 0; fi
    sleep 2
  done
  echo "The factory did not answer on $HOST:$PORT. Last log lines:" >&2
  ssh "${SSH_OPTS[@]}" "$HOST" "tail -30 ~/$REMOTE_DIR/.tsf/apps/tsf-server/.data/logs/server.log" >&2 || true
  exit 1
}

share() {
  [ "$KIND" = exe ] || return 0
  say "sharing port $PORT at https://$HOST (private: behind your exe.dev login)"
  ssh "${SSH_OPTS[@]}" exe.dev share port "$VM" "$PORT" >/dev/null
}

remote_token() { ssh "${SSH_OPTS[@]}" "$HOST" "cat ~/$REMOTE_DIR/.tsf/apps/tsf-server/.data/token"; }

# TSF_OPEN=off (in the shell or the root .env) never opens a browser on this machine.
open_url() {
  local url="$1" base="${1%%/auth*}" off="${TSF_OPEN:-}"
  [ -n "$off" ] || off="$(grep -E '^[[:space:]]*TSF_OPEN[[:space:]]*=' "$ROOT/.env" 2>/dev/null | tail -1 | sed -E 's/^[^=]*=[[:space:]]*//')" || true
  if [[ "$off" =~ ^(off|0|false|no)$ ]]; then say "browser opening is off (TSF_OPEN=off): the factory is at $base"; return 0; fi
  if command -v open >/dev/null 2>&1; then open "$url"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url"; else say "no browser here: the factory is at $base"; return 0; fi
  say "opened $base"
}

# Switch to the device: stop the factory here and send its tsf.sqlite (pages, traces, cron runs and the tables its
# extensions add) and images/ there. The device keeps its token, settings and conversation (agent.sqlite holds this
# machine's paths), and its previous tsf.sqlite stays beside the new one. This machine's data stays as it was.
move_data() {
  local data="$ROOT/.tsf/apps/tsf-server/.data" pid snap file remote_data="$REMOTE_DIR/.tsf/apps/tsf-server/.data"
  [ -f "$data/tsf.sqlite" ] || { echo "No factory data here ($data/tsf.sqlite)." >&2; exit 1; }
  ssh "${SSH_OPTS[@]}" "$HOST" "test -d ~/$REMOTE_DIR/.tsf/apps/tsf-server" || { echo "Deploy the factory first: just tsf deploy up $target" >&2; exit 1; }
  pid="$data/server.pid"
  if [ -f "$pid" ] && kill -0 "$(cat "$pid")" 2>/dev/null; then
    say "stopping the factory here (pid $(cat "$pid")); do not start it again while the device runs"
    kill "$(cat "$pid")"
    for _ in $(seq 1 40); do kill -0 "$(cat "$pid")" 2>/dev/null || break; sleep 0.25; done
    if kill -0 "$(cat "$pid")" 2>/dev/null; then echo "Local factory is still running. Stop it before moving data." >&2; exit 1; fi
    rm -f "$pid"
  fi
  snap="$(mktemp -d)"
  SRC="$data/tsf.sqlite" DST="$snap/tsf.sqlite" node --no-warnings --input-type=module <<'EOF'
import { DatabaseSync } from "node:sqlite";
new DatabaseSync(process.env.SRC, { readOnly: true }).exec(`VACUUM INTO '${process.env.DST.replaceAll("'", "''")}'`);
EOF
  say "moving tsf.sqlite and images/ to $HOST"
  service_action stop
  ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$remote_data/images && cd ~/$remote_data && ts=\$(date +%Y%m%d-%H%M%S) && for f in tsf.sqlite tsf.sqlite-wal tsf.sqlite-shm; do [ ! -f \$f ] || mv \$f \$f.before-move-\$ts; done"
  scp -q "${SSH_OPTS[@]}" "$snap/tsf.sqlite" "$HOST:$remote_data/tsf.sqlite"
  rm -rf "$snap"
  [ ! -d "$data/images" ] || rsync -az -e "ssh ${SSH_OPTS[*]}" "$data/images/" "$HOST:$remote_data/images/"
  for file in auth.json models-cache.json; do
    [ -f "$data/$file" ] || continue
    ssh "${SSH_OPTS[@]}" "$HOST" "set -e; umask 077; cd ~/$remote_data
      tmp=\$(mktemp .$file.XXXXXX); trap 'rm -f \"\$tmp\"' EXIT
      cat > \"\$tmp\"
      chmod 600 \"\$tmp\"
      if [ -f $file ]; then cp $file $file.before-move-\$(date +%Y%m%d-%H%M%S); fi
      mv \"\$tmp\" $file" < "$data/$file"
  done
  if [ -f "$data/auth.json" ] && [ ! -f "$data/models-cache.json" ]; then
    ssh "${SSH_OPTS[@]}" "$HOST" "cd ~/$remote_data && [ ! -f models-cache.json ] || mv models-cache.json models-cache.json.before-move-\$(date +%Y%m%d-%H%M%S)"
  fi
  service_action start
  wait_healthy
  say "the factory runs on $HOST now; its previous data is in $remote_data/tsf.sqlite.before-move-*"
}

case "$cmd" in
  up)
    check_openrouter_key
    ensure_vm
    provision
    sync_code
    install_apps
    write_env
    sandbox_setup
    install_service
    wait_healthy
    share
    if [ "$KIND" = exe ]; then say "done: https://$HOST  (open it signed in: just tsf deploy open $target)"
    else say "done on $HOST:$PORT  (open it: just tsf deploy open $target, which starts a tunnel)"; fi
    ;;
  sync)
    sync_code
    install_apps
    sandbox_setup
    service_action restart
    wait_healthy
    ;;
  pull) pull_commits ;;
  move) move_data ;;
  status)
    service_action status
    { prelude; echo 'cd "$TSF" && node --disable-warning=ExperimentalWarning apps/tsf-cli/src/main.ts status'; } | remote
    ;;
  logs) ssh "${SSH_OPTS[@]}" "$HOST" "tail -n 80 -f ~/$REMOTE_DIR/.tsf/apps/tsf-server/.data/logs/server.log" ;;
  restart|stop|start) service_action "$cmd" ;;
  remove)
    service_action remove
    if ssh "${SSH_OPTS[@]}" "$HOST" "test -f ~/.config/tsf/$CRED"; then
      ssh "${SSH_OPTS[@]}" "$HOST" "rm -f ~/.config/tsf/$CRED" && say "deleted the box's git credential"
    fi
    ;;
  cli)
    args="$(printf '%q ' "$@")"
    # Send the command separately so the OAuth CLI can read a pasted callback from stdin.
    cli_script="$(prelude)
cd \"\$TSF\" && exec node --disable-warning=ExperimentalWarning apps/tsf-cli/src/main.ts $args"
    tty_opts=()
    if [ "${1:-}" = auth ] && [ "${2:-}" = login ] && [ -t 0 ]; then tty_opts=(-t); fi
    cli_quoted="$(printf '%s' "$cli_script" | sed "s/'/'\\\\''/g")"
    ssh "${SSH_OPTS[@]}" ${tty_opts[@]+"${tty_opts[@]}"} "$HOST" "bash -c '$cli_quoted'"
    ;;
  tunnel)
    say "forwarding http://127.0.0.1:$TUNNEL_PORT to $HOST:$PORT (Ctrl+C to stop)"
    ssh "${SSH_OPTS[@]}" -N -L "$TUNNEL_PORT:127.0.0.1:$PORT" "$HOST"
    ;;
  open)
    token="$(remote_token)"
    if [ "$KIND" = exe ]; then
      open_url "https://$HOST/auth?token=$token"
    else
      if ! curl -fsS "http://127.0.0.1:$TUNNEL_PORT/v1/health" >/dev/null 2>&1; then
        ssh "${SSH_OPTS[@]}" -f -N -L "$TUNNEL_PORT:127.0.0.1:$PORT" "$HOST"
        sleep 1
      fi
      open_url "http://127.0.0.1:$TUNNEL_PORT/auth?token=$token"
    fi
    ;;
  *) echo "Unknown command $cmd" >&2; exit 1 ;;
esac
