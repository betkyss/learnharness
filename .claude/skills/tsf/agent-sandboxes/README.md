# Agent sandboxes

## Purpose

A laptop sleeps. A factory that works around the clock runs on an agent sandbox: an always-on machine that holds the whole codebase, runs the factory as a service, and gives the agent a shell to work in. This folder holds one doc per sandbox provider: the account, the machine and its URL. `just tsf deploy` does the deploying, the same way on every provider: [deploy.md](../cookbooks/deploy.md).

## Providers

| Provider | Target | Read |
|---|---|---|
| exe.dev (default) | `exe:<vm-name>` | [exe-dev.md](exe-dev.md) |
| Any Mac or Linux box over ssh | `user@host` | [deploy.md](../cookbooks/deploy.md): the factory serves on `127.0.0.1`, reached through a tunnel |

Use exe.dev unless the engineer names another machine.

## What a sandbox needs

- ssh with your key and no prompts (deploy runs ssh in batch mode).
- Linux with passwordless `sudo` (systemd units, packages), or a Mac with a logged-in user (launchd).
- Outbound HTTPS (OpenRouter, npm, your git host) and a persistent disk.
- Room for the work. A factory that builds a web app and takes browser screenshots fits in 2 CPUs and 4 GB.

## Rules

1. Touch only the sandbox this factory deploys to. Never change, pause or delete other machines on the same account.
2. The sandbox gets the factory's keys and the ones named in `TSF_DEPLOY_ENV_KEYS`, nothing else. No production credentials unless the mission needs them.
3. Never print the token or a key. `just tsf deploy open <target>` signs a browser in.
4. Deleting a sandbox deletes its disk: the board, the conversation and commits the agent made there. Bring the commits home first (`just tsf deploy pull <target>`), push them, and ask the engineer.
