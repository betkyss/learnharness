// Team catch-up: the Lead always knows the state of the team (D5b). Every minute, code reads the team messages the
// Lead was not sent and did not send, and the other members' status changes, since its cursor in team.sqlite. A quiet
// minute ends there: no model call, nothing spent. When something is new, one agent step hands the Lead a digest of at
// most 40 messages, each clipped, and the cursor moves only after that step finishes. Steps are saved, so a restart
// never skips or reads twice. The cron gate in src/team/team.ts skips a tick while the Lead works or a run is going.
import { ago } from "@tsf/shared";
import { defineJob } from "#jobs";

export default defineJob({
  name: "Team catch-up",
  description:
    "Keeps the Lead's picture of the team current. Code reads the team messages and status changes the Lead has not seen; a quiet minute ends there for free. When something is new, one agent step hands the Lead a short digest.",
  schedule: "* * * * *",
  async run(job) {
    const team = job.factory.team.service;
    const role = (id: string) => (id === "engineer" ? "Engineer" : (job.factory.team.settings().members.find((m) => m.id === id)?.role ?? id));

    // 1. Code: what is new since the cursor. Free.
    const cursor = await job.step("cursor", () => team.cursor());
    const digest = await job.step("read", () => team.unseen(cursor), {
      note: (d) => `${d.messages.length} unseen messages, ${d.statuses.length} status changes`,
    });
    if (!digest.messages.length && !digest.statuses.length) {
      await job.step("advance", () => (team.setCursor(digest.next), digest.next));
      return { summary: "Nothing new on the team." };
    }

    // 2. The Lead: update its picture, act only when something needs it.
    const byConversation = new Map<string, string[]>();
    for (const m of digest.messages) {
      const lines = byConversation.get(m.conversationId) ?? [];
      lines.push(`- ${m.id} ${role(m.from)} to ${m.to.map(role).join(", ")}, ${ago(m.at)}: ${m.text.replace(/\s+/g, " ")}`);
      byConversation.set(m.conversationId, lines);
    }
    const conversations = [...new Set([...byConversation.keys(), ...Object.keys(digest.older)])].map((id) => {
      const c = team.get(id);
      const older = digest.older[id] ? `\n- ${digest.older[id]} older unseen messages: team_conversations read ${id} pages them.` : "";
      return `### ${id} "${c?.title ?? id}" (${c?.status ?? "open"})\n\n${(byConversation.get(id) ?? []).join("\n")}${older}`;
    });
    const statuses = digest.statuses.map((s) => `- ${role(s.member)}: ${s.state}, ${s.text}${s.conversationId ? ` (${s.conversationId})` : ""}, ${ago(s.at)}`);
    const reply = await job.agent(
      "catch-up",
      [
        "## Purpose",
        "",
        "Catch up on what happened on the team since you last looked: messages between other members, and their status changes. You were not sent these, so this is how you keep your picture of the team exact.",
        "",
        "## Variables",
        "",
        `- \`MESSAGES\`: ${digest.messages.length}`,
        `- \`STATUS_CHANGES\`: ${digest.statuses.length}`,
        "",
        "## Conversations",
        "",
        conversations.join("\n\n") || "No new messages.",
        "",
        "## Status Changes",
        "",
        statuses.join("\n") || "- none",
        "",
        "## Definition Of Done",
        "",
        "- Your picture of the team is updated: who is doing what, who waits on whom, what needs the engineer.",
        "- You acted only when something needs you: you unblocked a member, rerouted work to the right lane, or told the engineer that a member needs them.",
        "- You never messaged a member just to acknowledge.",
        "- Your reply is one line.",
      ].join("\n"),
    );

    // 3. Code: move the cursor, now that the Lead has read it.
    await job.step("advance", () => (team.setCursor(digest.next), digest.next));
    return { summary: reply.text, messages: digest.messages.length, statuses: digest.statuses.length };
  },
});
