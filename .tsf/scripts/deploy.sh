#!/usr/bin/env bash
# Deploy built dist/mac-arm64/LearnHarness.app from Mac mini to MacBook over SSH:
# - exits 75 (MACBOOK_OFFLINE) when MacBook is unreachable so merge/push/build stay intact and tickets queue in Pending Deploy
# - delta-syncs via rsync into a space-free persistent staging path on MacBook (fast incremental transfers over Tailscale)
# - verifies the staged bundle before touching /Applications/LearnHarness.app
# - APFS copy-on-write clones staging, backs up /Applications/LearnHarness.app, swaps atomically, restarts local.learnharness.web,
#   verifies health (auto-rolling back on failure), and reopens GUI LearnHarness.app if it was running.
set -euo pipefail

APP_SOURCE="${LH_APP_SOURCE:-dist/mac-arm64/LearnHarness.app}"
SSH_HOST="${LH_SSH_HOST:-macbook}"
REMOTE_APP_PATH="${LH_REMOTE_APP_PATH:-/Applications/LearnHarness.app}"
REMOTE_BACKUP_DIR="${LH_REMOTE_BACKUP_DIR:-/Users/q/Library/Application Support/LearnHarness/backups}"
REMOTE_SERVICE_LABEL="${LH_REMOTE_SERVICE_LABEL:-local.learnharness.web}"
REMOTE_HEALTH_URL="${LH_REMOTE_HEALTH_URL:-http://127.0.0.1:17839/api/health}"

if [ ! -x "$APP_SOURCE/Contents/MacOS/LearnHarness" ] || [ ! -f "$APP_SOURCE/Contents/Resources/server/standalone/server.js" ]; then
  echo "Invalid LearnHarness.app bundle at $APP_SOURCE" >&2
  exit 2
fi

if ! ssh -o BatchMode=yes -o ConnectTimeout=5 -o ConnectionAttempts=1 "$SSH_HOST" true >/dev/null 2>&1; then
  echo "MACBOOK_OFFLINE: $SSH_HOST unreachable over SSH" >&2
  exit 75
fi

# Serialize transfers and swaps in this factory account.
lock="$HOME/Library/Caches/learnharness-deploy/installer.pid"
mkdir -p "$(dirname "$lock")"
/usr/bin/shlock -f "$lock" -p "$$" || { echo 'Deployment lock unavailable' >&2; exit 1; }
transfer=''
cleanup() {
  trap '' HUP INT TERM
  if [ -n "$transfer" ]; then
    kill -TERM "$transfer" 2>/dev/null || true
    wait "$transfer" 2>/dev/null || true
  fi
  rm -f "$lock"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# Isolate new transfers from legacy receivers and use matching macOS tools.
REMOTE_HOME="$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_HOST" 'printf %s "$HOME"')"
[[ "$REMOTE_HOME" = /* && "$REMOTE_HOME" != / ]] || exit 2
REMOTE_STAGING="$REMOTE_HOME/.cache/learnharness-deploy/native/LearnHarness.app"
ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_HOST" "mkdir -p $(printf '%q' "$REMOTE_STAGING")"
echo 'LearnHarness: starting transfer' >&2
/usr/bin/rsync -aW --rsync-path=/usr/bin/rsync --timeout=90 --delete --chmod=u+rwX,go+rX -e 'ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3' "$APP_SOURCE/" "$SSH_HOST:$REMOTE_STAGING/" &
transfer=$!
result=0
wait "$transfer" || result=$?
transfer=''
if [ "$result" -ne 0 ]; then
  echo "Transfer failed ($result); installed app untouched" >&2
  exit "$result"
fi
echo 'LearnHarness: transfer complete; installing' >&2

# Atomic swap, backup, service restart, health check, auto-rollback, and conditional GUI reopen.
REMOTE_ARGS="$(printf '%q ' "$REMOTE_APP_PATH" "$REMOTE_BACKUP_DIR" "$REMOTE_SERVICE_LABEL" "$REMOTE_HEALTH_URL" "$REMOTE_STAGING")"
ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_HOST" "bash -s -- $REMOTE_ARGS" <<'REMOTE'
set -euo pipefail

APP_PATH="$1"
BACKUP_DIR="$2"
SVC_LABEL="$3"
HEALTH_URL="$4"
STAGING="$5"

if [ ! -x "$STAGING/Contents/MacOS/LearnHarness" ] || [ ! -f "$STAGING/Contents/Resources/server/standalone/server.js" ]; then
  echo "Staged bundle at $STAGING is missing or incomplete; refusing to touch $APP_PATH" >&2
  exit 1
fi

UID_NUM="$(id -u)"
BACKUP_PATH="$BACKUP_DIR/LearnHarness.app.prev"
SWAP_PATH="$BACKUP_DIR/LearnHarness.app.next"
mkdir -p "$BACKUP_DIR"

# Detect GUI LearnHarness.app separately from local.learnharness.web (which runs the same binary with ELECTRON_RUN_AS_NODE=1).
gui_pids() {
  ps -axo pid=,command= \
    | grep -F "$APP_PATH/Contents/MacOS/LearnHarness" \
    | grep -v -F "server-title-guard.cjs" \
    | grep -v -F "standalone/server.js" \
    | grep -v grep \
    | awk '{print $1}' || true
}

GUI_WAS_RUNNING=0
if [ -n "$(gui_pids)" ]; then
  GUI_WAS_RUNNING=1
  osascript -e 'tell application "LearnHarness" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8; do
    [ -z "$(gui_pids)" ] && break
    sleep 1
  done
  REMAINING="$(gui_pids)"
  if [ -n "$REMAINING" ]; then
    for pid in $REMAINING; do
      kill "$pid" 2>/dev/null || true
    done
    sleep 1
  fi
fi

# Zero-copy APFS clone from persistent staging, then atomic swap with backup of previous bundle.
rm -rf "$SWAP_PATH"
cp -cR "$STAGING" "$SWAP_PATH" 2>/dev/null || cp -R "$STAGING" "$SWAP_PATH"

rm -rf "$BACKUP_PATH"
if [ -d "$APP_PATH" ]; then
  mv "$APP_PATH" "$BACKUP_PATH"
fi
mv "$SWAP_PATH" "$APP_PATH"
xattr -dr com.apple.quarantine "$APP_PATH" 2>/dev/null || true

# Restart LaunchAgent web server for iPhone/browser.
launchctl kickstart -k "gui/$UID_NUM/$SVC_LABEL"

# Verify web health endpoint; roll back automatically on failure.
HEALTHY=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [ "$HEALTHY" -ne 1 ]; then
  echo "Health check failed at $HEALTH_URL; rolling back to previous backup..." >&2
  rm -rf "$BACKUP_DIR/LearnHarness.app.failed"
  mv "$APP_PATH" "$BACKUP_DIR/LearnHarness.app.failed" 2>/dev/null || true
  if [ -d "$BACKUP_PATH" ]; then
    mv "$BACKUP_PATH" "$APP_PATH"
    launchctl kickstart -k "gui/$UID_NUM/$SVC_LABEL" || true
  fi
  if [ "$GUI_WAS_RUNNING" -eq 1 ]; then
    open -a "$APP_PATH" >/dev/null 2>&1 || true
  fi
  exit 1
fi

if [ "$GUI_WAS_RUNNING" -eq 1 ]; then
  open -a "$APP_PATH" >/dev/null 2>&1 || true
fi

echo "Deployed LearnHarness.app cleanly; $SVC_LABEL healthy at $HEALTH_URL (GUI reopened: $GUI_WAS_RUNNING)"
REMOTE
