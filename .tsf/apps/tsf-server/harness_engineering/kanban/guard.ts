// Guard hook for the kanban extension: keeps all code mutations inside .worktrees/<ticket-id> and reserves merge/push
// to the commit-pinned kanban_merge_deploy tool after engineer approval. Read-only commands pass freely.
import { isAbsolute, relative, resolve } from "node:path";

const WORKTREE_PREFIX = ".worktrees/";
const FORBIDDEN_FILES = [/(^|\/)\.env($|\.)/i, /(^|\/)chatgpt-credentials\.json$/i, /(^|\/)\.tsf(\/|$)/];

function worktreeTicket(targetPath: string, rootDir: string): string | undefined {
  const abs = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootDir, targetPath);
  const rel = relative(rootDir, abs).replaceAll("\\", "/");
  if (!rel.startsWith(WORKTREE_PREFIX)) return;
  // Require at least .worktrees/<ticket-id>/<something> (or the worktree folder itself).
  const rest = rel.slice(WORKTREE_PREFIX.length);
  return /^([a-z0-9][a-z0-9-]*)(\/|$)/.exec(rest)?.[1];
}

function touchesForbiddenFile(targetPath: string, rootDir: string): boolean {
  const abs = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootDir, targetPath);
  const rel = relative(rootDir, abs).replaceAll("\\", "/");
  return FORBIDDEN_FILES.some((re) => re.test(rel) || re.test(abs));
}

function bashWorktreeTicket(command: string, rootDir: string): string | undefined {
  const trimmed = command.trim();
  const escapedRoot = rootDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cd = new RegExp(`^cd\\s+["']?(?:${escapedRoot}/)?\\.worktrees/([a-z0-9][a-z0-9-]*)(?:/[^\\s"';&|]*)?["']?\\s*(?:&&|;)`);
  return cd.exec(trimmed)?.[1] ?? /^git\s+-C\s+["']?(?:[^"'\s]*\/)?\.worktrees\/([a-z0-9][a-z0-9-]*)/.exec(trimmed)?.[1];
}

/** Strip harmless fd redirects (2>&1, >/dev/null, 2>/dev/null, 1>&2) before checking for file output redirects. */
function hasFileWriteRedirect(command: string): boolean {
  const stripped = command
    .replace(/\b[0-2]?>&[0-2]\b/g, "")
    .replace(/\b[0-2]?>>?\s*\/dev\/null\b/g, "")
    .replace(/"[^"]*"|'[^']*'/g, "");
  return /(?:^|[^0-9])>>?(?!&)/.test(stripped);
}

export function checkKanbanGuard(toolName: string, args: Record<string, unknown>, rootDir: string, cancelled?: (id: string) => boolean): string | undefined {
  const stop = "kanban guard: this ticket was cancelled. Stop work and preserve the worktree.";
  if (toolName === "write" || toolName === "edit") {
    const rawPath = String(args.path ?? args.file_path ?? args.filePath ?? "").trim();
    if (!rawPath) return undefined;
    if (touchesForbiddenFile(rawPath, rootDir)) {
      return "kanban guard: editing .env, chatgpt-credentials.json or .tsf/ is blocked. For a required factory code change, use kanban_ask_command in the ticket worktree. Never include secrets.";
    }
    const id = worktreeTicket(rawPath, rootDir);
    if (!id) {
      return `kanban guard: ${toolName} is only allowed inside .worktrees/<ticket-id>. Create a worktree with kanban_worktree first.`;
    }
    if (cancelled?.(id)) return stop;
    return undefined;
  }

  if (toolName !== "bash") return undefined;
  const command = String(args.command ?? "");
  if (!command.trim()) return undefined;

  if (/learning-decision|learning-reports\/|learning(?:Ticket|GroupArchive|Clear)\b|\blearningDecision\b/.test(command) ||
      /\bcronRun\b|\bcron\s+run\b|\/v1\/cron\/[^\s/]+\/run\b/.test(command) ||
      (/analyze-learning-friction/.test(command) && /\bjobRun\b|\bjobs\s+run\b|\/v1\/jobs\/[^\s/]+\/run\b/.test(command))) {
    return "kanban guard: use jobs_run or tsf_cron for runs. Only the engineer may answer a learning ticket.";
  }

  if (/\/v1\/tickets\/[^\s/]+\/command\/|\bticketCommand\b/.test(command)) {
    return "kanban guard: only the engineer can answer a command request in the ticket or Telegram.";
  }

  if (/\bgit\s+(?:-C\s+\S+\s+)?push\b/.test(command)) {
    return "kanban guard: git push is blocked from bash. Request engineer approval with kanban_ask_approval and use kanban_merge_deploy after Approve.";
  }

  if (/\b(pkill|killall)\b/.test(command)) {
    return "kanban guard: pkill/killall is blocked. Track the exact PID you started and kill only that PID.";
  }

  // Block mutating .tsf/, .env, or chatgpt-credentials.json from bash.
  const touchesSensitive = /(?:^|[\s/"'])(?:\.env|chatgpt-credentials\.json|\.tsf\/)/.test(command);
  const looksMutating =
    hasFileWriteRedirect(command) ||
    /\b(rm|mv|cp|chmod|chown|touch|truncate|tee|sed\s+-i|perl\s+-i)\b/.test(command);
  if (touchesSensitive && looksMutating) {
    return "kanban guard: modifying .env, chatgpt-credentials.json or .tsf/ is blocked from bash. For required factory code changes, use kanban_ask_command without secrets.";
  }

  const id = bashWorktreeTicket(command, rootDir);
  if (id) {
    if (cancelled?.(id)) return stop;
    if (/\bgit\s+(?:-C\s+\S+\s+)?(?:checkout|switch)\s+(?:main-fork|main)\b/.test(command)) {
      return "kanban guard: do not switch branches to main-fork inside a worktree.";
    }
    return undefined;
  }

  // Outside a worktree: allow read-only commands, block git mutations, installs, and file writes in the main checkout.
  if (
    /\bgit\s+(?:-C\s+\S+\s+)?(add|commit|merge|rebase|cherry-pick|checkout|switch|reset|clean|stash|revert|pull|am|tag|worktree\s+(?:add|remove)|branch\s+-[dDmM])\b/.test(
      command,
    )
  ) {
    return "kanban guard: git mutations in the main checkout are blocked. Use kanban_worktree, work inside .worktrees/<ticket-id>, and merge only via kanban_merge_deploy after approval.";
  }

  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|remove|uninstall|update)\b/.test(command)) {
    return "kanban guard: installing packages in the main checkout is blocked. Run installs inside cd .worktrees/<ticket-id> && ...";
  }

  if (looksMutating) {
    // Allow writing temp logs or PID files under /tmp only.
    const onlyTmpWrite = /\/tmp\//.test(command) && !/\b(?:rm|mv|cp)\s+.*(?:app|src|lib|components|electron|scripts|tests|package\.json)/.test(command);
    if (!onlyTmpWrite) {
      return "kanban guard: mutating files in the main checkout is blocked. Scope edits and commands inside cd .worktrees/<ticket-id> && ...";
    }
  }

  return undefined;
}
