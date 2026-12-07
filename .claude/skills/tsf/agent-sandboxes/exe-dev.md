# exe.dev

## Purpose

The default sandbox provider. exe.dev runs persistent Linux VMs that you reach over ssh, each with an HTTPS URL behind your exe.dev login. The deploy target is `exe:<vm-name>`, and the VM's host is `<vm-name>.exe.xyz`.

## The machine

| | |
|---|---|
| Image | `boldsoftware/exeuntu`: Ubuntu 24.04, user `exedev` with passwordless sudo, git, curl, rsync, python3 |
| Not on the image | Node, just, zsh, a browser. `deploy up` installs Node 24 (nvm) and just; `.tsf/sandbox-setup.sh` adds what the application needs. Recipes must run in bash. |
| Size | Set CPUs, memory and disk when you create it; grow later with `resize` |
| URL | `https://<vm>.exe.xyz` proxies one port, the factory's (`deploy up` sets it). Ports 3000 to 9999 answer at `https://<vm>.exe.xyz:<port>/`. Both are private to your exe.dev login, and a server must listen on `0.0.0.0` to be reached. |
| Billing | Your plan's capacity, shared by all your VMs: `ssh exe.dev billing plan`, `ssh exe.dev billing usage` |

## Set up once

```bash
ssh exe.dev whoami      # your account and ssh keys; sign up at https://exe.dev first
```

When ssh offers the wrong key, pin yours in `~/.ssh/config`:

```
Host exe.dev *.exe.xyz
  IdentitiesOnly yes
  IdentityFile ~/.ssh/<your exe.dev key>
```

## Deploy a factory

1. Pick a name. It becomes the URL, so it must be free on the account: `ssh exe.dev ls`.
2. Create the VM at the size the work needs. `deploy up` creates a default one when the name is free, so this step is for size and a comment:
   ```bash
   ssh exe.dev "new --name=<vm> --cpu=2 --memory=4GB --no-email --comment='<codebase> factory'"
   ```
   Quote the whole command. ssh joins its arguments with spaces, so an unquoted `--comment=two words` fails.
3. `just tsf deploy up exe:<vm>`, then `just tsf deploy open exe:<vm>`.

## Commands

Each runs as `ssh exe.dev <command>`, and `ssh exe.dev help <command>` explains one.

| Do | Command |
|---|---|
| List VMs | `ls`, `ls --json` |
| Create | `new --name=<vm> --cpu=2 --memory=4GB --disk=20GB --comment='...' --no-email` |
| See or set the proxied port | `share show <vm>`, `share port <vm> <port>` |
| Let one person in, or anyone with a link | `share add <vm> <email>`, `share add-link <vm>` |
| Public, without a login | `share set-public <vm>`, back with `share set-private <vm>`. Keep a factory private: its UI drives an agent with a shell. |
| Restart the machine | `restart <vm>` |
| Pause and resume (RAM to disk, frees CPU and memory) | `pause <vm>`, `resume <vm>` |
| Grow | `resize <vm> --cpu=4 --memory=8GB --disk=40GB` (disk only grows) |
| Copy the whole VM | `cp <vm> <new-name>` |
| Delete it, disk included, with no undo | `rm <vm>` |

## Notes

- Services come back after `restart` and `resume`: `deploy up` installs the factory's systemd unit, and `.tsf/sandbox-setup.sh` can install units for the application.
- A paused VM runs no cron. Pause a factory only when it should stop working.
- The image also runs Shelley, exe.dev's own agent, at `https://<vm>.shelley.exe.xyz`. The factory does not use it.
