// TelegramService: the board in a phone. A single-user bot with an interactive inline menu, text answers to gate requests,
// flows, English action buttons, deduplicated deploy alerts, and full slash-command parity. The token lives only in the
// root .env as TELEGRAM_BOT_TOKEN; settings.telegram holds whether it runs and who may use it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  COMMAND_OUTCOMES,
  TICKET_STATUSES,
  formatGateQuestions,
  localCommitNextStep,
  type DeployTargetStatus,
  type LocalCommitRequest,
  type Ticket,
  type TicketMeta,
  type TicketPriority,
  type TicketStatus,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";
import type { AgentService } from "./agent.ts";
import type { Bus } from "./bus.ts";
import type { CommandService } from "./commands.ts";
import type { DeployService } from "./deploy.ts";
import type { SettingsStore } from "./settings.ts";
import { GATE_REFRESH_MS, TELEGRAM_DELETE_LIMIT_MS, TelegramGateStore, telegramGateKey, type TelegramGateRef } from "./telegram-gates.ts";
import type { TicketStore } from "./tickets.ts";

export const TELEGRAM_TOKEN_ENV = "TELEGRAM_BOT_TOKEN";

export interface TelegramButton {
  text: string;
  data: string;
}

/** Rows of inline buttons; Telegram caps `callback_data` at 64 bytes. */
export type TelegramKeyboard = TelegramButton[][];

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
  sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<TelegramSentMessage>;
  deleteMessage(chatId: number, messageId: number): Promise<void>;
  editMessage?(chatId: number, messageId: number, text: string, buttons?: TelegramKeyboard): Promise<void>;
  setMyCommands?(commands: TelegramBotCommand[]): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
}

const BOT_COMMANDS: TelegramBotCommand[] = [
  { command: "start", description: "Открыть главное меню" },
  { command: "board", description: "Сводка по доске и MacBook" },
  { command: "tickets", description: "Список тикетов по статусам" },
  { command: "new", description: "Создать новый тикет" },
  { command: "deploy", description: "Задеплоить ожидающие тикеты" },
  { command: "probe", description: "Проверить доступность MacBook" },
  { command: "help", description: "Справка по командам" },
];

/** The real Bot API over fetch. Long polling needs no public URL. Error messages never include the token. */
export function createTelegramApi(token: string): TelegramApi {
  const base = `https://api.telegram.org/bot${token}`;
  const post = async (method: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
    const res = await fetch(`${base}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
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
    async sendMessage(chatId, text, buttons) {
      return await post(
        "sendMessage",
        {
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          ...replyMarkup(buttons),
        },
        AbortSignal.timeout(15_000),
      ) as TelegramSentMessage;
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

const STATUS_RU: Record<TicketStatus, string> = {
  queue: "Очередь",
  plan: "План",
  in_progress: "В работе",
  review: "Ждёт ответа",
  pending_deploy: "Ждёт деплоя",
  done: "Готово",
};

const PRIORITY_RU: Record<TicketPriority, string> = {
  low: "низкий",
  normal: "обычный",
  high: "высокий",
  urgent: "срочный",
};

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
};

const HELP = [
  "Команды бота доски LearnHarness:",
  "",
  "/start или /menu — интерактивное меню",
  "/board — сводка по доске",
  "/tickets [статус] — тикеты (очередь, план, работа, ответ, деплой, готово)",
  "/ticket <id> — карточка тикета",
  "/new — создать тикет",
  "/deploy — задеплоить ожидающие тикеты",
  "/probe — проверить MacBook",
  "/cancel — отменить текущее действие",
].join("\n");

type Wizard =
  | { step: "title" }
  | { step: "details"; title: string }
  | { step: "priority"; title: string; description: string };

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

function clipButton(text: string, max = 42): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** A clock relative to now, never a calendar date. */
function ago(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "меньше минуты";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} мин`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} ч`;
  return `${Math.floor(hours / 24)} д`;
}

function localCommitNotice(ticket: Ticket, request: LocalCommitRequest) {
  const text = [
    `Слияние заблокировано — ${ticket.title}`, ticket.id, "", request.summary,
    ...request.files.map((path) => path.replace(/[\x00-\x1f]/g, " ")),
    "", `Коммит в ${request.branch}`, request.message, "", localCommitNextStep(request),
  ].join("\n");
  const buttons = [
    [{ text: "Закоммитить и продолжить", data: `lc:${ticket.id}:${request.key}` }],
    [{ text: "Отложить", data: `ld:${ticket.id}:${request.key}` }],
  ];
  return { text, buttons };
}

function gateLabelForList(t: Pick<TicketMeta, "status" | "gateStatus" | "gateKind" | "localCommitStatus">): string {
  if (t.status === "done" || t.status === "pending_deploy") return "";
  if (t.localCommitStatus) return t.localCommitStatus === "pending" ? " (локальные правки)" : " (слияние приостановлено)";
  if (t.gateKind === "command") return t.gateStatus === "pending" ? " (подтвердить команду)" : t.gateStatus === "running" ? " (команда выполняется)" : "";
  if (t.gateStatus === "pending") return t.gateKind === "question" ? " (нужны ответы)" : " (нужен апрув)";
  if (t.gateStatus === "answered" || (t.gateKind === "question" && t.gateStatus === "needs_work")) return " (ответы отправлены)";
  if (t.gateStatus === "needs_work") return " (правки)";
  return "";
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
  private readonly gates: TelegramGateStore;
  private readonly unsubscribeTickets: () => void;
  private gateWork = Promise.resolve();
  private readonly localDecisions = new Set<Promise<void>>();
  private stopped = false;
  private client?: TelegramApi;
  private offset = 0;
  private controller?: AbortController;
  private unsubscribe?: () => void;
  private warnedNoToken = false;
  private commandsRegistered = false;
  private lastBoardDeployKey: string | null = null;
  private readonly wizards = new Map<number, Wizard>();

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
    await Promise.all(this.localDecisions);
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

  private pendingNotice(ref: TelegramGateRef) {
    const current = this.tickets.get(ref.ticketId);
    const request = current?.localCommit;
    if (current && request?.status === "pending" && request.key === ref.key) return localCommitNotice(current, request);
    const ticket = this.pendingGate(ref);
    if (!ticket) return;
    const awaiting = this.gates.awaiting(ref.chatId);
    const text = awaiting?.key === ref.key && awaiting.ticketId === ref.ticketId
      ? this.gateInputText(ticket)
      : this.gateNoticeText(ticket);
    return { text, buttons: this.gateButtons(ticket) };
  }

  private pendingGate(ref: TelegramGateRef): (Ticket & { gate: NonNullable<Ticket["gate"]> }) | undefined {
    const ticket = this.tickets.get(ref.ticketId);
    const gate = ticket?.gate;
    return ticket && gate?.status === "pending" && telegramGateKey(gate) === ref.key ? { ...ticket, gate } : undefined;
  }

  private gateNoticeText(ticket: Ticket & { gate: NonNullable<Ticket["gate"]> }): string {
    const { gate } = ticket;
    if (gate.command) {
      const { script, impact, account, cwd, branch } = gate.command;
      return [
        `Выполнить команду один раз?\n${ticket.title}`, ticket.id, "", gate.question, impact, "",
        account, cwd, `${branch}  ${gate.commit.slice(0, 9)}`, "", "Bash", script,
      ].join("\n");
    }
    return gate.kind === "question"
      ? [`Ждёт ответа: ${ticket.title}`, ticket.id, "", formatGateQuestions(gate).slice(0, 3500)].join("\n")
      : [`Нужен апрув: ${ticket.title}`, `${ticket.id}, коммит ${gate.commit.slice(0, 9)}`, gate.question.slice(0, 1200)].join("\n");
  }

  private gateInputText(ticket: Ticket & { gate: NonNullable<Ticket["gate"]> }): string {
    return ticket.gate.kind === "question"
      ? [`Вопросы по тикету ${ticket.id}`, "", formatGateQuestions(ticket.gate), "", "Пришли ответы одним сообщением."].join("\n")
      : `Что поправить в тикете ${ticket.id}? Пришли текст.`;
  }

  private async sendGateText(ref: TelegramGateRef, text: string, buttons: TelegramKeyboard): Promise<number> {
    const api = this.api();
    if (!api) throw new Error("Telegram unavailable");
    const parts = this.pendingGate(ref)?.gate.command ? commandParts(text) : chunks(text);
    let firstSentAt: number | undefined;
    for (const [index, part] of parts.entries()) {
      const message = await api.sendMessage(ref.chatId, part, index === parts.length - 1 ? buttons : undefined);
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

  /** After an upstream-sync auto-merge and deploy attempt: send a concise changelog and deploy status. */
  async notifyUpstreamAutoDeploy(ticketId: string, summary?: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const ticket = this.tickets.get(ticketId);
    if (!ticket) return;
    const note = summary?.trim();
    const lines: string[] = [];
    if (ticket.status === "done") {
      this.lastBoardDeployKey = ticket.deployedCommit ? `deployed:${ticket.deployedCommit}` : null;
      lines.push(`Upstream-синк завершён и задеплоен на MacBook${ticket.deployedCommit ? ` (${ticket.deployedCommit.slice(0, 9)})` : ""}.`);
      if (note) lines.push("", note.slice(0, 2500));
    } else if (ticket.status === "pending_deploy") {
      this.lastBoardDeployKey = null;
      lines.push(`Upstream-синк смержен${ticket.mergedCommit ? ` (${ticket.mergedCommit.slice(0, 9)})` : ""}, деплой ждёт MacBook.`);
      if (note) lines.push("", note.slice(0, 2000));
      if (ticket.deployError) lines.push("", `Причина: ${ticket.deployError.slice(0, 400)}`);
    }
    if (lines.length) await this.safely(() => this.send(target, lines.join("\n")));
  }

  /** After an approved ticket's merge and deploy attempt: say where it landed. */
  async notifyMergeDeploy(ticketId: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const ticket = this.tickets.get(ticketId);
    if (!ticket) return;
    let text: string | undefined;
    if (ticket.status === "done") {
      this.lastBoardDeployKey = ticket.deployedCommit ? `deployed:${ticket.deployedCommit}` : null;
      text = `Тикет ${ticket.id} задеплоен${ticket.deployedCommit ? `, коммит ${ticket.deployedCommit.slice(0, 9)}` : ""}.`;
    } else if (ticket.status === "pending_deploy") {
      this.lastBoardDeployKey = null;
      text = `Тикет ${ticket.id} смержен, но деплой ждёт MacBook.${ticket.deployError ? ` Причина: ${ticket.deployError.slice(0, 300)}` : ""}`;
    }
    if (text && ticket.gate?.status !== "approved") await this.safely(() => this.send(target, text));
  }

  /** After a board deploy: report once per state change so repeated cron retries never spam identical alerts. */
  async notifyBoardDeploy(): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const st = this.deploy.status();
    let key: string | undefined;
    let text: string | undefined;
    if (!st.pendingCount && st.lastDeployedCommit) {
      key = `deployed:${st.lastDeployedCommit}`;
      text = `Деплой готов: на MacBook коммит ${st.lastDeployedCommit.slice(0, 9)}.`;
    } else if (st.pendingCount) {
      const reason = st.lastError?.trim().slice(0, 300) ?? "";
      key = `pending:${st.pendingCount}:${st.reachable ? 1 : 0}:${reason}`;
      text = `Деплой не завершён: ждут ${st.pendingCount}.${st.reachable ? "" : " MacBook офлайн."}${reason ? `\nПричина: ${reason}` : ""}`;
    }
    if (!text || !key) return;
    if (this.lastBoardDeployKey === key) return;
    this.lastBoardDeployKey = key;
    await this.safely(() => this.send(target, text));
  }

  /** MacBook went online or offline: say so, and how much is waiting. */
  async notifyReachability(st: DeployTargetStatus): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const text = st.reachable ? "MacBook снова онлайн." : `MacBook офлайн.${st.pendingCount ? ` Ждут деплоя: ${st.pendingCount}.` : ""}`;
    await this.safely(() => this.send(target, text));
  }

  onLearningDecision?: (id: number, approved: boolean) => boolean;

  async requestLearningApproval(id: number, description: string) {
    const target = this.notifyTarget();
    if (!target) return;
    await this.safely(() => this.send(target, description, [[
      { text: "Разрешить один раз", data: "learn:" + id + ":yes" },
      { text: "Отмена", data: "learn:" + id + ":no" },
    ]]));
  }

  /** `telegram_send`: the agent says something to the engineer in Telegram, through the same bot. */
  async sendToOwner(text: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) throw new Error("Telegram is off: enable telegram.enabled in settings and set TELEGRAM_BOT_TOKEN in the root .env.");
    await this.send(target, text);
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

  private async onMessage(msg: TelegramMessage): Promise<void> {
    const from = msg.from?.id;
    if (from === undefined) return;
    const chatId = msg.chat.id;
    const text = (msg.text ?? "").trim();
    const owner = this.settings.get().telegram.userId;
    if (owner === null) {
      // Bootstrap: before the allowlist is set, the only thing the bot says is the sender's own id.
      if (/^\/start(@\w+)?$/.test(text)) {
        await this.send(chatId, `Это бот доски LearnHarness.\nТвой Telegram id: ${from}\nВпиши его в settings.json в telegram.userId.`);
      }
      return;
    }
    if (from !== owner) return; // a stranger: silence
    if (!text) {
      await this.send(chatId, "Понимаю только текст и кнопки. Нажми /start для меню.");
      return;
    }
    if (text === "/skip") {
      const wizard = this.wizards.get(chatId);
      if (wizard) return this.feedWizard(wizard, text, chatId);
    }
    const ref = this.gates.awaiting(chatId);
    if (text.startsWith("/")) {
      const [raw, ...rest] = text.split(/\s+/);
      const command = raw.replace(/@\w+$/, "");
      if (!ref || command === "/menu" || command === "/cancel" || BOT_COMMANDS.some((item) => `/${item.command}` === command)) {
        return this.onCommand(command, rest.join(" ").trim(), chatId);
      }
    }
    const wizard = this.wizards.get(chatId);
    if (wizard) return this.feedWizard(wizard, text, chatId);
    if (ref) return this.feedGateInput(ref, msg, text);
    await this.showMainMenu(chatId);
  }

  private async onCommand(cmd: string, arg: string, chatId: number): Promise<void> {
    switch (cmd) {
      case "/start":
      case "/menu":
        return this.showMainMenu(chatId);
      case "/help":
        return this.send(chatId, HELP, [[{ text: "Меню", data: "m:home" }]]);
      case "/board":
        return this.showBoard(chatId);
      case "/tickets":
        return this.showTicketsByStatus(chatId, arg || "active");
      case "/ticket":
        return this.ticketCard(chatId, arg);
      case "/new":
        this.gates.setAwaiting(chatId);
        this.wizards.set(chatId, { step: "title" });
        return this.send(chatId, "Новый тикет.\nКак назвать? Пришли название.", [[{ text: "Cancel", data: "wiz:cancel" }]]);
      case "/cancel": {
        const had = this.wizards.delete(chatId) || Boolean(this.gates.awaiting(chatId));
        this.gates.setAwaiting(chatId);
        return this.send(chatId, had ? "Отменил." : "Нечего отменять.", [[{ text: "Меню", data: "m:home" }]]);
      }
      case "/deploy":
        return this.deployNow(chatId);
      case "/probe":
        return this.probeNow(chatId);
      default:
        return this.send(chatId, `Не знаю команду ${cmd}.`, [[{ text: "Меню", data: "m:home" }]]);
    }
  }

  // ---------------------------------------------------------------- menus

  private mainMenuPayload(): { text: string; buttons: TelegramKeyboard } {
    const list = this.tickets.list();
    const waiting = list.filter((t) => t.status === "review").length;
    const queue = list.filter((t) => t.status === "queue").length;
    const working = list.filter((t) => t.status === "plan" || t.status === "in_progress").length;
    const st = this.deploy.status();

    const lines = [
      "LearnHarness Factory",
      "",
      `Ждёт ответа: ${waiting}`,
      `Очередь: ${queue}`,
      `В работе: ${working}`,
      `Ждёт деплоя: ${st.pendingCount}`,
      st.checkedAt === null
        ? "MacBook: ещё не проверялся"
        : `MacBook: ${st.reachable ? "онлайн" : "офлайн"} (проверен ${ago(st.checkedAt)} назад)`,
    ];

    const buttons: TelegramKeyboard = [
      [
        { text: "Доска", data: "m:board" },
        { text: "Тикеты", data: "m:tickets" },
      ],
      [
        ...(waiting > 0 ? [{ text: `Ждёт ответа (${waiting})`, data: "m:s:review" }] : []),
        { text: "Новый тикет", data: "m:new" },
      ],
      [
        { text: st.pendingCount ? `Деплой (${st.pendingCount})` : "Деплой", data: "m:deploy" },
        { text: "Проверить MacBook", data: "m:probe" },
      ],
      [{ text: "Команды", data: "m:help" }],
    ];
    return { text: lines.join("\n"), buttons };
  }

  private async showMainMenu(chatId: number, editMessageId?: number): Promise<void> {
    const { text, buttons } = this.mainMenuPayload();
    await this.render(chatId, text, buttons, editMessageId);
  }

  private async showBoard(chatId: number, editMessageId?: number): Promise<void> {
    const list = this.tickets.list();
    const waiting = list.filter((t) => t.status === "review").length;
    const buttons: TelegramKeyboard = [
      [
        ...(waiting > 0 ? [{ text: `Ждёт ответа (${waiting})`, data: "m:s:review" }] : []),
        { text: "Тикеты", data: "m:tickets" },
      ],
      [
        { text: "Обновить", data: "m:board" },
        { text: "Меню", data: "m:home" },
      ],
    ];
    await this.render(chatId, this.boardText(), buttons, editMessageId);
  }

  private async showTicketStatusPicker(chatId: number, editMessageId?: number): Promise<void> {
    const list = this.tickets.list();
    const count = (s: TicketStatus) => list.filter((t) => t.status === s).length;
    const activeCount = list.filter((t) => t.status !== "done").length;
    const lines = ["Выбери колонку доски:"];
    for (const status of TICKET_STATUSES) lines.push(`${STATUS_RU[status]}: ${count(status)}`);
    const buttons: TelegramKeyboard = [
      [
        { text: `Ждёт ответа (${count("review")})`, data: "m:s:review" },
        { text: `Очередь (${count("queue")})`, data: "m:s:queue" },
      ],
      [
        { text: `План (${count("plan")})`, data: "m:s:plan" },
        { text: `В работе (${count("in_progress")})`, data: "m:s:in_progress" },
      ],
      [
        { text: `Ждёт деплоя (${count("pending_deploy")})`, data: "m:s:pending_deploy" },
        { text: `Готово (${count("done")})`, data: "m:s:done" },
      ],
      [
        { text: `Все активные (${activeCount})`, data: "m:s:active" },
        { text: "Меню", data: "m:home" },
      ],
    ];
    await this.render(chatId, lines.join("\n"), buttons, editMessageId);
  }

  private async showTicketsByStatus(chatId: number, arg: string, editMessageId?: number): Promise<void> {
    const key = arg.trim().toLowerCase();
    const isActive = key === "" || key === "active";
    let statuses: TicketStatus[] = TICKET_STATUSES.filter((s) => s !== "done");
    if (!isActive) {
      const status = STATUS_ALIASES[key];
      if (!status) {
        await this.render(
          chatId,
          `Не знаю статус "${arg}". Есть: очередь, план, работа, ответ, деплой, готово.`,
          [[{ text: "Тикеты", data: "m:tickets" }, { text: "Меню", data: "m:home" }]],
          editMessageId,
        );
        return;
      }
      statuses = [status];
    }
    const list = this.tickets.list().filter((t) => statuses.includes(t.status));
    const text = this.formatTicketsList(statuses, list, isActive ? "" : arg);
    const buttons: TelegramKeyboard = list.slice(0, 10).map((t) => [
      { text: clipButton(`${t.title}${gateLabelForList(t)}`, 48), data: `m:open:${t.id}` },
    ]);
    buttons.push([
      { text: "Колонки", data: "m:tickets" },
      { text: "Меню", data: "m:home" },
    ]);
    await this.render(chatId, text, buttons, editMessageId);
  }

  // ---------------------------------------------------------------- wizards

  private async feedWizard(wizard: Wizard, text: string, chatId: number): Promise<void> {
    switch (wizard.step) {
      case "title": {
        const title = text.slice(0, 160).trim();
        if (!title) return this.send(chatId, "Название не пустое. Пришли название тикета.");
        this.wizards.set(chatId, { step: "details", title });
        return this.send(chatId, "Опиши задачу. Пришли текст или нажми Skip.", [
          [
            { text: "Skip", data: "wiz:skip" },
            { text: "Cancel", data: "wiz:cancel" },
          ],
        ]);
      }
      case "details": {
        const description = text === "/skip" ? "" : text.slice(0, 4000);
        this.wizards.set(chatId, { step: "priority", title: wizard.title, description });
        return this.send(chatId, "Приоритет?", [
          [
            { text: "Низкий", data: "prio:low" },
            { text: "Обычный", data: "prio:normal" },
            { text: "Высокий", data: "prio:high" },
          ],
          [{ text: "Cancel", data: "wiz:cancel" }],
        ]);
      }
      case "priority":
        return this.send(chatId, "Выбери приоритет кнопкой.");
    }
  }

  private async onCallback(cb: TelegramCallbackQuery): Promise<void> {
    const owner = this.settings.get().telegram.userId;
    const chatId = cb.message?.chat.id ?? cb.from.id;
    const msgId = cb.message?.message_id;
    if (owner === null || cb.from.id !== owner) {
      await this.answer(cb.id);
      return;
    }
    const raw = cb.data ?? "";
    const [kind, first, second] = raw.split(":");

    if (kind === "learn") {
      const handled = chatId === owner && /^learn:\d+:(yes|no)$/.test(raw) &&
        this.onLearningDecision?.(Number(first), second === "yes");
      await this.answer(cb.id, handled ? (second === "yes" ? "Запуск разрешён" : "Запуск отменён") : "Запрос уже закрыт");
      return;
    }

    // Menu navigation
    if (kind === "m") {
      await this.answer(cb.id);
      if (first === "home") return this.showMainMenu(chatId, msgId);
      if (first === "board") return this.showBoard(chatId, msgId);
      if (first === "tickets") return this.showTicketStatusPicker(chatId, msgId);
      if (first === "s" && second) return this.showTicketsByStatus(chatId, second, msgId);
      if (first === "open") {
        const ticketId = raw.slice("m:open:".length);
        return this.ticketCard(chatId, ticketId, msgId, cb.message?.date);
      }
      if (first === "new") {
        this.gates.setAwaiting(chatId);
        this.wizards.set(chatId, { step: "title" });
        return this.send(chatId, "Новый тикет.\nКак назвать? Пришли название.", [[{ text: "Cancel", data: "wiz:cancel" }]]);
      }
      if (first === "deploy") return this.deployNow(chatId);
      if (first === "probe") return this.probeNow(chatId);
      if (first === "help") return this.render(chatId, HELP, [[{ text: "Меню", data: "m:home" }]], msgId);
    }

    // Wizard utility buttons
    if (kind === "wiz") {
      if (first === "cancel") {
        this.wizards.delete(chatId);
        await this.answer(cb.id, "Cancelled");
        return this.showMainMenu(chatId, msgId);
      }
      if (first === "skip") {
        const wizard = this.wizards.get(chatId);
        if (wizard?.step === "details") {
          await this.answer(cb.id);
          return this.feedWizard(wizard, "/skip", chatId);
        }
        await this.answer(cb.id);
        return;
      }
    }

    // Priority selection for /new wizard
    if (kind === "prio" && (first === "low" || first === "normal" || first === "high")) {
      return this.createFromWizard(chatId, first, cb.id);
    }

    if (kind === "cr" || kind === "cd") {
      const gate = first && this.tickets.get(first)?.gate;
      if (chatId !== owner || cb.message?.chat.type !== "private" || !gate || gate.status !== "pending" ||
          !gate.command || gate.command.key !== second) {
        return this.answer(cb.id, "Запрос уже закрыт или обновлён");
      }
      this.commands.answer(first, second, kind === "cr" ? "run" : "decline");
      return this.answer(cb.id, kind === "cr" ? "Проверяю условия запуска" : "Команда отклонена");
    }

    if (kind === "lc" || kind === "ld") {
      const request = first && this.tickets.get(first)?.localCommit;
      if (chatId !== owner || !request || request.status !== "pending" || request.key !== second) {
        return this.answer(cb.id, "Запрос уже закрыт или обновлён");
      }
      await this.safely(() => this.answer(cb.id));
      // Keep polling while the build runs. The deploy service serializes web and Telegram decisions.
      const work = this.safely(async () => {
        try {
          const result = await this.deploy.answerLocalCommit(first, second, kind === "lc" ? "commit" : "defer");
          if (result.status !== "blocked" || this.tickets.get(first)?.localCommit?.status !== "pending") {
            await this.send(chatId, result.message);
          }
        } catch (error) {
          await this.send(chatId, `Слияние приостановлено. ${this.redact((error as Error).message).slice(0, 1000)}`);
        }
      });
      this.localDecisions.add(work);
      void work.finally(() => this.localDecisions.delete(work));
      return;
    }

    if (kind === "ga" || kind === "gn" || kind === "gq" || kind === "gc" || kind === "gate") {
      return this.onGateCallback(cb, chatId, kind, first, second);
    }
    if (kind === "qa") {
      await this.answer(cb.id, "Открой запрос заново");
      if (cb.message) await this.retireCallbackMessage(cb.message);
      return;
    }

    await this.answer(cb.id);
    await this.send(chatId, "Не понял кнопку.");
  }

  private async onGateCallback(cb: TelegramCallbackQuery, chatId: number, kind: string, ticketId?: string, value?: string): Promise<void> {
    const message = cb.message;
    const ticket = ticketId ? this.tickets.get(ticketId) : undefined;
    const gate = ticket?.gate;
    const isLegacy = kind === "gate";
    const action = isLegacy
      ? value === "approve" ? "ga" : value === "answer" || gate?.kind === "question" ? "gq" : "gn"
      : kind;
    const currentKey = gate && telegramGateKey(gate);
    const valid = ticket && gate?.status === "pending" && !gate.command && currentKey && (
      isLegacy ? this.legacyGateMatches(ticket, message) : value === currentKey
    );
    if (!valid || !ticket || !currentKey) {
      await this.answer(cb.id, "Запрос уже закрыт или обновлён");
      if (message && isLegacy) await this.retireCallbackMessage(message);
      return;
    }

    const isQuestion = gate.kind === "question";
    const ref = { chatId, ticketId: ticket.id, key: currentKey };
    if (action === "gc") {
      if (this.gates.awaiting(chatId)?.key === ref.key) this.gates.setAwaiting(chatId);
      await this.answer(cb.id, "Cancelled");
      if (message) await this.retireCallbackMessage(message);
      return;
    }
    if ((isQuestion && action !== "gq") || (!isQuestion && action !== "ga" && action !== "gn")) {
      await this.answer(cb.id);
      return;
    }

    this.gates.ensure(ref);
    if (message && isLegacy) {
      const sentAt = (message.date ?? 0) * 1000;
      this.gates.track(ref, message.message_id, sentAt);
      if (this.gates.request(ref)?.refreshAt === null) this.gates.refreshAt(ref, sentAt + GATE_REFRESH_MS);
    }
    if (action === "ga") return this.approve(ref, cb.id);

    this.wizards.delete(chatId);
    this.gates.setAwaiting(chatId, ref);
    await this.safely(() => this.answer(cb.id, action === "gn" ? "Send feedback" : undefined));
    const pending = this.pendingGate(ref);
    if (!pending) return;
    const refreshAt = this.gates.request(ref)?.refreshAt;
    if (refreshAt == null || refreshAt > Date.now()) {
      await this.sendGateText(ref, this.gateInputText(pending), [[{ text: "Cancel", data: `gc:${ticket.id}:${ref.key}` }]]);
    }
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
      const questions = formatGateQuestions(gate);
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

  private async feedGateInput(ref: TelegramGateRef, message: TelegramMessage, text: string): Promise<void> {
    const ticket = this.pendingGate(ref);
    this.gates.setAwaiting(ref.chatId);
    if (!ticket) return;
    const decision = ticket.gate.kind === "question" ? "answered" : "needs_work";
    const updated = this.tickets.answerGate(ticket.id, decision, text);
    // The text is retained by the factory before the user's message becomes eligible for deletion.
    if (message.chat.type === "private") this.gates.track(ref, message.message_id, message.date * 1000, true);
    await this.agent().sendAnswer(updated, decision, text);
    await this.reconcileGateMessages();
  }

  // ---------------------------------------------------------------- board actions

  private async createFromWizard(chatId: number, priority: TicketPriority, callbackId: string): Promise<void> {
    const wizard = this.wizards.get(chatId);
    if (!wizard || wizard.step !== "priority") {
      await this.answer(callbackId);
      return this.send(chatId, "Сначала /new.");
    }
    this.wizards.delete(chatId);
    const ticket = this.tickets.create({ title: wizard.title, description: wizard.description, priority, status: "queue" });
    await this.answer(callbackId, "Created");
    return this.send(
      chatId,
      `Тикет создан: ${ticket.id}\n${ticket.title}\nСтатус: ${STATUS_RU[ticket.status]}, приоритет: ${PRIORITY_RU[ticket.priority]}.`,
      [[{ text: "Открыть тикет", data: `m:open:${ticket.id}` }, { text: "Меню", data: "m:home" }]],
    );
  }

  /** Queue the approval like the web UI so the poll loop can receive the next button during a deploy. */
  private async approve(ref: TelegramGateRef, callbackId: string): Promise<void> {
    const updated = this.tickets.answerGate(ref.ticketId, "approved");
    await this.safely(() => this.answer(callbackId));
    await this.agent().sendAnswer(updated, "approved");
  }

  private async deployNow(chatId: number): Promise<void> {
    try {
      const res = await this.deploy.deployPending();
      if (res.status === "noop") return this.send(chatId, "Нет тикетов в ожидании деплоя.", [[{ text: "Меню", data: "m:home" }]]);
      if (res.status === "deployed") {
        this.lastBoardDeployKey = res.commit ? `deployed:${res.commit}` : null;
        return this.send(chatId, `Задеплоено: ${res.deployedTicketIds.join(", ") || "последняя сборка"}.`, [[{ text: "Меню", data: "m:home" }]]);
      }
      if (res.status === "offline") return this.send(chatId, "MacBook офлайн. Тикеты остаются в ожидании деплоя.", [[{ text: "Меню", data: "m:home" }]]);
      return this.send(chatId, `Деплой не прошёл: ${res.message.slice(0, 800)}`, [[{ text: "Меню", data: "m:home" }]]);
    } catch (error) {
      return this.send(chatId, `Деплой не прошёл: ${(error as Error).message.slice(0, 800)}`, [[{ text: "Меню", data: "m:home" }]]);
    }
  }

  private async probeNow(chatId: number): Promise<void> {
    try {
      const st = await this.deploy.probe();
      return this.send(chatId, st.reachable ? "MacBook онлайн." : "MacBook офлайн.", [[{ text: "Меню", data: "m:home" }]]);
    } catch (error) {
      return this.send(chatId, `Проверка не прошла: ${(error as Error).message.slice(0, 800)}`, [[{ text: "Меню", data: "m:home" }]]);
    }
  }

  private boardText(): string {
    const list = this.tickets.list();
    const lines = ["Доска"];
    for (const status of TICKET_STATUSES) lines.push(`${STATUS_RU[status]}: ${list.filter((t) => t.status === status).length}`);
    const st = this.deploy.status();
    lines.push("");
    lines.push(
      st.checkedAt === null
        ? `MacBook: ещё не проверялся, ждут деплоя: ${st.pendingCount}.`
        : `MacBook: ${st.reachable ? "онлайн" : "офлайн"}, проверен ${ago(st.checkedAt)} назад, ждут деплоя: ${st.pendingCount}.`,
    );
    return lines.join("\n");
  }

  private formatTicketsList(statuses: TicketStatus[], list: TicketMeta[], arg: string): string {
    if (!list.length) return arg ? `Статус "${arg}": тикетов нет.` : "Тикетов нет.";
    const out: string[] = [];
    for (const status of statuses) {
      const group = list.filter((t) => t.status === status);
      if (!group.length) continue;
      out.push(STATUS_RU[status]);
      for (const t of group.slice(0, 12)) {
        const priority = t.priority === "normal" ? "" : ` [${PRIORITY_RU[t.priority]}]`;
        out.push(`- ${t.id}${priority} ${t.title.slice(0, 80)}${gateLabelForList(t)}`);
      }
      if (group.length > 12) out.push(`…и ещё ${group.length - 12}`);
    }
    return out.join("\n");
  }

  private async ticketCard(chatId: number, id: string, editMessageId?: number, messageDate?: number): Promise<void> {
    const clean = id.trim();
    if (!clean) return this.send(chatId, "Укажи id: /ticket <id>");
    const ticket = this.tickets.get(clean);
    if (!ticket) return this.send(chatId, `Нет тикета ${clean}.`);
    if (ticket.gate?.command) {
      if (chatId !== this.notifyTarget()) return this.send(chatId, "Откройте запрос в личном чате с ботом.");
      const gate = ticket.gate;
      if (gate.status === "pending") {
        const ref = { chatId, ticketId: ticket.id, key: telegramGateKey(gate) };
        return this.render(chatId, this.gateNoticeText({ ...ticket, gate }), this.gateButtons({ id: ticket.id, gate }), editMessageId, ref, messageDate);
      }
    }
    if (ticket.localCommit?.status === "pending" && chatId === this.notifyTarget()) {
      const { text, buttons } = localCommitNotice(ticket, ticket.localCommit);
      const ref = { chatId, ticketId: ticket.id, key: ticket.localCommit.key };
      return this.render(chatId, text, buttons, editMessageId, ref, messageDate);
    }
    const lines = [ticket.id, ticket.title, `Статус: ${STATUS_RU[ticket.status]}`, `Приоритет: ${PRIORITY_RU[ticket.priority]}`];
    if (ticket.planTotal) lines.push(`План: ${ticket.planDone} из ${ticket.planTotal}`);
    if (ticket.proofCount) lines.push(`Доказательств: ${ticket.proofCount}`);
    if (ticket.branch) lines.push(`Ветка: ${ticket.branch}`);
    if (ticket.mergedCommit) lines.push(`Коммит: ${ticket.mergedCommit.slice(0, 9)}`);
    if (ticket.deployedCommit) lines.push(`Задеплоено: ${ticket.deployedCommit.slice(0, 9)}`);
    if (ticket.deployError) lines.push(`Деплой: ${ticket.deployError.slice(0, 300)}`);
    if (ticket.gate?.command) lines.push(ticket.gate.command.outcome ? COMMAND_OUTCOMES[ticket.gate.command.outcome] : "Команда выполняется");
    if (ticket.gate?.status === "pending") {
      const label = ticket.gate.kind === "question" ? "Ждёт ответа" : `Нужен апрув на коммит ${ticket.gate.commit.slice(0, 9)}`;
      const body = ticket.gate.kind === "question" ? formatGateQuestions(ticket.gate) : ticket.gate.question;
      lines.push("", `${label}:\n${body.slice(0, 1800)}`);
    }
    const notes = ticket.notes.slice(-3);
    if (notes.length) {
      lines.push("", "Последние заметки:");
      for (const note of notes) lines.push(`- ${note.text.slice(0, 300)}`);
    }
    const buttons: TelegramKeyboard = [];
    const gate = ticket.gate?.status === "pending" ? ticket.gate : undefined;
    if (gate) buttons.push(...this.gateButtons({ id: ticket.id, gate }));
    buttons.push([
      { text: "Тикеты", data: "m:tickets" },
      { text: "Меню", data: "m:home" },
    ]);
    const ref = gate ? { chatId, ticketId: ticket.id, key: telegramGateKey(gate) } : undefined;
    return this.render(chatId, lines.join("\n"), buttons, editMessageId, ref, messageDate);
  }

  private gateButtons(ticket: { id: string; gate: NonNullable<Ticket["gate"]> }): TelegramKeyboard {
    const key = telegramGateKey(ticket.gate);
    if (ticket.gate.command) {
      return [[
        { text: "Выполнить один раз", data: `cr:${ticket.id}:${key}` },
        { text: "Отклонить", data: `cd:${ticket.id}:${key}` },
      ]];
    }
    if (ticket.gate.kind === "question") {
      return [[{ text: "Ответить", data: `gq:${ticket.id}:${key}` }]];
    }
    return [
      [
        { text: "Approve", data: `ga:${ticket.id}:${key}` },
        { text: "Needs work", data: `gn:${ticket.id}:${key}` },
      ],
    ];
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
      const raw = JSON.parse(readFileSync(this.offsetFile, "utf8")) as { offset?: unknown };
      if (typeof raw.offset === "number" && Number.isInteger(raw.offset) && raw.offset >= 0) this.offset = raw.offset;
    } catch {
      // Ignore a corrupt file: updates replay once, and the next batch rewrites it.
    }
  }

  private saveOffset(): void {
    try {
      writeFileSync(this.offsetFile, JSON.stringify({ offset: this.offset }) + "\n");
    } catch {
      // Non-fatal.
    }
  }
}
