// Git worktree and commit-pinned merge helpers for Kanban tickets. Keeps the factory's main checkout on baseBranch
// while every ticket works in .worktrees/<ticket-id> on branch tsf/<ticket-id>.
import { execFile } from "node:child_process";
import { constants, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { copyFile, rename, rm } from "node:fs/promises";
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

export async function gitOutput(cwd: string, args: string[], indexFile?: string, timeout = 60_000): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd, timeout, maxBuffer: 64 * 1024 * 1024,
      env: indexFile ? { ...process.env, GIT_INDEX_FILE: indexFile } : undefined,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || "git command failed").trim();
    throw new TicketError(`git ${args[0] ?? ""} failed: ${detail.slice(0, 800)}`);
  }
}

export async function git(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  return (await gitOutput(cwd, args, undefined, timeout)).trim();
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

export class LocalChangesError extends TicketError {
  constructor(files: string[]) {
    super(`Main checkout has uncommitted changes that block merge:\n${files.slice(0, 10).join("\n")}`);
  }
}

export async function verifyMergeSource(rootDir: string, opts: MergePinnedOptions): Promise<void> {
  assertTicketId(opts.ticketId);
  const branch = branchName(opts.ticketId);
  const currentBranch = await git(rootDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (currentBranch !== opts.baseBranch) {
    throw new TicketError(`Main checkout is on "${currentBranch}", expected "${opts.baseBranch}". Switch it back before merging.`);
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
  if (wtInfo.exists && wtInfo.head !== actualCommit) throw new TicketError("The ticket worktree changed. Verify it again before merging.");
}

export const LIVE_SETTINGS = [".tsf/settings.json", ...["lead", "developer", "analyst"].map(id => `.tsf/members/${id}/settings.json`)];
export const TRACKED_PATHS = ["--", ".", ...LIVE_SETTINGS.map(file => ":(exclude)" + file)];

export async function blockingFiles(rootDir: string): Promise<string[]> {
  const paths = ["--name-only", "--no-renames", "-z", ...TRACKED_PATHS];
  const staged = await gitOutput(rootDir, ["diff", "--cached", ...paths]);
  const unstaged = await gitOutput(rootDir, ["diff", ...paths]);
  return [...new Set((staged + unstaged).split("\0").filter(Boolean))];
}

// A staged settings edit also has to stay out of the merge commit. Give Git a clean index
// for the merge, then put the user's original settings entry back alongside the merged files.
async function mergeWithLocalSettings(root: string, commit: string, message: string): Promise<void> {
  if (await git(root, ["diff", "--name-only", "HEAD..." + commit, "--", ...LIVE_SETTINGS]))
    throw new TicketError("The ticket changes live TSF settings. Resolve the settings edit separately.");
  const staged = await git(root, ["diff", "--cached", "--name-only", "--", ...LIVE_SETTINGS]);
  const index = join(await git(root, ["rev-parse", "--absolute-git-dir"]), "index");
  const lock = staged ? index + ".lock" : undefined;
  const run = (...args: string[]) => gitOutput(root, args, lock);
  if (lock) await copyFile(index, lock, constants.COPYFILE_EXCL);
  let installed = false;
  try {
    let original: string | undefined;
    if (lock) {
      original = (await run("write-tree")).trim();
      await run("reset", "-q", "HEAD", "--", ...LIVE_SETTINGS);
    }
    try {
      await run("merge", "--no-ff", "--no-autostash", commit, "-m", message);
    } catch (error) {
      await run("merge", "--abort").catch(() => {});
      throw error;
    }
    if (lock && original) {
      await run("reset", "-q", original, "--", ...LIVE_SETTINGS);
      await rename(lock, index);
      installed = true;
    }
  } finally {
    if (lock && !installed) await rm(lock, { force: true });
  }
}

export async function mergePinnedCommit(rootDir: string, opts: MergePinnedOptions): Promise<MergePinnedResult> {
  await verifyMergeSource(rootDir, opts);
  const blocking = await blockingFiles(rootDir);
  if (blocking.length) throw new LocalChangesError(blocking);
  const branch = branchName(opts.ticketId);
  const actualCommit = opts.expectedCommit;

  const msg = `Merge ticket ${opts.ticketId}: ${opts.ticketTitle.replaceAll("\n", " ").slice(0, 80)}`;
  try {
    await mergeWithLocalSettings(rootDir, actualCommit, msg);
  } catch (err) {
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
