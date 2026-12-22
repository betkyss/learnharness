// <Name>: <what one run produces and why it matters>. Code reads <the source> (free), the classifier model decides
// <the judgment> (a fraction of a cent), subagents dig into <what> (budgeted), and the agent <writes what> only when
// it matters. Copy to .tsf/apps/tsf-server/jobs/<member id>/<id>.ts; the file name is the job id.
import { execSync } from "node:child_process";
import { ago } from "@tsf/shared";
import { defineJob } from "#jobs";

export default defineJob({
  name: "<Name>",
  description: "<One or two sentences: what a run does, and what a quiet run and a busy run cost.>",
  // A schedule the job suggests: it shows in Settings > Cron as a cron job, off, until someone turns it on.
  schedule: "0 7 * * *",
  async run(job) {
    // 1. Code: read and compute. Free, deterministic, saved: a rerun after a restart returns the saved value.
    const facts = await job.step("read", () => {
      const out = execSync("<command that prints JSON>", { cwd: job.rootDir, encoding: "utf8" });
      return JSON.parse(out) as { items: { id: string; change: number }[] };
    }, { note: (f) => `${f.items.length} items` });
    if (!facts.items.length) return { summary: "Nothing to look at." };

    // 2. The classifier model: bounded judgments only. Code computed the numbers; it judges what they mean.
    const verdict = await job.classify("triage", { facts }, {
      matters: { type: "noul", instructions: "Does anything in `facts` need the engineer's attention today?" },
    });
    if (verdict.answers.matters.type === "noul" && verdict.answers.matters.noul < 0.5) return { summary: "Nothing worth a look." };

    // 3. Subagents: open work, one per thing worth digging into, in parallel, each with a budget code enforces.
    const top = facts.items.slice(0, 3);
    const findings = await Promise.all(
      top.map((item) =>
        job.subagent(`dig-${item.id}`, {
          name: `${item.id} analyst`,
          systemPrompt: "<Who it is, what it knows, how it works, what a great answer looks like.>",
          prompt: `## Purpose\n\nExplain why ${item.id} moved.\n\n## Definition Of Done\n\n- Three sentences: what moved, the likely cause, what to do.`,
          model: "B",
          extensions: ["coding-tools"],
          tools: ["read", "bash"],
          maxSpend: 0.1,
          maxMinutes: 5,
        }),
      ),
    );

    // 4. The agent: the writing that belongs in its conversation and on its pages. No calendar dates on screen.
    const reply = await job.agent(
      "write",
      [
        "## Purpose",
        "",
        "<What to build or update, and for whom.>",
        "",
        "## Variables",
        "",
        `- \`NOW\`: ${Date.now()} (epoch ms, for data-ago)`,
        `- \`SINCE\`: ${job.lastDoneAt ? ago(job.lastDoneAt) : "the first run"}`,
        "",
        "## Findings",
        "",
        ...findings.map((f) => `### ${f.name}\n\n${f.result ?? "(no answer)"}`),
        "",
        "## Definition Of Done",
        "",
        "- <The page or item is current, with data-rate on each finding and no calendar date anywhere.>",
        "- Your reply is one sentence.",
      ].join("\n"),
    );
    return { summary: reply.text, findings: findings.length };
  },
});
