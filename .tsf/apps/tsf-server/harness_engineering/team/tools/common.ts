// What the team tools share: who a member is in words, the roster for the prompt, and a TeamError as a fixable result.
import { engineerHandle, engineerName, singular, tierLabel, usd, type MemberCard } from "@tsf/shared";
import { toolError } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";
import { TeamError } from "../../../src/team/settings.ts";

/** "Engineer (sdlc)", or the human: "Sam (engineer)". */
export function who(deps: FactoryDeps, id: string): string {
  if (id === "engineer") return `${engineerName(deps.team.settings()) || "The engineer"} (engineer)`;
  const role = deps.team.settings().members.find((m) => m.id === id)?.role;
  return role ? `${role} (${id})` : id;
}

/** The roster in the team prompt section: one line per member. */
export function rosterText(deps: FactoryDeps): string {
  const team = deps.team.settings();
  const human = `- \`engineer\` ${engineerName(team) || "The engineer"}: the human who owns this team, not an agent. They decide, approve what cannot be undone, and read every conversation. Reach them with \`to: ["engineer"]\`, and write to or about them as @${engineerHandle(team)}: their mentions stand out on their screen.${engineerName(team) ? ` When a prompt says "the engineer", it means ${engineerName(team)}.` : ""}`;
  return [human, ...team.members
    .map((m) => {
      const card = safeCard(deps, m.id);
      const name = card?.agentName ? `, agent ${card.agentName}` : "";
      const you = m.id === deps.member.id ? " This is you." : "";
      return `- \`${m.id}\` ${m.role}${m.id === team.lead ? " (the Lead)" : ""}${name}: ${m.description || "no description yet"} Its list: ${card?.view.label ?? m.list}.${you}`;
    })]
    .join("\n");
}

function safeCard(deps: FactoryDeps, id: string): MemberCard | undefined {
  try {
    return deps.team.member(id).card();
  } catch {
    return undefined;
  }
}

/** One member as team_members shows it. */
export function cardLine(card: MemberCard, lead: string): string {
  const agent = card.agent.status === "idle" ? "idle" : `${card.agent.status}${card.agent.activity ? `: ${card.agent.activity}` : ""}`;
  const counts = Object.entries(card.view.counts).map(([k, n]) => `${n} ${n === 1 ? singular(k) : k}`).join(", ") || "empty";
  return [
    `${card.id}  ${card.role}${card.id === lead ? " (Lead)" : ""}  "${card.name}"${card.agentName ? `, agent ${card.agentName}` : ""}`,
    `  ${card.description || "no description"}`,
    `  now: ${agent}${card.agent.queued ? `, ${card.agent.queued} queued` : ""}${card.line ? `. Status: ${card.line.state}, ${card.line.text}${card.line.conversationId ? ` (${card.line.conversationId})` : ""}` : ""}`,
    `  list ${card.view.label}: ${counts}`,
    `  ${tierLabel(card.tier)}, ${card.cronOn} cron ${card.cronOn === 1 ? "entry" : "entries"} on, ${usd(card.spendToday)} today`,
  ].join("\n");
}

/** Run a team call; a TeamError comes back as a result the model can fix. */
export async function guarded<T>(fn: () => Promise<T> | T, hints: string[] = []) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TeamError || (error as Error)?.name === "SettingsError") return toolError((error as Error).message, hints);
    throw error;
  }
}
