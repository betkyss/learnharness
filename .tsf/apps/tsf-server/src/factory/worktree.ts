// Git worktree and commit-pinned merge helpers for Kanban tickets. Keeps the factory's main checkout on baseBranch
// while every ticket works in .worktrees/<ticket-id> on branch tsf/<ticket-id>.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { TicketError } from "./tickets.ts";

const execFileAsync = promisify(execFile);

export const WORKTREES_DIR = ".worktrees";
const TICKET_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function assertTicketId(ticketId: string): void {
  if (!TICKET_ID.test(ticketId)) throw new TicketError(`Invalid ticket id "${ticketId}".`);
}

export function worktreePath(rootDir: string, ticketId: string): string {
  assertTicketId(ticketId);
  return join(rootDir, WORKTREES_DIR, ticketId);
}

export function branchName(ticketId: string): string {
  assertTicketId(ticketId);
  return `tsf/${ticketId}`;
}

export async function git(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024 });
    return stdout.trim();
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || "git command failed").trim();
    throw new TicketError(`git ${args[0] ?? ""} failed: ${detail.slice(0, 800)}`);
  }
}

export async function gitHead(rootDir: string): Promise<string> {
  return git(rootDir, ["rev-parse", "HEAD"]);
}

export interface WorktreeInfo {
  exists: boolean;
  path: string;
  branch: string;
  head?: string;
  clean: boolean;
  statusShort: string;
}

export async function worktreeStatus(rootDir: string, ticketId: string): Promise<WorktreeInfo> {
  const path = worktreePath(rootDir, ticketId);
  const branch = branchName(ticketId);
  if (!existsSync(path)) return { exists: false, path, branch, clean: true, statusShort: "" };
  const head = await git(path, ["rev-parse", "HEAD"]);
  const statusShort = await git(path, ["status", "--short"]);
  return { exists: true, path, branch, head, clean: statusShort.length === 0, statusShort };
}

async function seedNodeModules(rootDir: string, wtPath: string): Promise<void> {
  const src = join(rootDir, "node_modules");
  const dst = join(wtPath, "node_modules");
  if (!existsSync(src) || existsSync(dst)) return;
  try {
    // Instant zero-copy APFS clone on macOS keeps realpaths inside the worktree for Next.js/Turbopack.
    await execFileAsync("cp", ["-cR", src, dst], { timeout: 120_000 });
  } catch {
    try {
      symlinkSync(src, dst, "dir");
    } catch {
      // Non-fatal: the agent can still install dependencies inside the worktree if needed.
    }
  }
}

export async function createWorktree(rootDir: string, baseBranch: string, ticketId: string): Promise<WorktreeInfo> {
  const wt = worktreePath(rootDir, ticketId);
  const branch = branchName(ticketId);
  if (existsSync(wt)) return worktreeStatus(rootDir, ticketId);

  await git(rootDir, ["rev-parse", "--verify", baseBranch]);
  mkdirSync(join(rootDir, WORKTREES_DIR), { recursive: true });

  let branchExists = false;
  try {
    await git(rootDir, ["rev-parse", "--verify", `refs/heads/${branch}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  if (branchExists) await git(rootDir, ["worktree", "add", wt, branch]);
  else await git(rootDir, ["worktree", "add", "-b", branch, wt, baseBranch]);

  await seedNodeModules(rootDir, wt);
  return worktreeStatus(rootDir, ticketId);
}

export async function worktreeDiff(rootDir: string, baseBranch: string, ticketId: string): Promise<{ stat: string; diff: string }> {
  const wt = worktreePath(rootDir, ticketId);
  if (!existsSync(wt)) throw new TicketError(`No worktree for ticket "${ticketId}".`);
  const stat = await git(wt, ["diff", "--stat", `${baseBranch}...HEAD`]);
  const full = await git(wt, ["diff", `${baseBranch}...HEAD`]);
  return { stat, diff: full.length > 16_000 ? `${full.slice(0, 16_000)}\n... (truncated)` : full };
}

export async function removeWorktree(rootDir: string, ticketId: string, force = false): Promise<void> {
  const wt = worktreePath(rootDir, ticketId);
  const branch = branchName(ticketId);
  if (existsSync(wt)) {
    await git(rootDir, ["worktree", "remove", ...(force ? ["--force"] : []), wt]);
  }
  await git(rootDir, ["worktree", "prune"]).catch(() => {});
  try {
    await git(rootDir, ["branch", force ? "-D" : "-d", branch]);
  } catch {
    // Branch may already be gone or unmerged when force=false.
  }
}

export interface MergePinnedOptions {
  baseBranch: string;
  remote: string;
  pushOnMerge: boolean;
  ticketId: string;
  ticketTitle: string;
  expectedCommit: string;
}

export interface MergePinnedResult {
  mergedCommit: string;
  pushed: boolean;
  pushError?: string;
}

export async function mergePinnedCommit(rootDir: string, opts: MergePinnedOptions): Promise<MergePinnedResult> {
  assertTicketId(opts.ticketId);
  const branch = branchName(opts.ticketId);
  const currentBranch = await git(rootDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (currentBranch !== opts.baseBranch) {
    throw new TicketError(`Main checkout is on "${currentBranch}", expected "${opts.baseBranch}". Switch it back before merging.`);
  }

  // Ensure no dirty tracked changes in the main checkout (live .tsf/settings.json edits and untracked files are allowed).
  const unstaged = await git(rootDir, ["diff", "--name-only"]);
  const staged = await git(rootDir, ["diff", "--cached", "--name-only"]);
  const blocking = [...new Set([...unstaged.split("\n"), ...staged.split("\n")])]
    .map((f) => f.trim())
    .filter(Boolean)
    .filter((f) => f !== ".tsf/settings.json");
  if (blocking.length) {
    throw new TicketError(`Main checkout has uncommitted changes that block merge:\n${blocking.slice(0, 10).join("\n")}`);
  }

  // Commit pinning: refuse if the ticket's branch moved since the engineer approved.
  const actualCommit = await git(rootDir, ["rev-parse", `refs/heads/${branch}`]);
  if (actualCommit.toLowerCase() !== opts.expectedCommit.toLowerCase()) {
    throw new TicketError(
      `Branch ${branch} moved from approved commit ${opts.expectedCommit.slice(0, 9)} to ${actualCommit.slice(0, 9)}. Request approval again before merging.`,
    );
  }

  // Ensure the worktree itself is clean before merging.
  const wtInfo = await worktreeStatus(rootDir, opts.ticketId);
  if (wtInfo.exists && !wtInfo.clean) {
    throw new TicketError(`Worktree ${wtInfo.path} has uncommitted changes. Commit or clean them, then ask for approval again.`);
  }

  const msg = `Merge ticket ${opts.ticketId}: ${opts.ticketTitle.replaceAll("\n", " ").slice(0, 80)}`;
  try {
    await git(rootDir, ["merge", "--no-ff", actualCommit, "-m", msg]);
  } catch (err) {
    await git(rootDir, ["merge", "--abort"]).catch(() => {});
    throw new TicketError(`Merge conflict merging ${branch} into ${opts.baseBranch}. Rebase or merge ${opts.baseBranch} inside the worktree, re-verify, and ask for approval again. Details: ${(err as Error).message}`);
  }

  const mergedCommit = await git(rootDir, ["rev-parse", "HEAD"]);
  await removeWorktree(rootDir, opts.ticketId, true).catch(() => {});

  let pushed = false;
  let pushError: string | undefined;
  if (opts.pushOnMerge) {
    try {
      await git(rootDir, ["push", opts.remote, opts.baseBranch], 120_000);
      pushed = true;
    } catch (err) {
      pushError = (err as Error).message;
    }
  }
  return { mergedCommit, pushed, ...(pushError ? { pushError } : {}) };
}
