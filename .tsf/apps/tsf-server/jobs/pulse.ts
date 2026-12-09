// Pulse: lesson 1's Codebase Pulse cron prompt, rebuilt as a durable job. Code reads what changed (free), the classifier
// model decides whether any of it matters (a fraction of a cent), and the agent updates the Pulse page only when it
// does. Same page, a fraction of the cost: most runs end after two cheap steps.
import { execSync } from "node:child_process";
import { ago } from "@tsf/shared";
import { defineJob } from "#jobs";

const git = (args: string, cwd: string) => {
  try {
    return execSync(`git ${args}`, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

export default defineJob({
  name: "Pulse",
  description:
    "Keeps the Pulse page current with the codebase changes that matter. Code reads git, the classifier model decides whether anything matters, and the agent writes only when it does. A quiet run costs a fraction of a cent.",
  schedule: "*/30 * * * *",
  async run(job) {
    const since = new Date(job.lastDoneAt ?? Date.now() - 24 * 3600_000).toISOString();

    // 1. Code: what changed since the last run that finished. Free, and the same on a rerun.
    const changes = await job.step(
      "read-changes",
      () => {
        const commits = git(`log --since="${since}" --pretty=format:%h%x09%an%x09%s -n 40`, job.rootDir).split("\n").filter(Boolean);
        const files = git(`log --since="${since}" --stat --pretty=format: -n 40`, job.rootDir);
        const uncommitted = git("status --porcelain", job.rootDir).split("\n").filter(Boolean);
        return { since, commits, files: files.split("\n").slice(-30).join("\n"), uncommitted: uncommitted.slice(0, 40) };
      },
      { note: (c) => `${c.commits.length} commits, ${c.uncommitted.length} uncommitted files since ${ago(Date.parse(c.since))}` },
    );
    if (!changes.commits.length && !changes.uncommitted.length) return { summary: "No changes since the last run." };

    // 2. The classifier model: does any of it matter? A bounded judgment, not open work.
    const verdict = await job.classify("worth-a-look", { changes }, {
      matters: {
        type: "noul",
        instructions:
          "Does anything in `changes` matter to the engineer who owns this codebase: new behavior, a fix, a risky change, or work in progress worth seeing? Formatting, lockfile bumps and generated files alone do not.",
      },
      kind: {
        type: "choice",
        instructions: "What best describes most of `changes`?",
        criteria: { feature: "New behavior", fix: "A bug fix", refactor: "Structure, same behavior", docs: "Docs or comments", chore: "Dependencies, config or formatting", other: null },
      },
    });
    const matters = verdict.answers.matters.type === "noul" ? verdict.answers.matters.noul : 0;
    const kind = verdict.answers.kind.type === "choice" ? verdict.answers.kind.choice : "other";
    if (matters < 0.5) return { summary: `Nothing worth a look: mostly ${kind} (${Math.round(matters * 100)}% it matters).`, matters, kind };

    // 3. The agent: the open work, writing the page, only when it matters.
    const reply = await job.agent(
      "update-pulse",
      [
        "## Purpose",
        "",
        "Keep the Pulse page current with the codebase changes that matter, newest first, so the engineer sees what moved since they last looked.",
        "",
        "## Variables",
        "",
        "- `PAGE`: Pulse",
        `- \`SINCE\`: ${ago(Date.parse(since))}, the last run that finished`,
        `- \`NOW\`: ${Date.now()} (epoch ms, for data-ago)`,
        `- \`KIND\`: mostly ${kind}`,
        "",
        "## Changes",
        "",
        "```json",
        JSON.stringify({ commits: changes.commits, files: changes.files, uncommitted: changes.uncommitted }, null, 2),
        "```",
        "",
        "## Workflow",
        "",
        "1. Read `PAGE` (create it when it does not exist yet).",
        "2. Add the changes that matter to its top, newest first, as one entry headed with when it was written as `<span data-ago=\"NOW\"></span>` with the number from `NOW` (never a date). Skip routine noise.",
        "3. Put `data-rate` on the entry so the engineer can say whether this is the kind of change they want to see.",
        "",
        "## Definition Of Done",
        "",
        "- `PAGE` has one new entry covering what matters in the changes above, with no calendar date anywhere on it.",
        "- Your reply is one sentence.",
      ].join("\n"),
    );
    return { summary: reply.text, matters, kind };
  },
});
