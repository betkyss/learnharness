// Upstream Sync: daily check of amosblomqvist/learnharness:main against main-fork.
// Quiet days cost $0 (plain git fetch + rev-list in code). When new upstream commits appear, probes conflicts in memory
// with git merge-tree, opens a Kanban ticket, and hands off to the factory agent to merge in a worktree, verify, and
// auto-deploy to MacBook — or pause with numbered developer questions when conflicts or ambiguities need a human call.
import { execFileSync } from "node:child_process";
import { UPSTREAM_TICKET_PREFIX } from "@tsf/shared";
import { defineJob } from "#jobs";

interface UpstreamCommit {
  sha: string;
  short: string;
  subject: string;
}

function runGit(cwd: string, args: string[], timeout = 60_000): { ok: boolean; stdout: string; stderr: string; code: number } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: stdout.trim(), stderr: "", code: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout.trim() : Buffer.isBuffer(e.stdout) ? e.stdout.toString("utf8").trim() : "",
      stderr: typeof e.stderr === "string" ? e.stderr.trim() : Buffer.isBuffer(e.stderr) ? e.stderr.toString("utf8").trim() : (e.message ?? ""),
      code: typeof e.status === "number" ? e.status : 1,
    };
  }
}

function gitOrThrow(cwd: string, args: string[], timeout = 60_000): string {
  const res = runGit(cwd, args, timeout);
  if (!res.ok) throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout || "unknown error").slice(0, 800)}`);
  return res.stdout;
}

function ensureUpstreamRemote(cwd: string, remote: string, url: string): void {
  const current = runGit(cwd, ["remote", "get-url", remote]);
  if (!current.ok) {
    gitOrThrow(cwd, ["remote", "add", remote, url]);
  } else if (current.stdout !== url) {
    gitOrThrow(cwd, ["remote", "set-url", remote, url]);
  }
  runGit(cwd, ["remote", "set-url", "--push", remote, "no_push"]);
}

function parseCommits(raw: string): UpstreamCommit[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha, short, ...rest] = line.split("\t");
      return { sha, short, subject: rest.join("\t").trim() };
    })
    .filter((c) => Boolean(c.sha && c.short));
}

function listLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export default defineJob({
  name: "Upstream Sync",
  description:
    "Checks amosblomqvist/learnharness:main daily at 08:00 MSK. Quiet days cost $0 (git fetch + rev-list in code). When new commits appear, creates a Kanban ticket, probes conflicts in memory, merges in a worktree keeping unique fork features and preferring upstream for duplicates, verifies and auto-deploys to MacBook (or pauses with developer questions on conflicts).",
  schedule: "0 8 * * *",
  async run(job) {
    const cfg = job.factory.settings.get().kanban;
    const baseBranch = cfg.baseBranch;
    const upstreamRemote = cfg.upstreamRemote;
    const upstreamUrl = cfg.upstreamUrl;
    const upstreamBranch = cfg.upstreamBranch;
    const upstreamRef = `${upstreamRemote}/${upstreamBranch}`;

    // 1. Free code step: fetch upstream and count new commits ahead of baseBranch.
    const fetched = await job.step(
      "fetch-upstream",
      () => {
        ensureUpstreamRemote(job.rootDir, upstreamRemote, upstreamUrl);
        gitOrThrow(job.rootDir, ["fetch", "--no-tags", upstreamRemote, upstreamBranch], 120_000);
        const baseSha = gitOrThrow(job.rootDir, ["rev-parse", baseBranch]);
        const upstreamSha = gitOrThrow(job.rootDir, ["rev-parse", upstreamRef]);
        const mergeBase = gitOrThrow(job.rootDir, ["merge-base", baseBranch, upstreamSha]);
        const logOut = gitOrThrow(job.rootDir, ["log", "--reverse", "--pretty=format:%H%x09%h%x09%s", `${baseBranch}..${upstreamSha}`]);
        const commits = parseCommits(logOut);
        return { baseSha, upstreamSha, upstreamShort: upstreamSha.slice(0, 7), mergeBase, commits };
      },
      {
        note: (r) =>
          r.commits.length
            ? `${r.commits.length} new commit(s) on ${upstreamRef} (${r.upstreamShort})`
            : `${baseBranch} is up to date with ${upstreamRef} (${r.upstreamShort})`,
      },
    );

    if (fetched.commits.length === 0) {
      return {
        status: "up_to_date",
        baseSha: fetched.baseSha,
        upstreamSha: fetched.upstreamSha,
        newCommits: 0,
        summary: `No new commits on ${upstreamRef} ahead of ${baseBranch}.`,
      };
    }

    // Cancelling a sync skips that revision only. A later upstream revision gets its own ticket.
    const desiredId = `${UPSTREAM_TICKET_PREFIX}${fetched.upstreamShort}`;
    const cancelled = (ticketId: string) => ({
      status: "cancelled", ticketId, upstreamSha: fetched.upstreamSha, newCommits: fetched.commits.length,
      summary: `Upstream sync ticket ${ticketId} was cancelled.`,
    });
    if (job.factory.tickets.get(desiredId)?.status === "cancelled") return cancelled(desiredId);

    // 2. Free code step: avoid duplicate tickets if an upstream-sync ticket is already active or waiting for answers.
    const active = await job.step(
      "check-active",
      () => {
        const existing = job.factory.tickets
          .list()
          .find((t) => t.id.startsWith(UPSTREAM_TICKET_PREFIX) && t.status !== "done" && t.status !== "pending_deploy" && t.status !== "cancelled");
        if (!existing) return { blocked: false as const };
        const full = job.factory.tickets.get(existing.id);
        const alreadyMentioned =
          full?.description.includes(fetched.upstreamSha) || full?.notes.some((n) => n.text.includes(fetched.upstreamShort));
        if (full && !alreadyMentioned) {
          job.factory.tickets.addNote(
            full.id,
            `Upstream ${upstreamRef} moved further to ${fetched.upstreamShort} (${fetched.commits.length} commit(s) ahead of ${baseBranch}).`,
            "system",
          );
        }
        const waiting = existing.status === "review" && existing.gateStatus === "pending";
        return { blocked: true as const, ticketId: existing.id, status: existing.status, waiting };
      },
      {
        note: (r) =>
          r.blocked
            ? r.waiting
              ? `Paused: ${r.ticketId} is waiting for developer answers in Waiting for Human`
              : `Skipped: ${r.ticketId} is already active (${r.status})`
            : "No active upstream-sync ticket blocking a new run",
      },
    );

    if (active.blocked) {
      return {
        status: active.waiting ? "waiting_for_developer" : "already_in_progress",
        ticketId: active.ticketId,
        upstreamSha: fetched.upstreamSha,
        newCommits: fetched.commits.length,
        summary: active.waiting
          ? `Upstream sync ticket ${active.ticketId} is still waiting for developer input in Waiting for Human.`
          : `Upstream sync ticket ${active.ticketId} is already in ${active.status}.`,
      };
    }

    // 3. Free code step: in-memory merge probe + overlap detection against fork-modified files.
    const probe = await job.step(
      "probe-merge",
      () => {
        const mt = runGit(job.rootDir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", baseBranch, fetched.upstreamSha], 120_000);
        const conflictFiles = mt.ok ? [] : listLines(mt.stdout).slice(1);
        const upstreamFiles = listLines(gitOrThrow(job.rootDir, ["diff", "--name-only", `${fetched.mergeBase}..${fetched.upstreamSha}`]));
        const forkFiles = new Set(listLines(gitOrThrow(job.rootDir, ["diff", "--name-only", `${fetched.mergeBase}..${baseBranch}`])));
        const overlapFiles = upstreamFiles.filter((f) => forkFiles.has(f));
        const depFilesChanged = upstreamFiles.some(
          (f) => f === "package.json" || f === "package-lock.json" || /^plugins\/[^/]+\/package(?:-lock)?\.json$/.test(f),
        );
        return {
          cleanMerge: mt.ok,
          conflictFiles: conflictFiles.slice(0, 80),
          upstreamFileCount: upstreamFiles.length,
          overlapFiles: overlapFiles.slice(0, 80),
          depFilesChanged,
        };
      },
      {
        note: (p) =>
          `${p.cleanMerge ? "Clean dry-run merge" : `${p.conflictFiles.length} conflict file(s)`}, ${p.overlapFiles.length} fork overlap(s), ${p.upstreamFileCount} file(s) changed`,
      },
    );

    // 4. Free code step: create the Kanban ticket capturing full upstream state.
    const ticket = await job.step(
      "create-ticket",
      () => {
        const commitLines = fetched.commits.slice(0, 40).map((c) => `- ${c.short} ${c.subject}`);
        if (fetched.commits.length > 40) commitLines.push(`- ...and ${fetched.commits.length - 40} more commits`);
        const description = [
          `Sync ${upstreamRef} (${fetched.upstreamSha}) into ${baseBranch} (${fetched.baseSha.slice(0, 7)}).`,
          "",
          `### Upstream commits (${fetched.commits.length})`,
          ...commitLines,
          "",
          "### Dry-run merge probe",
          `- Textual conflicts: ${probe.cleanMerge ? "none" : probe.conflictFiles.join(", ")}`,
          `- Files changed by both upstream and ${baseBranch}: ${probe.overlapFiles.length ? probe.overlapFiles.join(", ") : "none"}`,
          `- Dependencies or plugin lockfiles changed: ${probe.depFilesChanged ? "yes (run npm install && npm run plugins:setup in worktree)" : "no"}`,
          "",
          "### Merge policy",
          "- Keep all unique fork features intact.",
          "- Adopt all new upstream features and fixes.",
          "- If upstream added the same feature/fix that the fork had implemented separately, prefer upstream's implementation and remove the fork's duplicate.",
          "- If there are non-trivial conflicts or ambiguous design/UX overlap, stop and ask the developer via kanban_ask_questions.",
        ].join("\n");

        const existingSame = job.factory.tickets.get(desiredId);
        if (existingSame && existingSame.status !== "done") {
          job.factory.tickets.update(existingSame.id, { description, status: "plan", priority: "high" });
          return { id: existingSame.id, title: existingSame.title };
        }
        const created = job.factory.tickets.create({
          ...(existingSame ? {} : { id: desiredId }),
          title: `Upstream sync: ${fetched.commits.length} commit${fetched.commits.length === 1 ? "" : "s"} (${fetched.upstreamShort})`,
          description,
          status: "plan",
          priority: "high",
        });
        return { id: created.id, title: created.title };
      },
      { note: (t) => `Ticket ${t.id} ready in Plan` },
    );

    if (job.factory.tickets.get(ticket.id)?.status === "cancelled") return cancelled(ticket.id);

    // 5. Agent step: inspect, merge in isolated worktree, verify, and either auto-deploy or ask developer questions.
    const commitSummary = fetched.commits
      .slice(0, 30)
      .map((c) => `- ${c.short} ${c.subject}`)
      .join("\n");

    const reply = await job.agent(
      "run-sync",
      [
        "## Purpose",
        "",
        `Merge ${fetched.commits.length} new upstream commit(s) from \`${upstreamRef}\` (\`${fetched.upstreamSha}\`) into \`${baseBranch}\` via ticket \`${ticket.id}\`, verify everything inside an isolated worktree, and either auto-deploy to MacBook when clean or pause with clear developer questions on conflicts.`,
        "",
        "## Variables",
        "",
        `- \`TICKET\`: ${ticket.id}`,
        `- \`BASE\`: ${baseBranch}`,
        `- \`UPSTREAM_REF\`: ${upstreamRef}`,
        `- \`UPSTREAM_SHA\`: ${fetched.upstreamSha}`,
        `- \`MERGE_BASE\`: ${fetched.mergeBase}`,
        `- \`CLEAN_DRY_RUN\`: ${probe.cleanMerge ? "yes" : "no"}`,
        `- \`DEP_FILES_CHANGED\`: ${probe.depFilesChanged ? "yes" : "no"}`,
        "",
        "## Upstream Changes",
        "",
        commitSummary,
        "",
        probe.conflictFiles.length ? `Dry-run textual conflict files:\n${probe.conflictFiles.map((f) => `- ${f}`).join("\n")}` : "Dry-run textual conflict files: none.",
        "",
        probe.overlapFiles.length
          ? `Files touched by BOTH upstream and \`${baseBranch}\` since merge-base (inspect for semantic overlap or duplicate functionality):\n${probe.overlapFiles.map((f) => `- ${f}`).join("\n")}`
          : "Files touched by both upstream and fork: none.",
        "",
        "## Merge Rules",
        "",
        "1. **Preserve unique fork functionality**: keep all fork-only features and customizations intact.",
        "2. **Adopt all new upstream features and fixes**.",
        "3. **Duplicate functionality → upstream wins**: if upstream implemented the exact same feature or bug fix that the fork previously added, choose upstream's implementation and cleanly remove the fork's redundant implementation, workarounds, and obsolete tests.",
        "4. **Never guess on ambiguity**: if there is a non-trivial conflict, competing UX/architecture choice, or uncertainty about whether to keep vs replace a fork feature, STOP and ask the developer with `kanban_ask_questions`.",
        "5. **Never show calendar dates** anywhere in notes, questions, or summaries.",
        "6. For every question option, set `origin` to `upstream` if it mostly adopts incoming logic or `fork` if it mostly keeps our implementation. Omit it for independent, evenly mixed, uncertain or procedural choices. The interface adds the badges.",
        "",
        "## Workflow",
        "",
        `1. Focus \`TICKET\` with \`tsf_ui\` and save a concise subtask plan via \`kanban_tickets\` (\`action: "set_plan"\`).`,
        `2. Inspect the upstream commits and any overlapping fork files (use read-only \`git show\` / \`git log\` or a subagent for large diffs) to determine whether any fork feature is duplicated by upstream or has an ambiguous conflict.`,
        `3. Create the isolated worktree with \`kanban_worktree\` (\`action: "create"\`, \`ticket_id: "${ticket.id}"\`) and move \`TICKET\` to \`in_progress\`.`,
        `4. Inside \`.worktrees/${ticket.id}\`, merge \`UPSTREAM_SHA\` using \`cd .worktrees/${ticket.id} && git merge --no-commit --no-ff ${fetched.upstreamSha}\`.`,
        "5. Evaluate the result:",
        "   - **If there are ambiguous conflicts or design/UX questions that require the developer's decision**:",
        `     - Abort any unresolved merge state (\`cd .worktrees/${ticket.id} && git merge --abort\`) so the worktree stays clean.`,
        "     - Add a clear Russian breakdown note on the ticket listing conflicted/overlapping files and concrete options.",
        "     - Call `kanban_ask_questions` with structured `summary` and `questions` in Russian (each question with a clear `prompt` and 2-6 concrete `options`; do not add an 'Other' option since the UI and Telegram bot provide Custom answer automatically) and stop immediately without merging.",
        "   - **If the merge is clean or every conflict/duplicate resolution is 100% unambiguous under the Merge Rules**:",
        `     - Finish conflict resolution and remove any fork duplicate replaced by upstream inside \`.worktrees/${ticket.id}\`.`,
        "     - If `DEP_FILES_CHANGED` is `yes`, run `npm install` and `npm run plugins:setup` inside the worktree.",
        "     - Run full verification inside the worktree: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`.",
        "     - If any check fails and cannot be fixed cleanly without guessing, record the exact failure, keep the worktree clean, and call `kanban_ask_questions` with structured options.",
        "     - When all checks are green: commit cleanly inside the worktree, check off subtasks, add a concise verification note, and call `kanban_upstream_auto_deploy` with `ticket_id`, `upstream_commit: UPSTREAM_SHA`, and a concise Russian `summary` of upstream changes merged (plus any retired fork duplicates).",
        "",
        "## Definition Of Done",
        "",
        "- Finish when the ticket is deployed, pending deploy, waiting for answers, or waiting for the engineer to confirm a local commit. If auto-deploy paused for local changes, leave that request intact and stop. The factory resumes after confirmation.",
        "- Reply in one or two concise sentences summarizing the outcome.",
      ].join("\n"),
    );

    return {
      status: "handled",
      ticketId: ticket.id,
      upstreamSha: fetched.upstreamSha,
      newCommits: fetched.commits.length,
      cleanDryRun: probe.cleanMerge,
      cost: reply.cost,
      summary: reply.text,
    };
  },
});
