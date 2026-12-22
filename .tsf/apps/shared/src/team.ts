// Level 3, small agent teams: several specialized factories in one .tsf/, one process and one UI, with a Lead on top.
// The team settings (.tsf/settings.json), each member's card in the SAT switcher, conversations and team messages.
// Each member is a full Level 2 factory with its own settings in .tsf/members/<id>/settings.json.
import type { Animations, AgentStatus, BrandSettings, WhenBusy } from "./api.ts";
import type { Grade } from "./models.ts";
import type { CustomTheme, Theme } from "./themes.ts";

/** What a member's left list and center focus are: pages, conversations, a kanban board or a support queue. */
export const LIST_KINDS = ["pages", "conversations", "kanban", "support"] as const;
export type ListKind = (typeof LIST_KINDS)[number];

/** A member id names its settings dir, data dir, mission dir and jobs dir. */
export const MEMBER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** One member's entry in the team settings. */
export interface MemberEntry {
  id: string;
  /** The chip on its card: Lead, Support, Kanban, Member 1. */
  role: string;
  list: ListKind;
  /** One line on its switcher card. */
  description: string;
  /** Catalog extension ids it installs, in catalog order, or ["*"] for all. `factory` and `team` are always in. */
  extensions: string[];
  /** Its subtle variant of the team theme: an accent (hex or slot-1 to slot-4) and how far surfaces lean toward it. */
  theme: { accent: string; tint: number };
}

/** The look is team-wide: the base theme, custom themes, the brand, animations and hotkeys. */
export interface TeamLook {
  theme: string;
  customThemes: CustomTheme[];
  brand: BrandSettings;
  animations: Animations;
  hotkeys: Record<string, string>;
}

export interface TeamCommunication {
  /** A conversation past this many messages refuses agent messages; the engineer can always post. */
  maxMessagesPerConversation: number;
  /** With this many conversations open, a new one is refused until one closes. */
  maxOpenConversations: number;
  /** How a team message reaches a member that is working: queued after its run (followUp) or into it (steer). */
  deliverWhenBusy: WhenBusy;
}

export interface TeamSettings {
  /** "Small Agent Team" titles use it. */
  name: string;
  /** The member id that leads the team. */
  lead: string;
  /** In switcher order. */
  members: MemberEntry[];
  look: TeamLook;
  communication: TeamCommunication;
  switcher: { previewItems: number };
  /** The human engineer's name (Settings > Collaboration): how the UI shows your posts and how the agents refer to
   * you. Empty: "You" in the UI. Your id stays "engineer". */
  engineerName: string;
  /** Your two colors when you are @mentioned and when a decision waits on you (Settings > Collaboration). */
  engineerColors: EngineerColors;
}

export interface EngineerColors {
  primary: string;
  secondary: string;
}
export const DEFAULT_ENGINEER_COLORS: EngineerColors = { primary: "#e5357f", secondary: "#f59e0b" };

/** PATCH /v1/team. Members merge by id: role, description and theme change live; list, extensions, lead and the roster
 * itself are file edits that need a restart. */
export interface TeamSettingsPatch {
  name?: string;
  members?: { id: string; role?: string; description?: string; theme?: Partial<MemberEntry["theme"]> }[];
  communication?: Partial<TeamCommunication>;
  engineerName?: string;
  engineerColors?: Partial<EngineerColors>;
  switcher?: Partial<TeamSettings["switcher"]>;
}

// ------------------------------------------------------------------ lists and cards

/** One item of any member's list, as the switcher, team_members and team_read see it. */
export interface ListItem {
  id: string;
  title: string;
  /** One word: open, waiting, done, drafted. */
  status?: string;
  /** A short chip: daily, question, group. */
  tag?: string;
  /** What it shares with other items: Support's cluster, like mobile-card-step. */
  group?: string;
  /** One line with its point: a report's headline, a request's sender. */
  headline?: string;
  updatedAt: number;
}

export const MEMBER_STATES = ["idle", "working", "waiting", "needs-engineer", "done"] as const;
export type MemberState = (typeof MEMBER_STATES)[number];

/** A member's one-line status, set with team_status at every milestone. */
export interface MemberStatusLine {
  id: number;
  member: string;
  state: MemberState;
  text: string;
  conversationId?: string;
  at: number;
}

/** A member as its switcher card shows it. */
export interface MemberCard {
  id: string;
  role: string;
  lead: boolean;
  /** The factory's name. */
  name: string;
  /** The agent's own name, empty until it names itself. */
  agentName: string;
  description: string;
  list: ListKind;
  /** The live agent: idle or working, and on what ("Answering you", "Cron: Inbox sync", "From Lead in C-4"). */
  agent: { status: AgentStatus; activity?: string; queued: number };
  /** Its own status line, when it set one. */
  line?: MemberStatusLine;
  view: { label: string; total: number; counts: Record<string, number>; preview: ListItem[] };
  spendToday: number;
  tier: Grade;
  cronOn: number;
  /** Its variant of the team theme, resolved: the switcher paints every card without a theme lookup. */
  theme: { accent: string; tint: number; vars: Theme["vars"]; mode: Theme["mode"] };
  /** The newest change on its list, transcript or status: the client's unread dot compares it. */
  activityAt: number;
}

// ------------------------------------------------------------------ conversations

export const CONVERSATION_STATUSES = ["open", "waiting", "done"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];
export type ConversationKind = "direct" | "group";
/** Who posts: a member id, or the engineer. */
export const ENGINEER = "engineer";

/** An item a message points at, in some member's list. */
export interface TeamRef {
  member: string;
  item: string;
  title?: string;
}

export interface TeamMessage {
  /** M-<n> */
  id: string;
  conversationId: string;
  from: string;
  to: string[];
  text: string;
  refs: TeamRef[];
  at: number;
  /** Recipients it failed to reach, and why. A restart retries them. */
  undelivered?: { member: string; error: string }[];
  /** A decision asked of the engineer: the center shows it as a card to answer. */
  decision?: Decision;
}

// ------------------------------------------------------------------ decisions

/** How the engineer answers: yes or no, one option, several options, or an amount on a slider. Each has Other too. */
export const DECISION_KINDS = ["yes-no", "choice", "multi", "amount"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** A decision an agent asks the engineer for, with the answer once it's given. */
export interface Decision {
  kind: DecisionKind;
  question: string;
  /** choice and multi: 2 to 8 options. */
  options?: string[];
  /** amount: the slider's range, its step (the precision), where it starts, and the unit it shows. */
  min?: number;
  max?: number;
  step?: number;
  default?: number;
  unit?: string;
  /** False when the asker can go on without an answer: ignoring it then tells nobody. Default: the asker waits. */
  blocking?: boolean;
  answer?: DecisionAnswer;
}

export interface DecisionAnswer {
  /** yes-no "Yes" or "No"; choice one option; multi the options picked; amount the number. Absent for Other. */
  value?: string | string[] | number;
  /** Other: the engineer's own words. */
  other?: string;
  /** The engineer closed the card without answering. */
  ignored?: boolean;
  /** Whoever asked took it back: it no longer matters, for the reason in `reasoning`. */
  withdrawn?: boolean;
  reasoning?: string;
  /** The message that carried the answer back to whoever asked. None when an ignored card told nobody. */
  messageId?: string;
  at: number;
}

/** A decision as asked: no answer yet. */
export type DecisionAsk = Omit<Decision, "answer">;
/** What the engineer sends: a value, or Other with their own words. */
export type DecisionReply = Pick<DecisionAnswer, "value" | "other" | "ignored">;

const DECISION_OPTIONS_MAX = 8;
const DECISION_TEXT_MAX = 300;

/** Check a decision an agent asks, and fill the slider's defaults. Throws an Error that says how to fix it. */
export function normalizeDecision(d: unknown): DecisionAsk {
  if (!d || typeof d !== "object") throw new Error("decision is { kind, question, options?, min?, max?, step?, default?, unit? }.");
  const x = d as Record<string, unknown>;
  const kind = x.kind as DecisionKind;
  if (!(DECISION_KINDS as readonly string[]).includes(kind)) throw new Error(`decision.kind is one of: ${DECISION_KINDS.join(", ")}.`);
  const question = typeof x.question === "string" ? x.question.trim().replace(/\s+/g, " ") : "";
  if (!question) throw new Error("decision.question is the one question the engineer answers.");
  if (question.length > DECISION_TEXT_MAX) throw new Error(`decision.question holds at most ${DECISION_TEXT_MAX} characters.`);
  const output: DecisionAsk = { kind, question, ...(x.blocking === false ? { blocking: false } : {}) };
  if (kind === "choice" || kind === "multi") {
    const options = Array.isArray(x.options) ? x.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter(Boolean) : [];
    if (options.length < 2 || options.length > DECISION_OPTIONS_MAX) throw new Error(`decision.options: 2 to ${DECISION_OPTIONS_MAX} short options for ${kind}.`);
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw new Error("decision.options must differ from each other.");
    if (options.some((o) => o.length > 80)) throw new Error("Each decision option holds at most 80 characters.");
    output.options = options;
  }
  if (kind === "amount") {
    const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const min = count(x.min) ?? 0;
    const max = count(x.max) ?? 100;
    if (max <= min) throw new Error("decision.max must be above decision.min.");
    const step = count(x.step) ?? 1;
    if (step <= 0 || step > max - min) throw new Error("decision.step is above 0 and no wider than the range.");
    const begin = count(x.default) ?? min;
    if (begin < min || begin > max) throw new Error("decision.default sits inside the range.");
    Object.assign(output, { min, max, step, default: begin });
    if (typeof x.unit === "string" && x.unit.trim()) output.unit = x.unit.trim().slice(0, 16);
  }
  return output;
}

/** Check an answer against its decision. Throws an Error that says what a valid answer is. */
export function normalizeDecisionReply(d: DecisionAsk, reply: DecisionReply): DecisionReply {
  if (reply.ignored) return { ignored: true };
  const other = typeof reply.other === "string" ? reply.other.trim() : "";
  if (other) {
    if (other.length > 2000) throw new Error("Other holds at most 2000 characters.");
    return { other };
  }
  const val = reply.value;
  if (d.kind === "yes-no") {
    const yes = typeof val === "string" && /^(y|yes)$/i.test(val.trim());
    const no = typeof val === "string" && /^(n|no)$/i.test(val.trim());
    if (!yes && !no) throw new Error("Answer Yes or No, or Other with your own words.");
    return { value: yes ? "Yes" : "No" };
  }
  const pick = (o: unknown) => {
    const t = typeof o === "number" ? String(o) : typeof o === "string" ? o.trim() : "";
    const byNumber = /^\d+$/.test(t) ? d.options?.[Number(t) - 1] : undefined;
    const match = byNumber ?? d.options?.find((x) => x.toLowerCase() === t.toLowerCase());
    if (!match) throw new Error(`"${t}" is not an option. Options: ${d.options?.map((x, i) => `${i + 1} ${x}`).join(", ")}.`);
    return match;
  };
  if (d.kind === "choice") return { value: pick(val) };
  if (d.kind === "multi") {
    const list = Array.isArray(val) ? val : typeof val === "string" ? val.split(",") : [];
    const picked = [...new Set(list.map(pick))];
    if (!picked.length) throw new Error("Pick at least one option, or answer Other.");
    return { value: d.options!.filter((o) => picked.includes(o)) };
  }
  const n = typeof val === "number" ? val : typeof val === "string" && val.trim() ? Number(val) : NaN;
  if (!Number.isFinite(n) || n < d.min! || n > d.max!) throw new Error(`Answer a number from ${d.min} to ${d.max}, or Other.`);
  const steps = Math.round((n - d.min!) / d.step!);
  const decimals = (String(d.step).split(".")[1] ?? "").length;
  return { value: Number((d.min! + steps * d.step!).toFixed(decimals)) };
}

/** An answer in words: "Yes", "Watercolor, Pixel", "40 %", or Other's text. */
export function decisionAnswerText(d: Pick<Decision, "unit">, a: DecisionReply & Pick<DecisionAnswer, "withdrawn">): string {
  if (a.ignored) return "Ignored";
  if (a.withdrawn) return "Withdrawn";
  if (a.other) return `Other: ${a.other}`;
  if (Array.isArray(a.value)) return a.value.join(", ");
  if (typeof a.value === "number") return d.unit ? `${a.value} ${d.unit}` : String(a.value);
  return a.value ?? "";
}

export interface Conversation {
  /** C-<n> */
  id: string;
  title: string;
  kind: ConversationKind;
  /** Member ids. The Lead is in every conversation. */
  participants: string[];
  status: ConversationStatus;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** Set when it closes. */
  summary?: string;
  /** When it was archived: out of the Lead's list, still in Settings > Team > Conversations. */
  archivedAt?: number;
  messageCount: number;
  last?: TeamMessage;
  /** Decisions in it still waiting on the engineer. */
  decisionsOpen?: number;
}

export interface ConversationDetail extends Conversation {
  messages: TeamMessage[];
  /** Messages before the ones returned, when a read pages. */
  earlier: number;
}

/** GET /v1/team: the team settings and every member's card, Lead first. */
export interface TeamState {
  name: string;
  lead: string;
  settings: TeamSettings;
  members: MemberCard[];
  openConversations: number;
  /** Conversations out of the Lead's list, in Settings > Team > Conversations. */
  archivedConversations: number;
  warnings: string[];
}

/** Frames on GET /v1/team/stream. */
export type TeamFrame =
  | { type: "hello"; serverTime: number }
  | { type: "team"; team: TeamState }
  | { type: "conversation"; conversation: Conversation; message?: TeamMessage }
  | { type: "ui"; command: { action: "member"; id: string } };

/** The human engineer's name, or "" when unset. */
export const engineerName = (team: Partial<Pick<TeamSettings, "engineerName">>): string => team.engineerName?.trim() ?? "";

/** "Lead", "Support", or the human's name ("You" when unset): who a message is from, for people. */
export const senderRole = (team: Pick<TeamSettings, "members"> & Partial<Pick<TeamSettings, "engineerName">>, id: string): string =>
  id === ENGINEER ? engineerName(team) || "You" : (team.members.find((m) => m.id === id)?.role ?? id);

/** The human as the agents see them: "Sam (the human engineer)", or "the engineer" when unset. */
export const engineerForAgents = (team: Partial<Pick<TeamSettings, "engineerName">>): string => {
  const name = engineerName(team);
  return name ? `${name} (the human engineer)` : "the engineer";
};

// ------------------------------------------------------------------ mentions

/** The engineer's @handle: their name with dashes for spaces and only the characters a mention reads, else "engineer". */
export const engineerHandle = (team: Partial<Pick<TeamSettings, "engineerName">>): string => mentionHandle(engineerName(team)).replace(/[^\w-]/g, "") || ENGINEER;

/** Whether a text @mentions the engineer: by their handle, or as @engineer. */
export function mentionsEngineer(text: string, team: Partial<Pick<TeamSettings, "engineerName">> & { members?: readonly { id: string; role: string }[] }): boolean {
  const handles = new Set([ENGINEER, engineerHandle(team).toLowerCase()]);
  // A member's handle is that member: on a team with an Engineer, @Engineer is the agent, never the human.
  const members = new Set((team.members ?? []).flatMap((m) => [m.id.toLowerCase(), mentionHandle(m.role).toLowerCase()]));
  for (const m of text.matchAll(/(^|[^\w@/.])@([A-Za-z0-9][\w-]*)/g)) {
    const word = m[2].toLowerCase().replace(/-+$/, "");
    if (handles.has(word) && !members.has(word)) return true;
  }
  return false;
}

/** A member's @handle: its role, with dashes for spaces. "@Lead", "@Member-1", "@Kanban". */
export const mentionHandle = (role: string): string => role.trim().replace(/\s+/g, "-");

/** Mentioning everyone: every member is asked to respond. */
export const MENTION_ALL = "all";

/** Who a text mentions. A mention is @ then a member's handle, its id or its agent's name, any case; @all is everyone.
 * Shared by the server (it routes a message to who it mentions) and the client (it highlights them). */
export function parseMentions(text: string, members: readonly { id: string; role: string; agentName?: string }[]): { all: boolean; ids: string[] } {
  const ids: string[] = [];
  let all = false;
  for (const m of text.matchAll(/(^|[^\w@/.])@([A-Za-z0-9][\w-]*)/g)) {
    const word = m[2].toLowerCase().replace(/-+$/, "");
    if (word === MENTION_ALL) {
      all = true;
      continue;
    }
    const found = members.find((x) => x.id.toLowerCase() === word || mentionHandle(x.role).toLowerCase() === word || (!!x.agentName && x.agentName.toLowerCase() === word));
    if (found && !ids.includes(found.id)) ids.push(found.id);
  }
  return { all, ids };
}
