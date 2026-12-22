import { randomBytes } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { LocalCommitRequest } from "@tsf/shared";
import { TicketError } from "./tickets.ts";
import { blockingFiles, git, gitHead, gitOutput, LIVE_SETTINGS, TRACKED_PATHS, verifyMergeSource, type MergePinnedOptions } from "./worktree.ts";

export async function localCommitDiff(root: string, request: LocalCommitRequest): Promise<string> {
  return gitOutput(root, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--binary", request.base, request.tree, "--"]);
}

async function describe(root: string, base: string, tree: string) {
  const numstat = await gitOutput(root, ["diff", "--numstat", "-z", "--no-renames", base, tree, "--"]);
  let added = 0;
  let removed = 0;
  const files = numstat.split("\0").filter(Boolean).map((line) => {
    const [plus, minus, ...path] = line.split("\t");
    added += Number(plus) || 0;
    removed += Number(minus) || 0;
    return path.join("\t");
  });
  const names = files.map((path) => basename(path).replace(/[\x00-\x1f]/g, " "));
  const source = names.filter((_, i) => !/(^|\/)(__tests__|tests?)\/|\.(test|spec)\./i.test(files[i]));
  const labels = source.length ? source : names;
  const more = labels.length > 3 ? ` and ${labels.length - 3} more` : "";
  const tests = source.length && source.length < files.length ? " and related tests" : "";
  return {
    files,
    summary: `Изменено файлов — ${files.length}. Строк добавлено ${added}, удалено ${removed}.`,
    message: `Update ${labels.slice(0, 3).join(", ").slice(0, 100)}${more}${tests}`,
  };
}

type SnapshotResult = { request: LocalCommitRequest } | { commit: string };

/** A private copy of the real index includes staged additions/deletions and leaves untracked files alone.
 * On confirmation the copy doubles as Git's exclusive index lock. Only the exact previewed tree can be published. */
export async function prepareLocalCommit(
  root: string,
  opts: MergePinnedOptions,
  upstreamCommit?: string,
  approval?: { request: LocalCommitRequest; assertCurrent: () => void },
): Promise<SnapshotResult> {
  const gitDir = await git(root, ["rev-parse", "--absolute-git-dir"]);
  if (["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge"].some((name) => existsSync(join(gitDir, name)))) {
    throw new TicketError("Finish the current Git operation in the main checkout before committing.");
  }
  const base = await gitHead(root);
  const index = join(gitDir, "index");
  const key = randomBytes(9).toString("base64url");
  const copy = approval ? index + ".lock" : index + ".tsf-" + key;
  const run = async (...args: string[]) => (await gitOutput(root, args, copy)).trim();
  await copyFile(index, copy, constants.COPYFILE_EXCL);
  let installed = false;
  try {
    const blocking = await blockingFiles(root);
    if (!blocking.length) throw new TicketError("Блокирующих правок больше нет. Повторите слияние в тикете.");
    const stagedSettings = await run("diff", "--cached", "--name-only", "--", ...LIVE_SETTINGS);
    const original = stagedSettings ? await run("write-tree") : undefined;
    if (original) await run("reset", "-q", base, "--", ...LIVE_SETTINGS);
    const indexTree = await run("write-tree");
    await run("add", "-u", ...TRACKED_PATHS);
    const tree = await run("write-tree");
    const details = await describe(root, base, tree);
    const included = new Set(details.files);
    if (blocking.some((path) => !included.has(path)) || await run("diff", "--name-only", ...TRACKED_PATHS)) {
      throw new TicketError("Часть правок нельзя включить в итоговый коммит. Проверьте индекс и рабочие файлы.");
    }
    const request: LocalCommitRequest = {
      key, status: "pending", branch: opts.baseBranch, pushOnMerge: opts.pushOnMerge, base, tree, indexTree, ticketCommit: opts.expectedCommit,
      ...(upstreamCommit ? { upstreamCommit } : {}),
      ...details,
    };
    if (!approval) return { request };
    const accepted = approval.request;
    if (accepted.tree !== tree || accepted.indexTree !== indexTree || accepted.base !== base || accepted.pushOnMerge !== opts.pushOnMerge) {
      return { request };
    }

    // Keep any staged settings in the user's index, outside the tree being committed.
    if (original) await run("reset", "-q", original, "--", ...LIVE_SETTINGS);
    const commit = await run("commit-tree", tree, "-p", base, "-m", accepted.message);
    await verifyMergeSource(root, opts);
    approval.assertCurrent();
    await git(root, ["update-ref", "-m", "commit: " + accepted.message, "refs/heads/" + opts.baseBranch, commit, base]);
    await rename(copy, index);
    installed = true;
    return { commit };
  } finally {
    if (!installed) await rm(copy, { force: true });
  }
}
