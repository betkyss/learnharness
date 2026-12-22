// Team check-in: a simple call and response across the team. Code reads each member's last 24 hours for free (its
// status line, the items on its list that changed, its spend today). One agent step hands the Lead those facts: the Lead
// opens one group conversation asking every member for its update, ends its turn, and closes the conversation with a
// summary for the engineer once every member has answered. Their answers arrive as messages, like any team reply.
import { ago, engineerName } from "@tsf/shared";
import { defineJob } from "#jobs";

const DAY = 86_400_000;

export default defineJob({
  name: "Team check-in",
  description:
    "Asks every member for its update in one group conversation: what it did in the last 24 hours, where it stands and what is next. Code reads each member's day for free; the Lead asks, and sums up once everyone has answered.",
  schedule: "0 9 * * *",
  async run(job) {
    const team = job.factory.team;
    const lead = team.settings().lead;
    const human = engineerName(team.settings()) || "the engineer";

    // 1. Code: each member's last 24 hours. Free.
    const days = await job.step(
      "read",
      () =>
        team
          .settings()
          .members.filter((m) => m.id !== lead)
          .map((entry) => {
            const m = team.member(entry.id);
            const card = m.card();
            const changed = m.list.preview(200).filter((i) => Date.now() - i.updatedAt < DAY);
            const items = changed.slice(0, 6).map((i) => `${i.id} "${i.headline ?? i.title}"${i.status ? ` (${i.status})` : ""}`);
            return {
              id: entry.id,
              role: entry.role,
              line: [
                card.line ? `status ${card.line.state}, "${card.line.text}" (${ago(card.line.at)})` : "no status line yet",
                `${changed.length} of ${card.view.total} in ${card.view.label} changed in the last 24 hours${items.length ? `: ${items.join(", ")}${changed.length > items.length ? ", and more" : ""}` : ""}`,
                `$${card.spendToday.toFixed(2)} spent today`,
              ].join("; "),
            };
          }),
      { note: (d) => `${d.length} members read, ${d.filter((x) => !/^no status/.test(x.line)).length} with a status line` },
    );

    // 2. The Lead: ask everyone, in one conversation.
    const reply = await job.agent(
      "ask",
      [
        "## Purpose",
        "",
        `The team check-in: a simple call and response. Ask every member for its update over the last 24 hours, in one group conversation, and sum it up for ${human} once they have all answered.`,
        "",
        "## Each Member's Day (read by code)",
        "",
        ...days.map((d) => `- ${d.role} (\`${d.id}\`): ${d.line}.`),
        "",
        "## Definition Of Done",
        "",
        '- One new group conversation titled "Team check-in", sent with `team_send` to `["all"]`. It asks each member for two or three lines: what it did in the last 24 hours, where it stands now, and what is next or blocked. Give each member its own facts above, so it answers from them.',
        "- You do no member's work and answer nothing for them.",
        `- You end your turn after sending. Their answers wake you one at a time. After the last one, close the conversation with a one-line summary and report to ${human} in one line per member, leading with anything that needs them.`,
        "- Your reply now is one line.",
      ].join("\n"),
    );
    return { summary: reply.text, members: days.length, agentCost: reply.cost };
  },
});
