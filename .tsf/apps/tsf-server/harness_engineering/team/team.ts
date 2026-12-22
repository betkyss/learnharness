// The team extension (Level 3): agent-to-agent communication. Every member gets the roster in its prompt and four
// tools: team_members, team_send, team_conversations and team_status. The Lead also gets team_read, team_settings and
// team_interrupt, which read and steer the other members, and team_ask, which asks the engineer for a decision; they
// register only on the member the team settings name as the Lead. Subagents never run it.
import { join } from "node:path";
import { defineExtension } from "@earendil-works/pi-durable";
import type { ExtensionEntry, FactoryDeps } from "../../src/factory/deps.ts";
import { conversationPromptFile } from "../../src/team/prompt.ts";
import { fileSection } from "../section.ts";
import { teamAskTool } from "./tools/ask.ts";
import { teamWithdrawTool } from "./tools/withdraw.ts";
import { rosterText } from "./tools/common.ts";
import { teamConversationsTool } from "./tools/conversations.ts";
import { teamInterruptTool } from "./tools/interrupt.ts";
import { teamMembersTool } from "./tools/members.ts";
import { teamReadTool } from "./tools/read.ts";
import { teamSendTool } from "./tools/send.ts";
import { teamSettingsTool } from "./tools/settings.ts";
import { teamStatusTool } from "./tools/status.ts";

export function teamExtension(deps: FactoryDeps): ExtensionEntry {
  const lead = deps.member.lead;
  const dir = join(deps.config.harnessDir, "team");
  const vars = () => ({ roster: rosterText(deps), max_messages: String(deps.team.settings().communication.maxMessagesPerConversation) });
  return {
    extension: defineExtension({
      name: "team",
      tools: [
        teamMembersTool(deps),
        teamSendTool(deps),
        teamConversationsTool(deps),
        teamStatusTool(deps),
        ...(lead ? [teamReadTool(deps), teamSettingsTool(deps), teamInterruptTool(deps), teamAskTool(deps), teamWithdrawTool(deps)] : []),
      ],
      sections: [
        fileSection("team", join(dir, "prompt.md"), deps, vars),
        // The engineer's own rules for how the team talks: one file for every member (Settings > Team).
        fileSection("conversation", conversationPromptFile(deps.config.promptsDir), deps),
        ...(lead ? [fileSection("team-lead", join(dir, "lead.md"), deps)] : []),
      ],
    }),
    title: "Team",
    description: lead
      ? "team_members, team_send, team_conversations, team_status, and the Lead's team_read, team_settings, team_interrupt, team_ask and team_withdraw: lead the team without doing its work, and ask the engineer to decide."
      : "team_members, team_send, team_conversations and team_status: talk to the rest of the team in conversations.",
    locked: true,
  };
}
