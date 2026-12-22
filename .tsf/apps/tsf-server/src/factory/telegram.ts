// TelegramService connects the private board chat to TSF. Views and draft transitions are independent of transport.
import { constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  TICKET_PRIORITIES, canCancelTicket, formatGateQuestions, slug,
  type DeployTargetStatus, type Ticket, type TicketPriority, type TicketStatus,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";
import { IMAGE_FILE, imagesDir } from "../images/index.ts";
import type { AgentService } from "./agent.ts";
import type { Bus } from "./bus.ts";
import type { CommandService } from "./commands.ts";
import type { DeployService } from "./deploy.ts";
import type { SettingsStore } from "./settings.ts";
import { GATE_REFRESH_MS, TELEGRAM_DELETE_LIMIT_MS, TelegramGateStore, newKey, telegramGateKey, type TelegramGateRef } from "./telegram-gates.ts";
import {
  back, board, button, clipButton, gateActions, home, localCommitPreview, macActions, macCard, macStatus, mainMenu,
  newTicketCard, open, proofActions, proofCard, shortcutCommands, shortcuts, ticketCard, ticketList, type Card, type TicketDraft,
} from "./telegram-views.ts";
import { addText, changeDraft, questionCard, startDraft, type InputMode, type QuestionDraft } from "./telegram-questions.ts";
import { TicketError, type TicketStore } from "./tickets.ts";

export const TELEGRAM_TOKEN_ENV = "TELEGRAM_BOT_TOKEN";

export interface TelegramButton {
  text: string;
  data: string;
}

/** Rows of inline buttons; Telegram caps `callback_data` at 64 bytes. */
export type TelegramKeyboard = TelegramButton[][];
type ReplyKeyboard = "menu" | "remove";

export interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  text?: string;
  from?: TelegramUser;
  chat: TelegramChat;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: {
    message_id: number;
    chat: TelegramChat;
    date?: number;
    edit_date?: number;
    text?: string;
    caption?: string;
  };
}

export type TelegramSentMessage = Pick<TelegramMessage, "message_id" | "date">;

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramBotCommand {
  command: string;
  description: string;
}

/** The Bot API surface the service uses; tests inject a fake. */
export interface TelegramApi {
  getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TelegramUpdate[]>;
  sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard, reply?: ReplyKeyboard): Promise<TelegramSentMessage>;
  showProof(chatId: number, image: File, card: Card, messageId?: number): Promise<void>;
  deleteMessage(chatId: number, messageId: number): Promise<void>;
  editMessage?(chatId: number, messageId: number, text: string, buttons?: TelegramKeyboard): Promise<void>;
  setMyCommands?(commands: TelegramBotCommand[]): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
}

const BOT_COMMANDS: TelegramBotCommand[] = [
  { command: "menu", description: "🏠 Показать кнопки" },
  { command: "decisions", description: "📥 Что ждёт решения" },
  { command: "macbook", description: "💻 Состояние MacBook" },
  { command: "cancel", description: "✖ Отменить ввод" },
  { command: "start", description: "Открыть главное меню" },
  { command: "board", description: "Сводка по доске и MacBook" },
  { command: "tickets", description: "Список тикетов по статусам" },
  { command: "new", description: "Создать новый тикет" },
  { command: "deploy", description: "Проверить очередь перед выкладкой" },
  { command: "probe", description: "Проверить доступность MacBook" },
  { command: "help", description: "Справка по командам" },
];

/** The real Bot API over fetch. Long polling needs no public URL. Error messages never include the token. */
export function createTelegramApi(token: string): TelegramApi {
  const base = `https://api.telegram.org/bot${token}`;
  const post = async (method: string, body: Record<string, unknown> | FormData, signal: AbortSignal): Promise<unknown> => {
    const res = await fetch(`${base}/${method}`, {
      method: "POST",
      ...(body instanceof FormData ? { body } : {
        headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }),
      signal,
    });
    if (!res.ok) {
      let description = "";
      try {
        description = ((await res.json()) as { description?: string }).description ?? "";
      } catch {
        // Not JSON: the status is enough.
      }
      throw new Error(`Telegram ${method} failed: ${res.status}${description ? ` ${description}` : ""}`);
    }
    return ((await res.json()) as { result?: unknown }).result;
  };
  const replyMarkup = (buttons?: TelegramKeyboard) =>
    buttons?.length
      ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } }
      : {};
  return {
    async getUpdates(offset, timeoutSec, signal) {
      const timeout = timeoutSec > 0 ? Math.min(timeoutSec, 50) : 0;
      const limit = timeout ? (timeout + 15) * 1000 : 15_000;
      const res = await post(
        "getUpdates",
        { offset, timeout, allowed_updates: ["message", "callback_query"] },
        AbortSignal.any([signal, AbortSignal.timeout(limit)]),
      );
      return Array.isArray(res) ? (res as TelegramUpdate[]) : [];
    },
    async sendMessage(chatId, text, buttons, reply) {
      return await post(
        "sendMessage",
        {
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          // Telegram accepts just one reply_markup per message.
          ...(reply ? { reply_markup: reply === "remove" ? { remove_keyboard: true } :
            { keyboard: shortcuts.map(row => row.map(text => ({ text }))), resize_keyboard: true, is_persistent: false } }
            : replyMarkup(buttons)),
        },
        AbortSignal.timeout(15_000),
      ) as TelegramSentMessage;
    },
    async showProof(chatId, image, card, messageId) {
      const upload = async (type: "photo" | "animation" | "document") => {
        const form = new FormData();
        form.set("chat_id", String(chatId));
        form.set("reply_markup", JSON.stringify(replyMarkup(card.buttons).reply_markup));
        form.set(type, image);
        const method = { photo: "sendPhoto", animation: "sendAnimation", document: "sendDocument" }[type];
        if (messageId === undefined) {
          form.set("caption", card.text);
        } else {
          form.set("message_id", String(messageId));
          form.set("media", JSON.stringify({ type, media: `attach://${type}`, caption: card.text }));
        }
        await post(messageId === undefined ? method : "editMessageMedia", form, AbortSignal.timeout(30_000));
      };
      try {
        await upload(image.type === "image/gif" ? "animation" : "photo");
      } catch (error) {
        const message = (error as Error).message;
        if (/message is not modified/i.test(message)) return;
        // Very tall screenshots and some image formats cannot be sent as Telegram photos.
        if (!/failed: (400|413)\b/.test(message)) throw error;
        await upload("document");
      }
    },
    async deleteMessage(chatId, messageId) {
      await post("deleteMessage", { chat_id: chatId, message_id: messageId }, AbortSignal.timeout(15_000));
    },
    async editMessage(chatId, messageId, text, buttons) {
      try {
        await post(
          "editMessageText",
          {
            chat_id: chatId,
            message_id: messageId,
            text,
            link_preview_options: { is_disabled: true },
            reply_markup: replyMarkup(buttons).reply_markup ?? { inline_keyboard: [] },
          },
          AbortSignal.timeout(15_000),
        );
      } catch (err) {
        // Pressing Refresh when nothing changed returns 400 "message is not modified": ignore cleanly.
        if (!/message is not modified/i.test(String((err as Error)?.message ?? err))) throw err;
      }
    },
    async setMyCommands(commands) {
      await post("setMyCommands", { commands }, AbortSignal.timeout(15_000));
    },
    async answerCallback(callbackId, text) {
      await post("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) }, AbortSignal.timeout(15_000));
    },
  };
}

const STATUS_ALIASES: Record<string, TicketStatus> = {
  queue: "queue",
  очередь: "queue",
  plan: "plan",
  план: "plan",
  in_progress: "in_progress",
  работа: "in_progress",
  review: "review",
  waiting: "review",
  ревью: "review",
  ответ: "review",
  ожидание: "review",
  pending_deploy: "pending_deploy",
  деплой: "pending_deploy",
  done: "done",
  готово: "done",
  cancelled: "cancelled",
  отменённые: "cancelled",
  отмененные: "cancelled",
};

const HELP = [
  "📥 /decisions — запросы к вам",
  "📋 /board — доска и статусы",
  "/tickets [статус] — активные или колонка",
  "/ticket <id> — карточка, пруфы и отмена тикета",
  "/tickets отменённые — отменённые тикеты",
  "➕ /new — заголовок и описание одним сообщением",
  "💻 /macbook — очередь и связь",
  "/probe — проверить MacBook",
  "/deploy — просмотр перед выкладкой",
  "/cancel — отменить ввод",
  "/start или /menu — показать кнопки",
].join("\n");

type Wizard = { step: "text"; priority: TicketPriority } | { step: "review"; draft: TicketDraft };
type Pending = Ticket & { gate: NonNullable<Ticket["gate"]> };
const STALE = "Запрос уже закрыт или обновлён";

interface TelegramServiceOptions {
  settings: SettingsStore;
  tickets: TicketStore;
  commands: CommandService;
  deploy: DeployService;
  db: DatabaseSync;
  bus: Bus;
  /** Late-bound: the agent service exists only after the harness opens. */
  agent(): AgentService;
  log: LoggerLike;
  dataDir: string;
  /** The bot token; defaults to TELEGRAM_BOT_TOKEN from the root .env. */
  token?: string;
  /** A stand-in Bot API client, for tests. */
  api?: TelegramApi;
}

/** Bot API messages top out at 4096 characters: split at a newline when one is close, else at a space. */
function chunks(text: string, size = 4000): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size / 2) cut = rest.lastIndexOf(" ", size);
    if (cut < size / 2) cut = size;
    if (/[\ud800-\udbff]/.test(rest[cut - 1])) cut--;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) out.push(rest);
  return out.length ? out : [""];
}

// Keep indentation and whitespace across message boundaries in long scripts and here documents.
function commandParts(text: string): string[] {
  const parts: string[] = [];
  while (text.length > 3900) {
    let cut = text.lastIndexOf("\n", 3899) + 1;
    if (cut < 1500) cut = /[\ud800-\udbff]/.test(text[3899]) ? 3899 : 3900;
    parts.push(text.slice(0, cut));
    text = text.slice(cut);
  }
  parts.push(text);
  return parts.length === 1 ? parts : parts.map((part, i) => `Часть ${i + 1} из ${parts.length}\n${part}`);
}

export class TelegramService {
  private readonly settings: SettingsStore;
  private readonly tickets: TicketStore;
  private readonly commands: CommandService;
  private readonly deploy: DeployService;
  private readonly agent: () => AgentService;
  private readonly log: LoggerLike;
  private readonly token: string;
  private readonly injected?: TelegramApi;
  private readonly offsetFile: string;
  private readonly proofDir: string;
  private readonly gates: TelegramGateStore;
  private readonly unsubscribeTickets: () => void;
  private gateWork = Promise.resolve();
  private readonly pendingDecisions = new Set<Promise<void>>();
  private stopped = false;
  private client?: TelegramApi;
  private offset = 0;
  private controller?: AbortController;
  private unsubscribe?: () => void;
  private warnedNoToken = false;
  private commandsRegistered = false;
  private lastBoardDeployKey: string | null = null;
  private readonly wizards = new Map<number, Wizard>();
  private readonly deployReviews = new Map<number, { key: string; snapshot: string; head: string }>();
  private cancelReview?: { key: string; chatId: number; id: string; snapshot: string; from: string };
  private keyboardChat?: number;
  private probing = false;

  constructor(opts: TelegramServiceOptions) {
    this.settings = opts.settings;
    this.tickets = opts.tickets;
    this.commands = opts.commands;
    this.deploy = opts.deploy;
    this.agent = opts.agent;
    this.log = opts.log;
    this.injected = opts.api;
    this.token = (opts.token ?? process.env[TELEGRAM_TOKEN_ENV] ?? "").trim();
    this.offsetFile = join(opts.dataDir, "telegram-offset.json");
    this.proofDir = imagesDir(opts.dataDir);
    this.gates = new TelegramGateStore(opts.db);
    this.unsubscribeTickets = opts.bus.onFrame((frame) => {
      if (frame.type === "ticket") this.registerRequest(frame.ticket);
      if (frame.type === "ticket" || frame.type === "ticket.deleted") void this.reconcileGateMessages();
    });
    this.loadOffset();
  }

  /** Begin following settings: the poll loop runs while telegram.enabled and a token are both present. */
  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.settings.subscribe(() => this.sync());
    this.sync();
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribeTickets();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.halt();
  }

  async settle(): Promise<void> {
    await Promise.all(this.pendingDecisions);
    await this.gateWork;
  }

  private registerRequest(ticket: Ticket): void {
    const request = ticket.gate?.status === "pending" ? ticket.gate.command :
      ticket.localCommit?.status === "pending" ? ticket.localCommit : undefined;
    if (!request) return;
    const chatId = this.notifyTarget();
    if (!chatId) return;
    const ref = { chatId, ticketId: ticket.id, key: request.key };
    this.gates.ensure(ref);
    if (this.gates.request(ref)?.refreshAt === null) this.gates.refreshAt(ref, Date.now());
  }

  /** One batch of updates, handled in order. Tests drive the bot with this; so does the loop. */
  async pollOnce(signal?: AbortSignal): Promise<number> {
    const api = this.api();
    if (!api) return 0;
    const updates = await api.getUpdates(this.offset, signal ? 25 : 0, signal ?? new AbortController().signal);
    let handled = 0;
    for (const update of updates) {
      if (update.update_id < this.offset) continue;
      this.offset = update.update_id + 1;
      this.saveOffset();
      try {
        await this.handle(update);
        handled++;
      } catch (error) {
        this.log.warn("telegram.update_failed", { updateId: update.update_id, error: this.redact(String((error as Error)?.message ?? error)) });
      }
    }
    return handled;
  }

  /** A ticket reached Waiting for Human with a pending gate: ask approval or structured developer answers. */
  async notifyAskApproval(ticketId: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const ticket = this.tickets.get(ticketId);
    if (!ticket?.gate || ticket.gate.status !== "pending") return;
    const ref = { chatId: target, ticketId, key: telegramGateKey(ticket.gate) };
    this.gates.ensure(ref);
    if (this.gates.request(ref)?.refreshAt === null) this.gates.refreshAt(ref, Date.now());
    await this.reconcileGateMessages();
  }

  /** Reconcile persisted messages against the same tickets used by the web UI. */
  reconcileGateMessages(now = Date.now()): Promise<void> {
    const work = this.gateWork.then(async () => {
      const target = this.notifyTarget();
      const api = this.api();
      if (this.stopped || target === undefined || !api) return;
      for (const ref of this.gates.requests()) {
        try {
          const pending = this.pendingNotice(ref);
          const refresh = ref.chatId === target && ref.refreshAt !== null && ref.refreshAt <= now;
          if (pending && !refresh) continue;

          for (const msg of this.gates.messages(ref)) {
            await this.retireGateMessage(api, msg.chatId, msg.messageId, msg.sentAt, now, Boolean(msg.fromUser));
            this.gates.forgetMessage(msg.chatId, msg.messageId);
          }

          const notice = this.pendingNotice(ref);
          if (!notice) {
            this.gates.forgetRequest(ref);
          } else if (refresh) {
            const sentAt = await this.sendGateText(ref, notice.text, notice.buttons);
            this.gates.refreshAt(ref, sentAt + GATE_REFRESH_MS);
          }
        } catch (error) {
          this.log.warn("telegram.gate_sync_failed", { ticketId: ref.ticketId, error: this.redact(String((error as Error)?.message ?? error)) });
        }
      }
    });
    this.gateWork = work.catch((error) => {
      this.log.warn("telegram.gate_sync_failed", { error: this.redact(String((error as Error)?.message ?? error)) });
    });
    return this.gateWork;
  }

  private pendingGate(ref: TelegramGateRef): Pending | undefined {
    const t = this.tickets.get(ref.ticketId);
    const gate = t?.gate;
    return t && t.status === "review" && gate?.status === "pending" && telegramGateKey(gate) === ref.key ? { ...t, gate } : undefined;
  }

  private pendingNotice(ref: TelegramGateRef): Card | undefined {
    const current = this.tickets.get(ref.ticketId);
    const local = current?.localCommit;
    if (current && local?.status === "pending" && local.key === ref.key) {
      return {
        text: `📝 Слияние приостановлено\n${current.title} — локальных файлов ${local.files.length}`,
        buttons: [...gateActions(current), ...proofActions(current), [open(current.id), home]],
      };
    }
    const ticket = this.pendingGate(ref);
    if (!ticket) return;
    const { gate } = ticket;
    const awaiting = this.gates.awaiting(ref.chatId);
    if (awaiting?.key === ref.key && awaiting.ticketId === ref.ticketId) {
      return this.inputCard(ticket, awaiting.mode ?? (gate.kind === "question" ? "all" : "feedback"));
    }
    const draft = this.gates.draft(ref);
    if (draft && gate.questions?.length) return questionCard(ticket.id, ticket.title, gate.questions, draft);
    const title = gate.command ? "⌨️ Запрос команды" : gate.kind === "question" ? "💬 Ждёт ответа" : "🔎 Готово к слиянию";
    const text = `${title}: ${ticket.title}` + (gate.question ? `\n${clipButton(gate.question, 140)}` : "");
    return { text, buttons: [...gateActions(ticket), ...proofActions(ticket), [open(ticket.id), home]] };
  }

  private inputCard(ticket: Pending, mode: InputMode): Card {
    const { gate, id } = ticket;
    const key = telegramGateKey(gate);
    const prompts = {
      feedback: `Что поправить в тикете ${id}?`,
      all: `${formatGateQuestions(gate)}\n\nПришли ответы одним сообщением.`,
      custom: "✍️ Напишите свой ответ на этот вопрос.",
      note: "💬 Напишите общий комментарий к ответам.",
    };
    return { text: prompts[mode], buttons: [[button("✖ Отмена", `gc:${id}:${key}`)]] };
  }

  private async sendGateText(ref: TelegramGateRef, text: string, buttons: TelegramKeyboard, hideKeyboard = false): Promise<number> {
    const api = this.api();
    if (!api) throw new Error("Telegram unavailable");
    const parts = this.pendingGate(ref)?.gate.command ? commandParts(text) : chunks(text);
    let firstSentAt: number | undefined;
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const message = await api.sendMessage(ref.chatId, part, last && !hideKeyboard ? buttons : undefined,
        last && hideKeyboard ? "remove" : undefined);
      const sentAt = message.date * 1000;
      this.gates.track(ref, message.message_id, sentAt);
      firstSentAt ??= sentAt;
    }
    return firstSentAt ?? Date.now();
  }

  private async retireGateMessage(api: TelegramApi, chatId: number, messageId: number, sentAt: number, now: number, fromUser = false): Promise<void> {
    if (now - sentAt < TELEGRAM_DELETE_LIMIT_MS) {
      try {
        await api.deleteMessage(chatId, messageId);
        return;
      } catch (error) {
        const detail = String((error as Error)?.message ?? error);
        if (/message to delete not found/i.test(detail)) return;
        if (!/message can't be deleted/i.test(detail)) throw error;
      }
    }
    if (fromUser || !api.editMessage) return;
    try {
      await api.editMessage(chatId, messageId, "Устарело");
    } catch (error) {
      if (!/message to edit not found/i.test(String((error as Error)?.message ?? error))) throw error;
    }
  }

  /** Keep the original text reachable even after a restart. Short messages need no extra storage. */
  private async notice(chatId: number, summary: string, body: string | undefined, actions: TelegramKeyboard = []): Promise<void> {
    const buttons = [...actions];
    if (body && body !== summary) {
      const key = this.gates.saveDetails(chatId, body);
      buttons.unshift([button("ℹ️ Подробнее", `details:${key}`)]);
    }
    await this.send(chatId, summary, buttons.length ? buttons : undefined);
  }

  private async notifyTicketDeploy(ticketId: string, upstream: boolean, summary?: string): Promise<void> {
    const target = this.notifyTarget();
    const ticket = this.tickets.get(ticketId);
    if (!target || !ticket || (ticket.status !== "done" && ticket.status !== "pending_deploy")) return;
    const done = ticket.status === "done";
    const title = upstream ? "Обновление оригинала" : ticket.title;
    const first = done ? `✅ ${title} — на MacBook` : `📦 ${title} — ждёт выкладки на MacBook`;
    const full = [summary?.trim(), ticket.deployError].filter(Boolean).join("\n\n");
    const text = full ? `${first}\n${clipButton(full, 130)}` : first;
    const key = done ? `deployed:${ticket.deployedCommit ?? ticketId}` : `pending:${ticketId}:${ticket.mergedCommit}`;
    if (this.lastBoardDeployKey === key) return;
    await this.safely(async () => {
      await this.notice(target, text, full && !text.includes(full) ? full : undefined, [[open(ticketId), button("💻 MacBook", "m:mac")]]);
      this.lastBoardDeployKey = key;
    });
  }

  async notifyUpstreamAutoDeploy(ticketId: string, summary?: string): Promise<void> {
    await this.notifyTicketDeploy(ticketId, true, summary);
  }

  async notifyMergeDeploy(ticketId: string): Promise<void> {
    await this.notifyTicketDeploy(ticketId, false);
  }

  async notifyBoardDeploy(): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const st = this.deploy.status();
    if (!st.pendingCount && !st.lastDeployedCommit) return;
    const key = st.pendingCount ? `pending:${st.pendingCount}:${st.reachable}:${st.lastError ?? ""}` : `deployed:${st.lastDeployedCommit}`;
    if (this.lastBoardDeployKey === key) return;
    const text = st.pendingCount
      ? `${macStatus(st)}\n${st.lastError && st.reachable ? "⚠️ Выкладка не прошла. " : ""}Ждут выкладки — ${st.pendingCount}`
      : `✅ Выкладка завершена\nMacBook обновлён до ${st.lastDeployedCommit!.slice(0, 9)}`;
    await this.safely(async () => {
      await this.notice(target, text, st.lastError ?? undefined, [macActions()]);
      this.lastBoardDeployKey = key;
    });
  }

  async notifyReachability(st: DeployTargetStatus): Promise<void> {
    const target = this.notifyTarget();
    if (!target || this.probing) return;
    const text = st.reachable ? "🟢 MacBook снова онлайн" : "💻 MacBook офлайн";
    await this.safely(() => this.send(target, text + (st.pendingCount ? `\nЖдут выкладки — ${st.pendingCount}` : ""), [macActions()]));
  }

  async requestLearningApproval(ticketId: string, description: string) {
    const target = this.notifyTarget();
    if (!target) return;
    await this.safely(() => this.notice(target, `📚 Анализ уроков\nОткройте ${ticketId} в TSF → Запрос к человеку.`, description, [[open(ticketId), home]]));
  }

  async sendToOwner(text: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) throw new Error("Telegram is off: enable telegram.enabled in settings and set TELEGRAM_BOT_TOKEN in the root .env.");
    const short = text.length <= 180 && text.split("\n").length <= 2 ? text : clipButton(text, 180);
    await this.notice(target, short, text);
  }

  /** Whether anything would be sent: the bot runs and the engineer is known. */
  configured(): boolean {
    const s = this.settings.get().telegram;
    return s.enabled && s.userId !== null && (this.injected !== undefined || this.token !== "");
  }

  private sync(): void {
    const on = this.settings.get().telegram.enabled;
    if (on && !this.token && !this.injected) {
      if (!this.warnedNoToken) {
        this.warnedNoToken = true;
        this.log.warn("telegram.no_token", { hint: `Set ${TELEGRAM_TOKEN_ENV} in the root .env.` });
      }
      this.halt();
      return;
    }
    if (on && !this.controller) {
      for (const meta of this.tickets.list()) {
        if (meta.localCommitStatus === "pending" || (meta.gateKind === "command" && meta.gateStatus === "pending")) {
          this.registerRequest(this.tickets.get(meta.id)!);
        }
      }
      const controller = new AbortController();
      this.controller = controller;
      this.log.info("telegram.started", {});
      if (!this.commandsRegistered) {
        this.commandsRegistered = true;
        const api = this.api();
        if (api?.setMyCommands) void this.safely(() => api.setMyCommands!(BOT_COMMANDS));
      }
      void this.loop(controller.signal);
    } else if (!on) {
      this.halt();
    }
  }

  private halt(): void {
    if (!this.controller) return;
    this.controller.abort();
    this.controller = undefined;
    this.log.info("telegram.stopped", {});
  }

  private async loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.reconcileGateMessages();
        if (signal.aborted) break;
        const handled = await this.pollOnce(signal);
        if (!handled) await this.sleep(1000, signal);
      } catch (error) {
        if (signal.aborted) break;
        this.log.warn("telegram.poll_failed", { error: this.redact(String((error as Error)?.message ?? error)) });
        await this.sleep(3000, signal);
      }
    }
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  private api(): TelegramApi | undefined {
    if (this.injected) return this.injected;
    if (!this.token) return undefined;
    this.client ??= createTelegramApi(this.token);
    return this.client;
  }

  private notifyTarget(): number | undefined {
    const s = this.settings.get().telegram;
    if (!s.enabled || s.userId === null) return undefined;
    if (!this.api()) return undefined;
    return s.userId;
  }

  private async handle(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) return this.onCallback(update.callback_query);
    if (update.message) return this.onMessage(update.message);
  }

  private async show(chatId: number, card: Card, message?: TelegramCallbackQuery["message"], ref?: TelegramGateRef) {
    await this.render(chatId, card.text, card.buttons, message?.message_id, ref, message?.date);
  }

  private async keyboard(chatId: number, text: string, mode: ReplyKeyboard) {
    const message = await this.api()!.sendMessage(chatId, text, undefined, mode);
    if (mode === "menu" && this.keyboardChat !== chatId) {
      this.keyboardChat = chatId;
      this.saveOffset();
    }
    return message;
  }

  private async showMenu(chatId: number, message?: TelegramCallbackQuery["message"]) {
    const card = mainMenu(this.tickets.list(), this.deploy.status());
    if (!message || this.keyboardChat !== chatId) {
      await this.keyboard(chatId, card.text + "\n/help — справка", "menu");
      return;
    }
    await this.show(chatId, card, message);
  }

  private async onMessage(msg: TelegramMessage): Promise<void> {
    const from = msg.from?.id;
    const chatId = msg.chat.id;
    if (from === undefined) return;
    const text = (msg.text ?? "").trim();
    const owner = this.settings.get().telegram.userId;
    if (owner === null) {
      if (/^\/start(@\w+)?$/.test(text)) {
        await this.send(chatId, `Это бот доски LearnHarness.\nТвой Telegram id: ${from}\nВпиши его в settings.json в telegram.userId.`);
      }
      return;
    }
    if (from !== owner || chatId !== owner || msg.chat.type !== "private") return;
    if (!text) return this.send(chatId, "Пришлите текст или выберите действие.", [[home]]);
    const ref = this.gates.awaiting(chatId);
    const wizard = this.wizards.get(chatId);
    const shortcut = shortcutCommands.get(text);
    const [raw, ...rest] = (shortcut ?? text).split(/\s+/);
    const cmd = raw.replace(/@\w+$/, "");
    if (cmd.startsWith("/") && ((!ref && !wizard) || cmd === "/ticket" || BOT_COMMANDS.some(c => "/" + c.command === cmd))) {
      // A navigation command ends text entry. The next ordinary message must never answer an old request.
      this.cancelReview = undefined;
      if (ref) this.gates.setAwaiting(chatId);
      this.wizards.delete(chatId);
      if ((ref || wizard?.step === "text") && !["/cancel", "/menu", "/start", "/new"].includes(cmd) && this.keyboardChat === chatId) {
        await this.keyboard(chatId, "Ввод отменён", "menu");
      }
      return this.onCommand(cmd, rest.join(" "), chatId);
    }
    if (wizard?.step === "text") {
      const [first, ...lines] = text.split(/\r?\n/);
      if (first.trim().length > 120) return this.send(chatId, "Сократите первую строку до 120 символов и пришлите задачу ещё раз.");
      const draft = { key: newKey(), title: first.trim(), description: lines.join("\n").trim(), priority: wizard.priority };
      this.wizards.set(chatId, { step: "review", draft });
      await this.keyboard(chatId, "📋 Проверьте тикет и приоритет", "menu");
      return this.show(chatId, newTicketCard(draft));
    }
    if (ref) return this.feedGateInput(ref, msg, text);
    if (wizard?.step === "review") return this.show(chatId, newTicketCard(wizard.draft));
    await this.showMenu(chatId);
  }

  private async onCommand(cmd: string, arg: string, chatId: number, message?: TelegramCallbackQuery["message"]) {
    const show = (view: Card) => this.show(chatId, view, message);
    switch (cmd) {
      case "/start":
      case "/menu":
      case "/cancel": return this.showMenu(chatId, message);
      case "/help": return show({ text: HELP, buttons: [[home]] });
      case "/board": return show(board(this.tickets.list(), this.deploy.status()));
      case "/decisions": return show(ticketList(this.tickets.list(), "decisions"));
      case "/tickets": return show(ticketList(this.tickets.list(), STATUS_ALIASES[arg.toLowerCase()] ?? (arg || "active")));
      case "/ticket": return this.openTicket(chatId, arg, "card", "", message);
      case "/new": return this.askTicket(chatId, "normal");
      case "/macbook": return show(macCard(this.deploy.status()));
      case "/deploy": return this.reviewDeploy(chatId, message);
      case "/probe": return this.probeNow(chatId, message);
      default: return show({ text: `Не знаю команду ${cmd}.`, buttons: [[home, button("❔ Справка", "m:help")]] });
    }
  }

  private async openTicket(chatId: number, id: string, part: string, from: string, message?: TelegramCallbackQuery["message"]) {
    const ticket = this.tickets.get(id);
    if (!ticket) return this.send(chatId, id ? `Нет тикета ${id}.` : "Укажите /ticket <id>", [[home]]);
    const key = ticket.localCommit?.status === "pending" ? ticket.localCommit.key :
      ticket.gate?.status === "pending" ? telegramGateKey(ticket.gate) : undefined;
    const ref = key ? { chatId, ticketId: ticket.id, key } : undefined;
    if (part === "cancel" && canCancelTicket(ticket)) {
      const key = newKey();
      this.cancelReview = { key, chatId, id, snapshot: JSON.stringify(ticket), from };
      return this.show(chatId, {
        text: `Отменить тикет «${ticket.title}»?\n\nЗапросы на проверку закроются. История, пруфы и ветка сохранятся.`,
        buttons: [[button("Да, отменить тикет", `xc:${key}`)], back(`t:card:${id}${from ? ":" + from : ""}`)],
      }, message, ref);
    }
    if (part === "cancel") part = "card";
    await this.show(chatId, ticketCard(ticket, part, from), message, ref);
  }

  private async confirmCancel(cb: TelegramCallbackQuery, key: string) {
    const review = this.cancelReview;
    if (!review || review.chatId !== cb.from.id || review.key !== key) return this.answer(cb.id, STALE);
    this.cancelReview = undefined;
    const ticket = this.tickets.get(review.id);
    if (!ticket || !canCancelTicket(ticket) || JSON.stringify(ticket) !== review.snapshot) return this.answer(cb.id, STALE);
    try {
      this.tickets.update(ticket.id, { status: "cancelled" });
    } catch (error) {
      if (error instanceof TicketError) return this.answer(cb.id, error.message);
      throw error;
    }
    // Keep this card while reconciliation removes the old approval and question messages.
    if (cb.message) this.gates.forgetMessage(review.chatId, cb.message.message_id);
    await this.safely(() => this.answer(cb.id, "Тикет отменён"));
    await this.openTicket(review.chatId, ticket.id, "card", review.from, cb.message);
  }

  private async showProof(cb: TelegramCallbackQuery, id: string, proofId?: string) {
    const chatId = cb.from.id;
    const ticket = this.tickets.get(id);
    if (!ticket?.proofs.length) return this.answer(cb.id, "Пруфы недоступны");
    const index = proofId === undefined ? 0 : ticket.proofs.findIndex(p => p.id === proofId);
    if (index < 0) return this.answer(cb.id, "Пруф удалён. Откройте тикет заново.");
    await this.answer(cb.id);
    const card = proofCard(ticket, index);
    const { file } = ticket.proofs[index];
    try {
      // Only a stored attachment of this ticket can be opened. Never take a path or URL from a callback.
      if (!IMAGE_FILE.test(file)) throw new Error("Invalid attachment");
      const handle = await openFile(join(this.proofDir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let image: File;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || !stat.size || stat.size > 50 * 1024 * 1024) throw new Error("Invalid attachment");
        const ext = file.split(".").at(-1);
        image = new File([await handle.readFile()], file, { type: `image/${ext === "jpg" ? "jpeg" : ext}` });
      } finally {
        await handle.close();
      }
      const messageId = proofId && cb.message?.caption !== undefined ? cb.message.message_id : undefined;
      await this.api()!.showProof(chatId, image, card, messageId);
    } catch {
      await this.send(chatId, `${card.text}\nНе удалось показать файл.`, card.buttons);
    }
  }

  private async askTicket(chatId: number, priority: TicketPriority) {
    this.gates.setAwaiting(chatId);
    this.wizards.set(chatId, { step: "text", priority });
    await this.keyboard(chatId, "➕ Пришлите задачу одним сообщением.\nПервая строка — заголовок, ниже — описание по желанию.\n/cancel — отменить", "remove");
  }

  private async onNewTicket(cb: TelegramCallbackQuery, key: string, action: string) {
    const chatId = cb.from.id;
    const wizard = this.wizards.get(chatId);
    if (wizard?.step !== "review" || key !== wizard.draft.key) return this.answer(cb.id, "Черновик уже изменён или закрыт");
    const { draft } = wizard;
    const priority = TICKET_PRIORITIES.find(p => p === action);
    if (priority) {
      draft.priority = priority;
      draft.key = newKey();
      await this.answer(cb.id);
      return this.show(chatId, newTicketCard(draft), cb.message);
    }
    if (action === "create") {
      const { title, description, priority } = draft;
      // The shared slugger strips Cyrillic. A Russian title must remain usable without a manual ID.
      const id = slug(title) ? undefined : `ticket-${draft.key.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      const ticket = this.tickets.create({ id, title, description, priority, status: "queue" });
      this.wizards.delete(chatId);
      await this.answer(cb.id);
      return this.show(chatId, { text: `✅ В очереди\n${ticket.title}`, buttons: [[open(ticket.id), home]] }, cb.message);
    }
    await this.answer(cb.id);
    if (action === "edit") return this.askTicket(chatId, draft.priority);
    this.wizards.delete(chatId);
    return this.showMenu(chatId, cb.message);
  }

  private async onCallback(cb: TelegramCallbackQuery): Promise<void> {
    const chatId = cb.from.id;
    const msg = cb.message;
    if (chatId !== this.settings.get().telegram.userId || msg?.chat.id !== chatId || msg.chat.type !== "private") {
      return this.answer(cb.id);
    }
    const raw = cb.data ?? "";
    const [kind, first, second, third] = raw.split(":");
    if (kind === "p" || kind === "pf") return this.showProof(cb, first, kind === "p" ? undefined : second);
    if (kind === "xc") return this.confirmCancel(cb, first);
    this.cancelReview = undefined;
    if (kind === "learn") return this.answer(cb.id, "Решение принимается в TSF → Запрос к человеку.");
    if (kind === "new") return this.onNewTicket(cb, first, second);
    if (kind === "q") return this.onQuestion(cb, first, second, Number(third));
    if (kind === "dp") return this.confirmDeploy(cb, first);
    if (["cv", "cr", "cd", "lv", "lc", "ld"].includes(kind)) return this.onReview(cb, kind, first, second);
    if (["ga", "gn", "gq", "gt", "gc", "ok", "gate"].includes(kind)) return this.onGateCallback(cb, chatId, kind, first, second);
    if (kind === "qa" || kind === "prio" || kind === "wiz") {
      await this.answer(cb.id, "Откройте запрос заново");
      if (kind === "qa") await this.retireCallbackMessage(msg);
      return;
    }
    await this.answer(cb.id);
    if (kind === "details") {
      const text = this.gates.details(chatId, first);
      return this.send(chatId, text ?? "Подробности недоступны.", [[home]]);
    }
    this.gates.setAwaiting(chatId);
    this.wizards.delete(chatId);
    if (kind === "t") return this.openTicket(chatId, second, first, third, msg);
    if (kind === "l") return this.show(chatId, ticketList(this.tickets.list(), first), msg);
    if (kind === "m") {
      if (first === "open") return this.openTicket(chatId, second, "card", "", msg.caption === undefined ? msg : undefined);
      if (first === "s") return this.onCommand("/tickets", second, chatId, msg);
      if (first === "error") return this.show(chatId, {
        text: this.deploy.status().lastError || "Ошибок нет.", buttons: [back("m:mac")],
      }, msg);
      const routes: Record<string, string> = {
        home: "/menu", board: "/board", tickets: "/board", decisions: "/decisions", new: "/new",
        mac: "/macbook", probe: "/probe", deploy: "/deploy", help: "/help",
      };
      if (routes[first]) return this.onCommand(routes[first], "", chatId, msg);
    }
    await this.send(chatId, "Выберите действие в меню.", [[home]]);
  }

  private async onReview(cb: TelegramCallbackQuery, kind: string, id: string, key: string) {
    const chatId = cb.from.id;
    const ticket = this.tickets.get(id);
    if (!ticket || ticket.status !== "review") return this.answer(cb.id, STALE);
    const ref = { chatId, ticketId: id, key };
    if (kind.startsWith("c")) {
      const gate = ticket.gate;
      const command = gate?.command;
      if (!command || gate?.status !== "pending" || key !== command.key) return this.answer(cb.id, STALE);
      if (kind === "cv") {
        await this.answer(cb.id);
        const { script, impact, account, cwd, branch } = command;
        const text = [
          "Выполнить команду один раз?", ticket.title, "", gate.question, impact, "",
          account, cwd, `${branch}  ${gate.commit.slice(0, 9)}`, "", "Bash", script,
        ].join("\n");
        const buttons = [[button("▶ Выполнить один раз", `cr:${id}:${key}`), button("✖ Отклонить", `cd:${id}:${key}`)], [open(id)]];
        return this.show(chatId, { text, buttons }, cb.message, ref);
      }
      this.commands.answer(id, key, kind === "cr" ? "run" : "decline");
      return this.answer(cb.id, kind === "cr" ? "Проверяю условия запуска" : "Команда отклонена");
    }
    const request = ticket.localCommit;
    if (request?.status !== "pending" || request.key !== key) return this.answer(cb.id, STALE);
    await this.answer(cb.id);
    if (kind === "lv") return this.show(chatId, localCommitPreview(ticket, request), cb.message, ref);
    // Keep polling while the deploy service serializes web and Telegram decisions.
    this.runDecision(async () => {
      try {
        const result = await this.deploy.answerLocalCommit(id, key, kind === "lc" ? "commit" : "defer");
        if (result.status !== "blocked" || this.tickets.get(id)?.localCommit?.status !== "pending") {
          await this.notice(chatId, clipButton(result.message, 150), result.message, [[open(id), home]]);
        }
      } catch (error) {
        await this.notice(chatId, "⚠️ Слияние приостановлено", this.redact((error as Error).message), [[open(id), home]]);
      }
    });
  }

  private runDecision(fn: () => Promise<void>) {
    const work = this.safely(fn);
    this.pendingDecisions.add(work);
    void work.finally(() => this.pendingDecisions.delete(work));
  }

  private async onGateCallback(cb: TelegramCallbackQuery, chatId: number, kind: string, id: string, value: string) {
    const ticket = this.tickets.get(id);
    const gate = ticket?.gate;
    const legacy = kind === "gate";
    const action = legacy ? value === "approve" ? "ga" : value === "answer" || gate?.kind === "question" ? "gq" : "gn" : kind;
    if (!ticket || ticket.status !== "review" || gate?.status !== "pending" || gate.command ||
        !(legacy ? this.legacyGateMatches(ticket, cb.message) : value === telegramGateKey(gate))) {
      await this.answer(cb.id, STALE);
      if (legacy && cb.message) await this.retireCallbackMessage(cb.message);
      return;
    }
    const key = telegramGateKey(gate);
    const ref = { chatId, ticketId: id, key };
    const pending = { ...ticket, gate };
    if (action === "gc") {
      const awaiting = this.gates.awaiting(chatId);
      if (awaiting?.key !== key || awaiting.ticketId !== id) return this.answer(cb.id, STALE);
      this.gates.setAwaiting(chatId);
      await this.answer(cb.id, "Ввод отменён");
      const draft = this.gates.draft(ref);
      if (draft) return this.showDraft(ref, pending, draft, cb.message);
      return this.openTicket(chatId, id, "card", "", cb.message);
    }
    if ((gate.kind === "question") !== (action === "gq" || action === "gt")) return this.answer(cb.id, STALE);
    this.gates.ensure(ref);
    if (legacy && cb.message) {
      const sentAt = (cb.message.date ?? 0) * 1000;
      this.gates.track(ref, cb.message.message_id, sentAt);
      if (this.gates.request(ref)?.refreshAt === null) this.gates.refreshAt(ref, sentAt + GATE_REFRESH_MS);
    }
    if (action === "ok") {
      const updated = this.tickets.answerGate(id, "approved");
      await this.safely(() => this.answer(cb.id));
      await this.agent().sendAnswer(updated, "approved");
      return;
    }
    this.wizards.delete(chatId);
    this.gates.setAwaiting(chatId);
    await this.answer(cb.id);
    if (!this.pendingGate(ref)) return;
    if (action === "ga") {
      const cfg = this.settings.get().kanban;
      const push = cfg.pushOnMerge ? `, отправит изменения в ${cfg.remote}` : "";
      const text = `🔎 ${ticket.title}\n\n${gate.question}\n\nTSF сольёт ${gate.commit.slice(0, 9)} в ${cfg.baseBranch}${push} и выложит сборку на MacBook, когда он доступен.`;
      return this.show(chatId, { text, buttons: [
        ...proofActions(ticket),
        [button("✅ Слить и выложить", `ok:${id}:${key}`)],
        [button("✍️ На доработку", `gn:${id}:${key}`), open(id)],
      ] }, cb.message, ref);
    }
    if (action === "gq" && gate.questions?.length) {
      return this.showDraft(ref, pending, this.gates.draft(ref) ?? startDraft(gate.questions), cb.message);
    }
    await this.askText(ref, pending, action === "gn" ? "feedback" : "all");
  }

  private async showDraft(ref: TelegramGateRef, ticket: Pending, draft: QuestionDraft, message?: TelegramCallbackQuery["message"]) {
    if (!this.pendingGate(ref)) return;
    this.gates.saveDraft(ref, draft);
    await this.show(ref.chatId, questionCard(ticket.id, ticket.title, ticket.gate.questions!, draft), message, ref);
  }

  private async onQuestion(cb: TelegramCallbackQuery, token: string, action: string, index: number) {
    const chatId = cb.from.id;
    const ref = this.gates.byDraft(chatId, token);
    const ticket = ref && this.pendingGate(ref);
    const questions = ticket?.gate.questions;
    const draft = ref && this.gates.draft(ref);
    if (!ref || ticket?.gate.kind !== "question" || !questions?.length || !draft) return this.answer(cb.id, STALE);
    this.wizards.delete(chatId);
    this.gates.setAwaiting(chatId);
    const summary = draft.index === questions.length;
    if (action === "submit" && summary) {
      const updated = this.tickets.answerGate(ticket.id, "answered", draft.note, draft.answers);
      await this.safely(() => this.answer(cb.id, "Ответы отправлены"));
      await this.agent().sendAnswer(updated, "answered", draft.note);
      return;
    }
    if ((action === "custom" && !summary) || (action === "note" && summary)) {
      this.gates.saveDraft(ref, draft);
      await this.answer(cb.id);
      return this.askText(ref, ticket, action);
    }
    if (!changeDraft(questions, draft, action, index)) return this.answer(cb.id, STALE);
    await this.answer(cb.id);
    await this.showDraft(ref, ticket, draft, cb.message);
  }

  private async askText(ref: TelegramGateRef, ticket: Pending, mode: InputMode) {
    if (!this.pendingGate(ref)) return;
    const { chatId } = ref;
    this.gates.setAwaiting(chatId, ref, mode);
    const card = this.inputCard(ticket, mode);
    // Telegram can remove the native keyboard or show inline controls in a single prompt.
    const hideKeyboard = this.keyboardChat === chatId;
    const prompt = card.text + (hideKeyboard ? "\n/cancel — отменить" : "");
    await this.sendGateText(ref, prompt, card.buttons, hideKeyboard);
    await this.reconcileGateMessages();
  }

  /** Older buttons carried only a ticket ID. Bind them to the text and timestamp Telegram sends with the tap. */
  private legacyGateMatches(ticket: Ticket, message: TelegramCallbackQuery["message"]): boolean {
    const gate = ticket.gate;
    const text = message?.text;
    const shownAt = message?.edit_date ?? message?.date;
    if (!gate || !text || !shownAt || shownAt < Math.floor(gate.askedAt / 1000)) return false;
    const body = text.slice(text.indexOf("\n") + 1);
    const card = text.startsWith(`${ticket.id}\n`) ? text.split("\n\nПоследние заметки:\n", 1)[0] : "";
    if (gate.kind === "question") {
      // These older buttons predate option badges, even if the request has since been annotated.
      const questions = formatGateQuestions(gate, false);
      return (text.startsWith("Ждёт ответа: ") && body === `${ticket.id}\n\n${questions.slice(0, 3500)}`) ||
        card.endsWith(`\nЖдёт ответа:\n${questions.slice(0, 1800)}`);
    }
    const commit = gate.commit.slice(0, 9);
    return (text.startsWith("Нужен апрув: ") && body === `${ticket.id}, коммит ${commit}\n${gate.question.slice(0, 1200)}`) ||
      card.endsWith(`\nНужен апрув на коммит ${commit}:\n${gate.question.slice(0, 1800)}`);
  }

  private async retireCallbackMessage(message: NonNullable<TelegramCallbackQuery["message"]>): Promise<void> {
    const api = this.api();
    if (!api) return;
    const sentAt = (message.date ?? 0) * 1000;
    await this.safely(async () => {
      await this.retireGateMessage(api, message.chat.id, message.message_id, sentAt, Date.now());
      this.gates.forgetMessage(message.chat.id, message.message_id);
    });
  }

  private async feedGateInput(ref: TelegramGateRef & { mode: InputMode | null }, msg: TelegramMessage, text: string) {
    const ticket = this.pendingGate(ref);
    if (!ticket) {
      this.gates.setAwaiting(ref.chatId);
      return;
    }
    const { chatId, mode } = ref;
    if (mode === "custom" || mode === "note") {
      const draft = this.gates.draft(ref);
      const questions = ticket.gate.questions;
      if (!draft || !questions?.length) return;
      if (mode === "custom" && text.length > 1500) {
        return this.send(chatId, "Сократите свой ответ до 1500 символов.", this.inputCard(ticket, mode).buttons);
      }
      addText(questions, draft, mode, text);
      this.gates.setAwaiting(chatId);
      this.gates.saveDraft(ref, draft);
      this.gates.track(ref, msg.message_id, msg.date * 1000, true);
      if (this.keyboardChat === chatId) {
        const receipt = await this.keyboard(chatId, "✓ Сохранено в черновике", "menu");
        this.gates.track(ref, receipt.message_id, receipt.date * 1000);
      }
      if (this.pendingGate(ref)) await this.show(chatId, questionCard(ticket.id, ticket.title, questions, draft), undefined, ref);
      return;
    }
    const decision = ticket.gate.kind === "question" ? "answered" : "needs_work";
    const updated = this.tickets.answerGate(ticket.id, decision, text);
    this.gates.setAwaiting(chatId);
    this.gates.track(ref, msg.message_id, msg.date * 1000, true);
    await this.agent().sendAnswer(updated, decision, text);
    await this.reconcileGateMessages();
    if (this.keyboardChat === chatId) await this.showMenu(chatId);
  }

  private async probeNow(chatId: number, message?: TelegramCallbackQuery["message"]) {
    this.probing = true;
    try {
      await this.show(chatId, macCard(await this.deploy.probe()), message);
    } catch (error) {
      await this.notice(chatId, "⚠️ Не удалось проверить MacBook", this.redact((error as Error).message), [macActions()]);
    } finally {
      this.probing = false;
    }
  }

  private deploySnapshot() {
    return JSON.stringify([this.deploy.status().host, this.tickets.pendingDeploy().map(t => [t.id, t.mergedCommit, t.title])]);
  }

  private async reviewDeploy(chatId: number, message?: TelegramCallbackQuery["message"]) {
    this.deployReviews.delete(chatId);
    const st = this.deploy.status();
    if (!st.pendingCount || st.deploying) return this.show(chatId, macCard(st), message);
    let head: string;
    try {
      head = await this.deploy.pendingHead();
    } catch (error) {
      return this.notice(chatId, "⚠️ Не удалось проверить сборку", this.redact((error as Error).message), [macActions()]);
    }
    const pending = this.tickets.pendingDeploy();
    if (!pending.length) return this.show(chatId, macCard(this.deploy.status()), message);
    const key = newKey();
    this.deployReviews.set(chatId, { key, head, snapshot: this.deploySnapshot() });
    const text = [
      `🚀 Выложить сборку ${head.slice(0, 9)} на MacBook?`,
      "После успешной установки закроются тикеты", ...pending.map(t => `• ${t.title}`),
    ].join("\n");
    await this.show(chatId, { text, buttons: [[button("🚀 Выложить на MacBook", `dp:${key}`)], back("m:mac")] }, message);
  }

  private async confirmDeploy(cb: TelegramCallbackQuery, key: string) {
    const chatId = cb.from.id;
    const review = this.deployReviews.get(chatId);
    if (!review || key !== review.key || this.deploySnapshot() !== review.snapshot) return this.answer(cb.id, STALE);
    this.deployReviews.delete(chatId);
    await this.answer(cb.id, "Проверяю условия выкладки");
    this.runDecision(async () => {
      try {
        if (this.deploySnapshot() !== review.snapshot) throw new Error(STALE);
        const res = await this.deploy.deployPending({ expectedHead: review.head });
        if (res.status === "deployed") this.lastBoardDeployKey = `deployed:${res.commit}`;
        const text = res.status === "deployed" ? `✅ На MacBook установлена сборка ${review.head.slice(0, 9)}` :
          res.status === "offline" ? "💻 MacBook офлайн. Тикеты остались в очереди." :
          res.status === "noop" ? "Выкладки не ожидаются." : "⚠️ Выкладка не прошла";
        const buttons = [macActions(), [home]];
        if (res.status === "failed") buttons.unshift([button("ℹ️ Подробнее", "m:error")]);
        await this.show(chatId, { text, buttons }, cb.message);
      } catch (error) {
        await this.notice(chatId, "⚠️ Выкладка не выполнена", this.redact((error as Error).message), [macActions()]);
      }
    });
  }

  private async render(chatId: number, text: string, buttons?: TelegramKeyboard, editMessageId?: number, gate?: TelegramGateRef, messageDate?: number): Promise<void> {
    const api = this.api();
    if (!api) return;
    if (editMessageId !== undefined && api.editMessage && text.length <= 4000) {
      try {
        await api.editMessage(chatId, editMessageId, text, buttons);
      } catch {
        // Fall through to sending a fresh message if the original cannot be edited.
        editMessageId = undefined;
      }
      if (editMessageId !== undefined) {
        if (gate) {
          this.gates.track(gate, editMessageId, messageDate ? messageDate * 1000 : Date.now());
          await this.reconcileGateMessages();
        } else {
          this.gates.forgetMessage(chatId, editMessageId);
        }
        return;
      }
    }
    if (gate) {
      await this.sendGateText(gate, text, buttons ?? []);
      await this.reconcileGateMessages();
    } else {
      await this.send(chatId, text, buttons);
    }
  }

  private async send(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<void> {
    const api = this.api();
    if (!api) return;
    const parts = chunks(text);
    for (let i = 0; i < parts.length; i++) await api.sendMessage(chatId, parts[i], i === parts.length - 1 ? buttons : undefined);
  }

  private async answer(callbackId: string, text?: string): Promise<void> {
    await this.api()?.answerCallback(callbackId, text);
  }

  private async safely(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.log.warn("telegram.send_failed", { error: this.redact(String((error as Error)?.message ?? error)) });
    }
  }

  /** Fetch errors can echo the request URL, and the URL carries the token. */
  private redact(message: string): string {
    return this.token ? message.split(this.token).join("***") : message;
  }

  private loadOffset(): void {
    if (!existsSync(this.offsetFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.offsetFile, "utf8")) as { offset?: unknown; keyboardChat?: unknown };
      if (typeof raw.keyboardChat === "number") this.keyboardChat = raw.keyboardChat;
      if (typeof raw.offset === "number" && Number.isInteger(raw.offset) && raw.offset >= 0) this.offset = raw.offset;
    } catch {
      // Ignore a corrupt file: updates replay once, and the next batch rewrites it.
    }
  }

  private saveOffset(): void {
    try {
      writeFileSync(this.offsetFile, JSON.stringify({ offset: this.offset, keyboardChat: this.keyboardChat }) + "\n");
    } catch {
      // Non-fatal.
    }
  }
}
