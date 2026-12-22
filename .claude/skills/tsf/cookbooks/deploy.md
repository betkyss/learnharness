# Run the factory on a sandbox

A laptop sleeps. A proactive agent needs a box that does not: an exe.dev VM, a Mac mini, or any Linux machine you reach over ssh. The box gets the **whole codebase** (the agent works on the box's copy), the factory installs, and a service keeps it up. Pick and set up the machine with [agent-sandboxes](../agent-sandboxes/README.md) (exe.dev by default).

A target is `exe:<vm-name>` for exe.dev, or `user@host` for anything over ssh (macOS gets a launchd agent, Linux a systemd unit).

```bash
just tsf deploy up exe:acme-factory                        # creates the VM if needed
just tsf deploy up you@mac-mini.local                      # a Mac mini on the LAN
```

`up` runs, in order: create the VM (exe.dev), Node 24 (installed with nvm next to any older Node, never replacing the default) and just, the code in `~/tsf/<codebase-name>`, `npm ci` and the client build, a `.env` with only the factory's keys, the codebase's `.tsf/sandbox-setup.sh` when it has one, the service, a health wait, and on exe.dev the HTTPS share. The whole team runs as one service on one port: the health wait checks the server, then each member (every dir in `.tsf/members/`) on its own routes, `/m/<id>/v1/health`.

## Code: rsync or git

By default the code goes from this machine by rsync, so the box never talks to your git host. To have the box clone and pull the repo itself, give deploy a read-only https user (in your shell or the root `.env`, never in tracked files):

```bash
TSF_DEPLOY_GIT_URL=https://reader@git.example.com/team/repo.git    # username only, no token in the URL
TSF_DEPLOY_GIT_TOKEN=...                                           # that user's read token
```

The token goes over ssh stdin into a mode 600 file on the box (`~/.config/tsf/git-credentials-<codebase-name>`), wired with `git config credential.helper "store --file ..."`. Deploy then ships what is **pushed** on `TSF_DEPLOY_BRANCH` (default your current branch) and warns when your checkout is somewhere else. Later syncs reuse the box's credential, so the token is only needed for `up` or a rotation. Set `TSF_DEPLOY_GIT_URL` for every sync: once the box has a git checkout, a sync without it stops instead of rsyncing over the agent's work.

In git mode the box is a real checkout with your git identity, so a factory that writes code can branch, commit and merge there. Its commits stay on the box until you bring them home: `just tsf deploy pull <target>` fast-forwards your checkout to the box's branch over ssh, then push them to your git host as usual. A sync only fast-forwards the box, so pull its commits first when both sides moved.

## Use it

| Do | Command |
|---|---|
| Open it in a browser, signed in | `just tsf deploy open <target>` (exe.dev: `https://<vm>.exe.xyz` behind your exe.dev login; ssh boxes: a tunnel to `127.0.0.1:4910`) |
| Run any tsf command on the device | `just tsf deploy cli <target> status`, `... send "check main" --wait 120`. `-m <id>` picks the member (the Lead by default): `... -m member-1 cron list` |
| Service, health and every member's status, Lead first | `just tsf deploy status <target>` |
| Ship code changes | `just tsf deploy sync <target>` (git mode: `git push` first) |
| Bring the agent's commits on the box here (git mode) | `just tsf deploy pull <target>`, then `git push` |
| Switch to the box for good: stop the factory here and move its data there | `just tsf deploy move <target>` |
| Logs | `just tsf deploy logs <target>` |
| Restart, stop, start | `just tsf deploy restart <target>` |
| Remove the service and the box's git credential (keeps code and data) | `just tsf deploy remove <target>` |
| Tunnel by hand | `just tsf deploy tunnel <target>` then `TSF_URL=http://127.0.0.1:4910` |

## What travels, what stays

- **Code**: rsync sends everything git would keep (`.gitignore` is respected), without `.git/`, `node_modules/`, `dist/`, `.data/` and `.env`. Git mode fast-forwards the box's checkout instead. If the box has its own commits or edits that conflict, the sync stops and changes nothing.
- **Settings**: the device owns the team's `.tsf/settings.json` and every member's `.tsf/members/<id>/settings.json`. The first deploy takes yours, and later syncs keep the device's (cron jobs, themes and member changes made there survive). A member the device has no settings for yet gets yours. In git mode they all stay out of commits made on the box. `TSF_DEPLOY_SETTINGS=push just tsf deploy sync <target>` takes all of yours again, which is also how a renamed or removed member reaches the device.
- **Secrets**: when supplied, the box's `.env` gets `OPENROUTER_API_KEY`, `TYPESAFE_API_KEY` and `TSF_CLASSIFIER_MODEL` from your shell, else the codebase root `.env` (the order the factory itself uses, so the box gets the keys your factory runs with), plus `TSF_HOST` and `TSF_PORT`. `up` stops before touching the box when OpenRouter rejects a supplied key. Add more with `TSF_DEPLOY_ENV_KEYS="GITHUB_TOKEN,SENTRY_TOKEN"`, set in the shell or the codebase root `.env` (`.env.example` only documents names, and deploy never reads it). Written over ssh stdin, mode 600. The git token goes only to the credential file, never to the `.env` or the remote URL.
- **Data**: conversations, pages, traces and the device's own token stay on the device in `.tsf/apps/tsf-server/.data/`. A first `up` starts the device with empty data. `move` switches a team you ran here to the device: it stops the team here, then sends `team.sqlite` (conversations and team messages), every member's `members/<id>/tsf.sqlite` (pages, folders, traces, cron runs and the tables its extensions add, like a board's tickets) and the team-wide `images/`. The device keeps its token, settings and each member's own conversation (`members/<id>/agent.sqlite` holds this machine's paths), and each database it had stays beside the new one as `<name>.before-move-<time>`. Do not start the team here again while the device runs it.

`move` also transfers each member's saved credentials and catalog from `.data/members/<id>/auth.json` and `models-cache.json` over SSH, with mode 0600. It backs up replaced files beside the originals. Ordinary `sync` leaves these files alone.

On the box, connect subscriptions through Settings > Model after `just tsf deploy open <target>`. From a terminal, run `just tsf deploy cli <target> -m <id> auth login openai-codex --device` or `just tsf deploy cli <target> -m <id> auth login antigravity`. For Google, open the printed URL locally and paste the complete callback into the waiting terminal. Check the connection with `just tsf deploy cli <target> -m <id> auth status`.

## The application on the box

The factory installs itself. The codebase's own needs (its dependencies and build, a browser for screenshots, the application as a service the agent and you can open) go in `.tsf/sandbox-setup.sh`. `up` and `sync` run it on the box from the codebase root, after the factory installs and before the service restarts, with Node 24 and just on PATH and passwordless sudo on exe.dev. Keep it idempotent: it runs on every sync. The template ships none.

```bash
#!/usr/bin/env bash
set -euo pipefail
just app install
just app build
```

On exe.dev, an application port between 3000 and 9999 answers at `https://<vm>.exe.xyz:<port>/` behind your login when it listens on `0.0.0.0`.

The application as a service on Linux (exe.dev): a systemd unit that reads the codebase's `.env` and listens on `0.0.0.0` on the box only, so your laptop's copy keeps its own host.

```bash
if [ "$(uname -s)" = Linux ]; then
  sudo -n tee /etc/systemd/system/app.service >/dev/null <<UNIT
[Unit]
Description=The application
After=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$PWD
EnvironmentFile=$PWD/.env
Environment=APP_HOST=0.0.0.0
ExecStart=$(command -v just) app start
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
  sudo -n systemctl daemon-reload && sudo -n systemctl enable app >/dev/null 2>&1 && sudo -n systemctl restart app
  echo "service app $(systemctl is-active app)"
fi
```

## Security

- exe.dev serves the factory only behind your exe.dev login (private share), and the factory still requires its token. `deploy open` reads the token over ssh and never prints it.
- ssh boxes serve on `127.0.0.1` only; reach them through the tunnel.
- Use a read-only git user for `TSF_DEPLOY_GIT_URL`. `deploy remove` deletes the box's credential file. Revoking or rotating the token itself happens on the git host.
- The agent has `bash` in the device's copy of your codebase. Treat the device like a CI runner: no production credentials unless the mission needs them.

## Notes

- Several factories on one box: give each its own port, `TSF_DEPLOY_PORT=4920 just tsf deploy up <target>`.
- Deleting an exe.dev VM is manual on purpose: `ssh exe.dev rm <vm-name>`.
- A Mac runs the service only while its user is logged in (launchd agent): enable auto-login and keep it awake for 24/7 work.
