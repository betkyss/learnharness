// The team service: conversations and team messages in team.sqlite. Sending never blocks: a message is stored with one
// delivery per recipient in one commit, then each delivery becomes a tsf.team input in the recipient's durable
// conversation. A request id makes a retry a duplicate, never a second message, and each delivery carries its own
// request id, so a restart that resends a pending delivery never doubles it. The Lead is in every conversation; a
// message between other members does not wake it (its catch-up job reads those).
import type { DatabaseSync } from "node:sqlite";
import {
  CONVERSATION_STATUSES,
  ENGINEER,
  MEMBER_STATES,
  clip,
  decisionAnswerText,
  engineerName,
  mentionsEngineer,
  normalizeDecision,
  normalizeDecisionReply,
  parseMentions,
  type Conversation,
  type ConversationDetail,
  type ConversationStatus,
  type Decision,
  type DecisionAsk,
  type DecisionReply,
  type MemberState,
  type MemberStatusLine,
  type TeamFrame,
  type TeamMessage,
  type TeamRef,
  type WhenBusy,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";
import { TeamError, type TeamSettingsStore } from "./settings.ts";

export interface SendInput {
  /** A member id, or "engineer". */
  from: string;
  /** Member ids, or ["all"]. Empty in an existing conversation: an agent answers whoever last wrote to it there (so a
   * reply never wakes members it's not for); the engineer reaches everyone in it. */
  to?: string[];
  text: string;
  /** Continue C-<n>; without one a new conversation starts and needs a title. */
  conversationId?: string;
  title?: string;
  refs?: TeamRef[];
  /** A retry with the same id is the same message. */
  requestId: string;
  /** How it reaches a working recipient. Default: communication.deliverWhenBusy. The Lead's interrupt steers. */
  mode?: WhenBusy;
  /** Skip the open-conversation limit: the Lead's settings notices must always land. */
  force?: boolean;
  /** Ask the engineer to decide: checked here, shown as a card to answer. */
  decision?: unknown;
}

export interface SendResult {
  conversation: Conversation;
  message: TeamMessage;
  /** The recipients it goes to. */
  delivered: string[];
  /** The request id was seen before: nothing new was stored or sent. */
  duplicate: boolean;
}

export interface Delivery {
  recipient: string;
  message: TeamMessage;
  conversation: Conversation;
  mode: WhenBusy;
}

/** What the Lead's catch-up job reads: the team messages and status changes since its cursor that it has not seen. */
export interface CatchUpDigest {
  messages: TeamMessage[];
  /** Older unseen messages left out of `messages`, per conversation: page them with team_conversations read. */
  older: Record<string, number>;
  statuses: MemberStatusLine[];
  /** Where the cursor moves once the Lead has read this. */
  next: { message: number; status: number };
}

interface ConversationRow {
  n: number;
  title: string;
  kind: string;
  participants: string;
  status: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  summary: string | null;
  archived_at: number | null;
}

/** Messages that ask a decision nobody has answered yet. */
const OPEN_DECISIONS = "SELECT COUNT(*) n FROM team_messages WHERE decision IS NOT NULL AND json_extract(decision, '$.answer') IS NULL";

interface MessageRow {
  n: number;
  conversation: number;
  from: string;
  to: string;
  text: string;
  refs: string;
  at: number;
  request_id: string;
  decision: string | null;
}

interface StatusRow {
  id: number;
  member: string;
  state: string;
  text: string;
  conversation: string | null;
  at: number;
}

const conversationNumber = (id: string): number | undefined => {
  const m = /^C-(\d+)$/i.exec(id.trim());
  return m ? Number(m[1]) : undefined;
};
const messageNumber = (id: string): number | undefined => {
  const m = /^M-(\d+)$/i.exec(id.trim());
  return m ? Number(m[1]) : undefined;
};
const MAX_TEXT = 8000;
const DAY = 24 * 3600_000;

export class TeamService {
  private readonly db: DatabaseSync;
  private readonly settings: TeamSettingsStore;
  private readonly log: LoggerLike;
  private deliver?: (delivery: Delivery) => Promise<void>;
  /** Each member's agent name, for @mentions by name. */
  private names: () => Record<string, string> = () => ({});
  /** The team message a member's agent is answering right now, if any. */
  private answering: (member: string) => { conversationId: string; from: string } | undefined = () => undefined;
  private frames = new Set<(frame: TeamFrame) => void>();
  private changes = new Set<() => void>();
  private closed = false;

  constructor(db: DatabaseSync, settings: TeamSettingsStore, log: LoggerLike) {
    this.db = db;
    this.settings = settings;
    this.log = log;
  }

  /** How a stored delivery reaches its recipient's durable conversation. Set once every member is open. */
  setDeliver(deliver: (delivery: Delivery) => Promise<void>): void {
    this.deliver = deliver;
  }

  setNames(names: () => Record<string, string>): void {
    this.names = names;
  }

  setAnswering(answering: (member: string) => { conversationId: string; from: string } | undefined): void {
    this.answering = answering;
  }

  /** Who a text @mentions: member ids, every member for @all. */
  mentions(text: string): { all: boolean; ids: string[] } {
    const names = this.names();
    return parseMentions(text, this.settings.get().members.map((m) => ({ id: m.id, role: m.role, agentName: names[m.id] })));
  }

  onFrame(fn: (frame: TeamFrame) => void): () => void {
    this.frames.add(fn);
    return () => void this.frames.delete(fn);
  }

  onChange(fn: () => void): () => void {
    this.changes.add(fn);
    return () => void this.changes.delete(fn);
  }

  private emit(frame: TeamFrame) {
    for (const func of this.frames) func(frame);
  }

  changed(): void {
    for (const fn of this.changes) fn();
  }

  private get lead() {
    return this.settings.get().lead;
  }

  private memberIds(): string[] {
    return this.settings.get().members.map((m) => m.id);
  }

  // ---------------------------------------------------------------- rows

  private conversationOf(row: ConversationRow): Conversation {
    const total = (this.db.prepare("SELECT COUNT(*) n FROM team_messages WHERE conversation = ?").get(row.n) as { n: number }).n;
    const last = this.db.prepare("SELECT * FROM team_messages WHERE conversation = ? ORDER BY n DESC LIMIT 1").get(row.n) as MessageRow | undefined;
    const open = (this.db.prepare(OPEN_DECISIONS + " AND conversation = ?").get(row.n) as { n: number }).n;
    return {
      id: `C-${row.n}`,
      title: row.title,
      kind: row.kind === "group" ? "group" : "direct",
      participants: JSON.parse(row.participants) as string[],
      status: (CONVERSATION_STATUSES as readonly string[]).includes(row.status) ? (row.status as ConversationStatus) : "open",
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
      messageCount: total,
      ...(last ? { last: this.messageOf(last) } : {}),
      ...(open ? { decisionsOpen: open } : {}),
    };
  }

  private messageOf(row: MessageRow): TeamMessage {
    const failed = this.db.prepare("SELECT recipient, error FROM deliveries WHERE message = ? AND status = 'failed'").all(row.n) as { recipient: string; error: string | null }[];
    return {
      id: `M-${row.n}`,
      conversationId: `C-${row.conversation}`,
      from: row.from,
      to: JSON.parse(row.to) as string[],
      text: row.text,
      refs: JSON.parse(row.refs) as TeamRef[],
      at: row.at,
      ...(failed.length ? { undelivered: failed.map((f) => ({ member: f.recipient, error: f.error ?? "unknown error" })) } : {}),
      ...(row.decision ? { decision: JSON.parse(row.decision) as Decision } : {}),
    };
  }

  private statusOfRow(row: StatusRow): MemberStatusLine {
    return {
      id: row.id,
      member: row.member,
      state: row.state as MemberState,
      text: row.text,
      ...(row.conversation ? { conversationId: row.conversation } : {}),
      at: row.at,
    };
  }

  private row(id: string): ConversationRow {
    const n = conversationNumber(id);
    const line = n === undefined ? undefined : (this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(n) as ConversationRow | undefined);
    if (!line) throw new TeamError(`No conversation "${id}". team_conversations list shows them.`);
    return line;
  }

  // ---------------------------------------------------------------- reading

  /** Newest activity first. A member sees the conversations it is in; the Lead and the engineer see all of them.
   * Archived ones only when asked: `archived` "include" adds them, "only" lists just them. */
  list(query: { viewer?: string; status?: ConversationStatus; limit?: number; offset?: number; q?: string; archived?: "exclude" | "include" | "only" } = {}): Conversation[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const archived = query.archived ?? "exclude";
    if (archived === "exclude") where.push("archived_at IS NULL");
    if (archived === "only") where.push("archived_at IS NOT NULL");
    if (query.status) {
      where.push("status = ?");
      params.push(query.status);
    }
    if (query.q?.trim()) {
      where.push("(title LIKE ? OR n IN (SELECT conversation FROM team_messages WHERE text LIKE ?))");
      params.push(`%${query.q.trim()}%`, `%${query.q.trim()}%`);
    }
    const items = this.db
      .prepare(`SELECT * FROM conversations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, n DESC`)
      .all(...params) as unknown as ConversationRow[];
    const visible = items.filter((r) => this.sees(query.viewer, JSON.parse(r.participants) as string[]));
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(Math.max(1, query.limit ?? 50), 200);
    return visible.slice(offset, offset + limit).map((r) => this.conversationOf(r));
  }

  private sees(viewer: string | undefined, participants: string[]): boolean {
    return !viewer || viewer === ENGINEER || viewer === this.lead || participants.includes(viewer);
  }

  get(id: string, viewer?: string): Conversation | undefined {
    try {
      const line = this.row(id);
      return this.sees(viewer, JSON.parse(line.participants) as string[]) ? this.conversationOf(line) : undefined;
    } catch {
      return undefined;
    }
  }

  /** A conversation's messages, oldest first. `after` (M-<n>) reads only newer ones; `limit` and `offset` page from the
   * newest, so no read can flood a context. */
  read(id: string, query: { viewer?: string; after?: string; limit?: number; offset?: number } = {}): ConversationDetail {
    const line = this.row(id);
    if (!this.sees(query.viewer, JSON.parse(line.participants) as string[])) throw new TeamError(`You are not in ${id}.`);
    const after = query.after ? messageNumber(query.after) : 0;
    if (query.after && after === undefined) throw new TeamError(`after is a message id like M-12, not "${query.after}".`);
    const limit = Math.min(Math.max(1, query.limit ?? 20), 100);
    const offset = Math.max(0, query.offset ?? 0);
    const all = this.db.prepare("SELECT * FROM team_messages WHERE conversation = ? AND n > ? ORDER BY n DESC").all(line.n, after ?? 0) as unknown as MessageRow[];
    const page = all.slice(offset, offset + limit).reverse();
    return { ...this.conversationOf(line), messages: page.map((m) => this.messageOf(m)), earlier: Math.max(0, all.length - offset - page.length) };
  }

  openCount(): number {
    return (this.db.prepare("SELECT COUNT(*) n FROM conversations WHERE status != 'done'").get() as { n: number }).n;
  }

  archivedCount(): number {
    return (this.db.prepare("SELECT COUNT(*) n FROM conversations WHERE archived_at IS NOT NULL").get() as { n: number }).n;
  }

  // ---------------------------------------------------------------- sending

  /** Post a message: to a new conversation (with a title) or an existing one. Returns at once; delivery runs after. */
  send(input: SendInput): SendResult {
    const team = this.settings.get();
    const members = team.members.map((m) => m.id);
    const engineer = input.from === ENGINEER;
    if (!engineer && !members.includes(input.from)) throw new TeamError(`No member "${input.from}".`);
    const existing = this.db.prepare("SELECT * FROM team_messages WHERE request_id = ?").get(input.requestId) as MessageRow | undefined;
    if (existing) {
      const conversation = this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(existing.conversation) as unknown as ConversationRow);
      const message = this.messageOf(existing);
      return { conversation, message, delivered: message.to.filter((t) => t !== input.from), duplicate: true };
    }
    const text = input.text?.trim() ?? "";
    if (!text) throw new TeamError("A team message needs text.");
    let decision: DecisionAsk | undefined;
    if (input.decision !== undefined) {
      if (engineer) throw new TeamError("The engineer answers decisions; agents ask them.");
      try {
        decision = normalizeDecision(input.decision);
      } catch (error) {
        throw new TeamError((error as Error).message);
      }
    }
    if (text.length > MAX_TEXT) throw new TeamError(`A team message holds at most ${MAX_TEXT} characters; this one has ${text.length}. Put the detail in your own list and send a ref.`);
    const refs = (input.refs ?? []).map((r, i) => {
      if (!r || typeof r.member !== "string" || typeof r.item !== "string" || !r.item.trim()) throw new TeamError(`refs[${i}] is { member, item }: a member id and an item id in its list.`);
      if (!members.includes(r.member)) throw new TeamError(`refs[${i}].member "${r.member}" is not a member. Members: ${members.join(", ")}.`);
      return { member: r.member, item: clip(r.item.trim(), 80), ...(r.title?.trim() ? { title: clip(r.title.trim(), 120) } : {}) };
    });

    let row = input.conversationId ? this.row(input.conversationId) : undefined;
    const participants = row ? (JSON.parse(row.participants) as string[]) : [];
    // Recipients: the ids in `to` (or "all") and whoever the text @mentions. With neither, in an existing conversation:
    // the engineer reaches everyone in it, an agent answers whoever last wrote to it.
    let to: string[];
    const named = (input.to ?? []).map((t) => t.trim()).filter(Boolean);
    const mentioned = this.mentions(text);
    const mentionIds = (mentioned.all ? members : mentioned.ids).filter((m) => m !== input.from);
    if (named.includes("all")) to = members.filter((m) => m !== input.from);
    else if (named.length) {
      const unknown = named.filter((t) => !members.includes(t) && t !== ENGINEER);
      if (unknown.length) throw new TeamError(`Unknown member ${unknown.join(", ")}. Members: ${members.join(", ")}.`);
      if (named.includes(input.from)) throw new TeamError("You cannot send a team message to yourself. Name the members it is for.");
      to = [...new Set([...named, ...mentionIds])];
    } else if (mentionIds.length) to = mentionIds;
    else if (row) to = engineer ? participants : this.replyTo(row.n, input.from) ?? participants.filter((p) => p !== input.from);
    // The engineer is a recipient people read, never an agent to wake: no delivery goes to it.
    else throw new TeamError('A new conversation needs recipients: member ids in `to`, @mentions in the text, or ["all"].');
    // A decision is for the engineer, and so is a message that @mentions them, whoever else it names.
    if ((decision || (!engineer && mentionsEngineer(text, team))) && !to.includes(ENGINEER)) to = [...to, ENGINEER];
    if (!to.length) throw new TeamError("Nobody to send to: name the members it is for.");

    const { maxMessagesPerConversation: maxMessages, maxOpenConversations: maxOpen, deliverWhenBusy } = team.communication;
    if (row) {
      const total = (this.db.prepare("SELECT COUNT(*) n FROM team_messages WHERE conversation = ?").get(row.n) as { n: number }).n;
      if (!engineer && total >= maxMessages)
        throw new TeamError(
          `C-${row.n} holds ${total} messages, the team's limit of ${maxMessages}. Do not post more here: summarize where it stands for the engineer in your reply, close it with team_conversations close and a one-line summary, and open a new conversation only if work is left.`,
        );
    } else {
      if (!input.title?.trim()) throw new TeamError("A new conversation needs a title: a few words for the task.");
      if (!engineer && !input.force && this.openCount() >= maxOpen)
        throw new TeamError(`The team has ${this.openCount()} conversations open, its limit of ${maxOpen}. Close one that is done (team_conversations close) or continue an open one with its id.`);
    }

    const ts = Date.now();
    const lead = team.lead;
    const parties = new Set<string>([...(engineer ? [] : [input.from]), ...to.filter((t) => t !== ENGINEER)]);
    this.db.exec("BEGIN");
    let messageN: number;
    try {
      if (!row) {
        const everyone = [...new Set([...parties, lead])];
        const { lastInsertRowid } = this.db
          .prepare("INSERT INTO conversations (title, kind, participants, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?, ?)")
          .run(clip(input.title!.trim().replace(/\s+/g, " "), 80), parties.size >= 3 ? "group" : "direct", JSON.stringify(everyone), input.from, ts, ts);
        row = this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(Number(lastInsertRowid)) as unknown as ConversationRow;
      } else {
        // Everyone who has sent or been sent to: three or more makes it a group.
        for (const m of this.db.prepare("SELECT \"from\", \"to\" FROM team_messages WHERE conversation = ?").all(row.n) as { from: string; to: string }[]) {
          if (m.from !== ENGINEER) parties.add(m.from);
          for (const t of JSON.parse(m.to) as string[]) if (t !== ENGINEER) parties.add(t);
        }
        const everyone = [...new Set([...participants, ...parties, lead])];
        this.db
          .prepare(
            "UPDATE conversations SET participants = ?, kind = ?, status = CASE WHEN status = 'done' THEN 'open' ELSE status END, summary = CASE WHEN status = 'done' THEN NULL ELSE summary END, archived_at = NULL, updated_at = ? WHERE n = ?",
          )
          .run(JSON.stringify(everyone), parties.size >= 3 ? "group" : "direct", ts, row.n);
      }
      const { lastInsertRowid } = this.db
        .prepare('INSERT INTO team_messages (conversation, "from", "to", text, refs, at, request_id, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.n, input.from, JSON.stringify(to), text, JSON.stringify(refs), ts, input.requestId, decision ? JSON.stringify(decision) : null);
      messageN = Number(lastInsertRowid);
      const mode = input.mode ?? deliverWhenBusy;
      for (const recipient of to.filter((t) => t !== ENGINEER))
        this.db.prepare("INSERT INTO deliveries (message, recipient, mode, status, at) VALUES (?, ?, ?, 'pending', ?)").run(messageN, recipient, mode, ts);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const conversation = this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(row.n) as unknown as ConversationRow);
    const message = this.messageOf(this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(messageN) as unknown as MessageRow);
    this.log.info("team.message", { conversation: conversation.id, message: message.id, from: input.from, to });
    this.emit({ type: "conversation", conversation, message });
    this.changed();
    this.flush(messageN);
    return { conversation, message, delivered: to, duplicate: false };
  }

  /** The engineer answers a decision: the answer is kept on the card, and goes back to whoever asked as the engineer's
   * message in the same conversation, which wakes them. A decision is answered once. */
  decide(messageId: string, reply: DecisionReply): { message: TeamMessage; answer?: TeamMessage } {
    const n = /^M-(\d+)$/i.exec(messageId.trim())?.[1];
    if (!n) throw new TeamError("A message id is M-<n>.");
    const row = this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(Number(n)) as MessageRow | undefined;
    if (!row) throw new TeamError(`No message ${messageId}.`);
    if (!row.decision) throw new TeamError(`${messageId} asks no decision.`);
    const decision = JSON.parse(row.decision) as Decision;
    if (decision.answer) throw new TeamError(`${messageId} is decided already: ${decisionAnswerText(decision, decision.answer)}.`);
    let clean: DecisionReply;
    try {
      clean = normalizeDecisionReply(decision, reply);
    } catch (error) {
      throw new TeamError((error as Error).message);
    }
    // Ignored: the card closes. Whoever asked hears it only when they're waiting on the answer.
    const human = engineerName(this.settings.get()) || "The engineer";
    const sent =
      clean.ignored && decision.blocking === false
        ? undefined
        : this.send({
            from: ENGINEER,
            to: [row.from],
            conversationId: `C-${row.conversation}`,
            text: clean.ignored
              ? `${human} ignored the decision on ${messageId}, "${decision.question}". Do not wait for it and do not ask it again: go on without it, or leave the work where it is.`
              : `Decision on ${messageId}, "${decision.question}": **${decisionAnswerText(decision, clean)}**`,
            requestId: `decide:M-${n}`,
          });
    this.db.prepare("UPDATE team_messages SET decision = ? WHERE n = ?").run(JSON.stringify({ ...decision, answer: { ...clean, ...(sent ? { messageId: sent.message.id } : {}), at: sent?.message.at ?? Date.now() } }), row.n);
    const message = this.messageOf(this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(row.n) as unknown as MessageRow);
    this.log.info("team.decided", { message: message.id, by: ENGINEER });
    this.emit({ type: "conversation", conversation: this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(row.conversation) as unknown as ConversationRow), message });
    this.changed();
    return { message, ...(sent ? { answer: sent.message } : {}) };
  }

  /** Whoever asked a decision takes it back: it no longer matters. The card closes with the reasoning and wakes nobody.
   * Only the member that asked can withdraw it, and only while it waits. */
  withdraw(messageId: string, by: string, reasoning: string): TeamMessage {
    const n = /^M-(\d+)$/i.exec(messageId.trim())?.[1];
    if (!n) throw new TeamError("A message id is M-<n>.");
    const row = this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(Number(n)) as MessageRow | undefined;
    if (!row?.decision) throw new TeamError(`${messageId} asks no decision.`);
    const decision = JSON.parse(row.decision) as Decision;
    if (decision.answer) throw new TeamError(`${messageId} is ${decisionAnswerText(decision, decision.answer).toLowerCase()} already: nothing to withdraw.`);
    if (row.from !== by) throw new TeamError(`Only the member that asked ${messageId} can withdraw it.`);
    const why = reasoning?.trim().replace(/\s+/g, " ") ?? "";
    if (!why) throw new TeamError("Give the reasoning: one line on why the decision no longer matters.");
    this.db.prepare("UPDATE team_messages SET decision = ? WHERE n = ?").run(JSON.stringify({ ...decision, answer: { withdrawn: true, reasoning: clip(why, 300), at: Date.now() } }), row.n);
    const message = this.messageOf(this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(row.n) as unknown as MessageRow);
    this.log.info("team.decision_withdrawn", { message: message.id, by });
    this.emit({ type: "conversation", conversation: this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(row.conversation) as unknown as ConversationRow), message });
    this.changed();
    return message;
  }

  /** Decisions still waiting on the engineer, newest first. */
  openDecisions(): TeamMessage[] {
    return (this.db.prepare(OPEN_DECISIONS.replace("COUNT(*) n", "*") + " ORDER BY n DESC").all() as unknown as MessageRow[]).map((r) => this.messageOf(r));
  }

  /** Who a member's reply in a conversation goes back to: the sender of the team message it is answering now, else
   * whoever last wrote to it there. The engineer reads the thread, so an answer to the engineer wakes no agent. */
  private replyTo(conversation: number, member: string): string[] | undefined {
    const now = this.answering(member);
    if (now && now.conversationId === `C-${conversation}` && now.from !== member) return [now.from];
    const entries = this.db.prepare('SELECT "from", "to" FROM team_messages WHERE conversation = ? ORDER BY n DESC').all(conversation) as { from: string; to: string }[];
    const last = entries.find((r) => r.from !== member && (JSON.parse(r.to) as string[]).includes(member));
    return last ? [last.from] : undefined;
  }

  /** Send a message's pending deliveries. */
  private flush(messageN: number) {
    const items = this.db.prepare("SELECT recipient, mode FROM deliveries WHERE message = ? AND status = 'pending'").all(messageN) as { recipient: string; mode: WhenBusy }[];
    if (!items.length || !this.deliver) return;
    const message = this.messageOf(this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(messageN) as unknown as MessageRow);
    const conversation = this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(Number(message.conversationId.slice(2))) as unknown as ConversationRow);
    for (const { recipient, mode } of items)
      void this.deliver({ recipient, message, conversation, mode })
        .then(() => {
          if (!this.closed) this.db.prepare("UPDATE deliveries SET status = 'sent', at = ? WHERE message = ? AND recipient = ?").run(Date.now(), messageN, recipient);
        })
        .catch((error) => {
          this.log.error("team.delivery_failed", { message: message.id, recipient, error: String(error) });
          if (this.closed) return;
          this.db.prepare("UPDATE deliveries SET status = 'failed', error = ? WHERE message = ? AND recipient = ?").run(clip(String(error), 400), messageN, recipient);
          // Every screen shows that it did not arrive.
          this.emit({ type: "conversation", conversation: this.conversationOf(this.db.prepare("SELECT * FROM conversations WHERE n = ?").get(Number(message.conversationId.slice(2))) as unknown as ConversationRow), message: this.messageOf(this.db.prepare("SELECT * FROM team_messages WHERE n = ?").get(messageN) as unknown as MessageRow) });
        });
  }

  /** Deliveries the server stopped in the middle of, and ones that failed: send them now. Each carries its own request
   * id, so none doubles. */
  resume(): void {
    this.db.prepare("UPDATE deliveries SET status = 'pending', error = NULL WHERE status = 'failed'").run();
    for (const { message } of this.db.prepare("SELECT DISTINCT message FROM deliveries WHERE status = 'pending' ORDER BY message").all() as { message: number }[]) this.flush(message);
  }

  // ---------------------------------------------------------------- changing a conversation

  update(id: string, change: { title?: string; status?: ConversationStatus; summary?: string }, by: string): Conversation {
    const row = this.row(id);
    if (by !== ENGINEER && by !== this.lead && !(JSON.parse(row.participants) as string[]).includes(by)) throw new TeamError(`You are not in ${id}.`);
    const title = change.title === undefined ? row.title : change.title.trim().replace(/\s+/g, " ");
    if (!title) throw new TeamError("A conversation's title cannot be empty.");
    if (change.status !== undefined && !(CONVERSATION_STATUSES as readonly string[]).includes(change.status))
      throw new TeamError(`status is one of: ${CONVERSATION_STATUSES.join(", ")}.`);
    const status = change.status ?? (row.status as ConversationStatus);
    const summary = change.summary?.trim();
    if (status === "done" && row.status !== "done" && !summary) throw new TeamError("Closing a conversation takes a one-line summary of where it landed.");
    this.db
      .prepare("UPDATE conversations SET title = ?, status = ?, summary = ?, updated_at = ? WHERE n = ?")
      .run(clip(title, 80), status, status === "done" ? clip(summary || row.summary || "", 400) : null, Date.now(), row.n);
    const conversation = this.conversationOf(this.row(id));
    this.log.info("team.conversation_updated", { conversation: id, by, status });
    this.emit({ type: "conversation", conversation });
    this.changed();
    return conversation;
  }

  close(id: string, summary: string, by: string): Conversation {
    return this.update(id, { status: "done", summary }, by);
  }

  /** Take a conversation out of the Lead's list, or bring it back. The Lead's and the engineer's to do. A new message
   * brings it back on its own. */
  archive(id: string, archived: boolean, by: string): Conversation {
    const row = this.row(id);
    if (by !== ENGINEER && by !== this.lead) throw new TeamError("Only the Lead or the engineer archives a conversation.");
    this.db.prepare("UPDATE conversations SET archived_at = ? WHERE n = ?").run(archived ? (row.archived_at ?? Date.now()) : null, row.n);
    const conversation = this.conversationOf(this.row(id));
    this.log.info("team.conversation_archived", { conversation: id, by, archived });
    this.emit({ type: "conversation", conversation });
    this.changed();
    return conversation;
  }

  // ---------------------------------------------------------------- status lines

  setStatus(member: string, line: { state: MemberState; text: string; conversationId?: string }): MemberStatusLine {
    if (!this.memberIds().includes(member)) throw new TeamError(`No member "${member}".`);
    if (!(MEMBER_STATES as readonly string[]).includes(line.state)) throw new TeamError(`state is one of: ${MEMBER_STATES.join(", ")}.`);
    const text = line.text?.trim().replace(/\s+/g, " ") ?? "";
    if (!text) throw new TeamError("A status line needs text: one short line on what you are doing.");
    if (/[|·]/.test(text)) throw new TeamError("A status line may not hold | or ·.");
    if (line.conversationId) this.row(line.conversationId);
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO member_status (member, state, text, conversation, at) VALUES (?, ?, ?, ?, ?)")
      .run(member, line.state, clip(text, 140), line.conversationId?.toUpperCase() ?? null, Date.now());
    this.changed();
    return this.statusOfRow(this.db.prepare("SELECT * FROM member_status WHERE id = ?").get(Number(lastInsertRowid)) as unknown as StatusRow);
  }

  statusOf(member: string): MemberStatusLine | undefined {
    const row = this.db.prepare("SELECT * FROM member_status WHERE member = ? ORDER BY id DESC LIMIT 1").get(member) as StatusRow | undefined;
    return row ? this.statusOfRow(row) : undefined;
  }

  // ---------------------------------------------------------------- the Lead's catch-up

  cursor(): { message: number; status: number } {
    const line = this.db.prepare("SELECT message, status FROM lead_cursor WHERE key = 'lead'").get() as { message: number; status: number } | undefined;
    return line ?? { message: 0, status: 0 };
  }

  setCursor(next: { message: number; status: number }): void {
    this.db
      .prepare("INSERT INTO lead_cursor (key, message, status) VALUES ('lead', ?, ?) ON CONFLICT (key) DO UPDATE SET message = MAX(message, excluded.message), status = MAX(status, excluded.status)")
      .run(next.message, next.status);
  }

  /** What the Lead has not seen since `cursor`: messages it wasn't sent and did not send, from open conversations and
   * ones active in the last day, and other members' status changes. At most `limit` messages, each clipped. */
  unseen(cursor: { message: number; status: number }, options: { limit?: number; clip?: number; now?: number } = {}): CatchUpDigest {
    const lead = this.lead;
    const limit = options.limit ?? 40;
    const max = options.clip ?? 600;
    const since = (options.now ?? Date.now()) - DAY;
    const top = (this.db.prepare("SELECT COALESCE(MAX(n), 0) n FROM team_messages").get() as { n: number }).n;
    const topStatus = (this.db.prepare("SELECT COALESCE(MAX(id), 0) n FROM member_status").get() as { n: number }).n;
    const items = (
      this.db
        .prepare('SELECT m.* FROM team_messages m JOIN conversations c ON c.n = m.conversation WHERE m.n > ? AND m.n <= ? AND m."from" != ? AND (c.status != \'done\' OR c.updated_at > ?) ORDER BY m.n')
        .all(cursor.message, top, lead, since) as unknown as MessageRow[]
    ).filter((r) => !(JSON.parse(r.to) as string[]).includes(lead));
    const newest = items.slice(-limit);
    const older: Record<string, number> = {};
    for (const r of items.slice(0, Math.max(0, items.length - limit))) older[`C-${r.conversation}`] = (older[`C-${r.conversation}`] ?? 0) + 1;
    const statuses = (this.db.prepare("SELECT * FROM member_status WHERE id > ? AND id <= ? AND member != ? ORDER BY id").all(cursor.status, topStatus, lead) as unknown as StatusRow[]).map((r) =>
      this.statusOfRow(r),
    );
    return {
      messages: newest.map((r) => {
        const m = this.messageOf(r);
        return { ...m, text: clip(m.text, max) };
      }),
      older,
      statuses,
      next: { message: top, status: topStatus },
    };
  }

  shutdown(): void {
    this.closed = true;
  }
}
