import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TicketGate } from "@tsf/shared";
import type { InputMode, QuestionDraft } from "./telegram-questions.ts";

export const newKey = () => randomBytes(9).toString("base64url");
export const GATE_REFRESH_MS = 47 * 60 * 60 * 1000;
export const TELEGRAM_DELETE_LIMIT_MS = 48 * 60 * 60 * 1000;

// Twelve ASCII characters leave enough room for the full ticket ID in callback_data.
export function telegramGateKey(gate: TicketGate): string {
  if (gate.command) return gate.command.key;
  // Origin badges may be added after delivery. Existing reply buttons still refer to the same options.
  const questions = gate.questions?.map((q) => ({
    ...q, options: q.options.map(({ origin, ...option }) => option),
  }));
  return createHash("sha256")
    .update(JSON.stringify([gate.askedAt, gate.commit, gate.kind ?? "approval", gate.question, questions]))
    .digest("base64url")
    .slice(0, 12);
}

export interface TelegramGateRef {
  chatId: number;
  ticketId: string;
  key: string;
}

interface TelegramGateRequest extends TelegramGateRef {
  refreshAt: number | null;
}

interface TelegramGateMessage extends TelegramGateRef {
  messageId: number;
  sentAt: number;
  fromUser: number;
}

const requestColumns = "chat_id AS chatId, ticket_id AS ticketId, gate_key AS key, refresh_at AS refreshAt";
const messageColumns = "chat_id AS chatId, ticket_id AS ticketId, gate_key AS key, message_id AS messageId, sent_at AS sentAt, from_user AS fromUser";

export class TelegramGateStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  ensure(ref: TelegramGateRef): void {
    this.db.prepare("INSERT OR IGNORE INTO telegram_gate_requests (chat_id, ticket_id, gate_key) VALUES (?, ?, ?)")
      .run(ref.chatId, ref.ticketId, ref.key);
  }

  request(ref: TelegramGateRef): TelegramGateRequest | undefined {
    return this.db.prepare(`SELECT ${requestColumns} FROM telegram_gate_requests WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?`)
      .get(ref.chatId, ref.ticketId, ref.key) as TelegramGateRequest | undefined;
  }

  requests(): TelegramGateRequest[] {
    return this.db.prepare(`SELECT ${requestColumns} FROM telegram_gate_requests`).all() as unknown as TelegramGateRequest[];
  }

  refreshAt(ref: TelegramGateRef, at: number): void {
    this.db.prepare("UPDATE telegram_gate_requests SET refresh_at = ? WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?")
      .run(at, ref.chatId, ref.ticketId, ref.key);
  }

  awaiting(chatId: number) {
    return this.db.prepare(`SELECT ${requestColumns}, input_mode AS mode FROM telegram_gate_requests WHERE chat_id = ? AND awaiting = 1`)
      .get(chatId) as (TelegramGateRequest & { mode: InputMode | null }) | undefined;
  }

  setAwaiting(chatId: number, ref?: TelegramGateRef, mode?: InputMode): void {
    this.db.prepare("UPDATE telegram_gate_requests SET awaiting = 0, input_mode = NULL WHERE chat_id = ? AND awaiting = 1").run(chatId);
    if (ref) {
      this.db.prepare("UPDATE telegram_gate_requests SET awaiting = 1, input_mode = ? WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?")
        .run(mode ?? null, chatId, ref.ticketId, ref.key);
    }
  }

  draft(ref: TelegramGateRef): QuestionDraft | undefined {
    const row = this.db.prepare("SELECT draft FROM telegram_gate_requests WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?")
      .get(ref.chatId, ref.ticketId, ref.key) as { draft: string | null } | undefined;
    return row?.draft ? JSON.parse(row.draft) : undefined;
  }

  byDraft(chatId: number, token: string): TelegramGateRef | undefined {
    return this.db.prepare(`SELECT ${requestColumns} FROM telegram_gate_requests WHERE chat_id = ? AND json_extract(draft, '$.token') = ?`)
      .get(chatId, token) as TelegramGateRef | undefined;
  }

  saveDraft(ref: TelegramGateRef, draft: QuestionDraft): void {
    draft.token = newKey();
    this.db.prepare("UPDATE telegram_gate_requests SET draft = ? WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?")
      .run(JSON.stringify(draft), ref.chatId, ref.ticketId, ref.key);
  }

  saveDetails(chatId: number, text: string): string {
    const id = newKey();
    this.db.prepare("INSERT INTO telegram_details (id, chat_id, body) VALUES (?, ?, ?)").run(id, chatId, text);
    return id;
  }

  details(chatId: number, id: string): string | undefined {
    const row = this.db.prepare("SELECT body FROM telegram_details WHERE chat_id = ? AND id = ?").get(chatId, id);
    return row?.body as string | undefined;
  }

  messages(ref: TelegramGateRef): TelegramGateMessage[] {
    return this.db.prepare(`SELECT ${messageColumns} FROM telegram_gate_messages WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?`)
      .all(ref.chatId, ref.ticketId, ref.key) as unknown as TelegramGateMessage[];
  }

  track(ref: TelegramGateRef, messageId: number, sentAt: number, fromUser = false): void {
    this.ensure(ref);
    this.db.prepare(`INSERT INTO telegram_gate_messages (chat_id, ticket_id, gate_key, message_id, sent_at, from_user)
                     VALUES (?, ?, ?, ?, ?, ?)
                     ON CONFLICT (chat_id, message_id) DO UPDATE SET ticket_id = excluded.ticket_id, gate_key = excluded.gate_key`)
      .run(ref.chatId, ref.ticketId, ref.key, messageId, sentAt, fromUser ? 1 : 0);
  }

  forgetMessage(chatId: number, messageId: number): void {
    this.db.prepare("DELETE FROM telegram_gate_messages WHERE chat_id = ? AND message_id = ?").run(chatId, messageId);
  }

  forgetRequest(ref: TelegramGateRef): void {
    this.db.prepare("DELETE FROM telegram_gate_requests WHERE chat_id = ? AND ticket_id = ? AND gate_key = ?")
      .run(ref.chatId, ref.ticketId, ref.key);
  }
}
