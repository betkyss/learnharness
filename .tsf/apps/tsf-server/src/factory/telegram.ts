// TelegramService: the board in a phone. A single-user bot with deterministic commands and inline buttons — create
// tickets, read cards, approve and deploy. No free chat: the bot works the board and nothing else. The token lives
// only in the root .env as TELEGRAM_BOT_TOKEN; settings.telegram holds whether it runs and who may use it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TICKET_STATUSES, type DeployTargetStatus, type TicketPriority, type TicketStatus } from "@tsf/shared";
import type { LoggerLike } from "#durable";
import type { AgentService } from "./agent.ts";
import type { DeployService } from "./deploy.ts";
import type { SettingsStore } from "./settings.ts";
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
  };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

/** The Bot API surface the service uses; tests inject a fake. */
export interface TelegramApi {
  getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TelegramUpdate[]>;
  sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
}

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
      await post(
        "sendMessage",
        {
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          ...(buttons?.length
            ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } }
            : {}),
        },
        AbortSignal.timeout(15_000),
      );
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
  review: "На ревью",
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
  ревью: "review",
  pending_deploy: "pending_deploy",
  деплой: "pending_deploy",
  done: "done",
  готово: "done",
};

const HELP = [
  "Я бот доски LearnHarness. Работаю командами и кнопками, без переписки.",
  "",
  "/board — что происходит на доске",
  "/tickets [статус] — тикеты, статусы: очередь, план, работа, ревью, деплой, готово",
  "/ticket <id> — карточка тикета",
  "/new — создать тикет",
  "/deploy — задеплоить ожидающие тикеты",
  "/probe — проверить MacBook",
  "/cancel — отменить создание тикета",
].join("\n");

type Wizard =
  | { step: "title" }
  | { step: "details"; title: string }
  | { step: "priority"; title: string; description: string }
  | { step: "reason"; ticketId: string };

interface TelegramServiceOptions {
  settings: SettingsStore;
  tickets: TicketStore;
  deploy: DeployService;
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

export class TelegramService {
  private readonly settings: SettingsStore;
  private readonly tickets: TicketStore;
  private readonly deploy: DeployService;
  private readonly agent: () => AgentService;
  private readonly log: LoggerLike;
  private readonly token: string;
  private readonly injected?: TelegramApi;
  private readonly offsetFile: string;
  private client?: TelegramApi;
  private offset = 0;
  private controller?: AbortController;
  private unsubscribe?: () => void;
  private warnedNoToken = false;
  private readonly wizards = new Map<number, Wizard>();

  constructor(opts: TelegramServiceOptions) {
    this.settings = opts.settings;
    this.tickets = opts.tickets;
    this.deploy = opts.deploy;
    this.agent = opts.agent;
    this.log = opts.log;
    this.injected = opts.api;
    this.token = (opts.token ?? process.env[TELEGRAM_TOKEN_ENV] ?? "").trim();
    this.offsetFile = join(opts.dataDir, "telegram-offset.json");
    this.loadOffset();
  }

  /** Begin following settings: the poll loop runs while telegram.enabled and a token are both present. */
  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.settings.subscribe(() => this.sync());
    this.sync();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.halt();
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

  /** A ticket reached Review with a pending gate: ask approval (2 buttons) or developer answers (Reply button only). */
  async notifyAskApproval(ticketId: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const ticket = this.tickets.get(ticketId);
    if (!ticket?.gate || ticket.gate.status !== "pending") return;
    const isQuestion = ticket.gate.kind === "question";
    const text = isQuestion
      ? [`Нужны ответы по слиянию: ${ticket.title}`, `${ticket.id}`, "", ticket.gate.question.slice(0, 3500)].join("\n")
      : [`Нужен апрув: ${ticket.title}`, `${ticket.id}, коммит ${ticket.gate.commit.slice(0, 9)}`, ticket.gate.question.slice(0, 1200)].join("\n");
    await this.safely(() => this.send(target, text, this.gateButtons(ticket.id, isQuestion ? "question" : "approval")));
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
      lines.push(`Upstream-синк завершён и задеплоен на MacBook${ticket.deployedCommit ? ` (${ticket.deployedCommit.slice(0, 9)})` : ""}.`);
      if (note) lines.push("", note.slice(0, 2500));
    } else if (ticket.status === "pending_deploy") {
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
      text = `Тикет ${ticket.id} задеплоен${ticket.deployedCommit ? `, коммит ${ticket.deployedCommit.slice(0, 9)}` : ""}.`;
    } else if (ticket.status === "pending_deploy") {
      text = `Тикет ${ticket.id} смержен, но деплой ждёт MacBook.${ticket.deployError ? ` Причина: ${ticket.deployError.slice(0, 300)}` : ""}`;
    }
    if (text) await this.safely(() => this.send(target, text));
  }

  /** After a board deploy: report what happened to the queue of waiting tickets. */
  async notifyBoardDeploy(): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const st = this.deploy.status();
    let text: string | undefined;
    if (!st.pendingCount && st.lastDeployedCommit) {
      text = `Деплой готов: на MacBook коммит ${st.lastDeployedCommit.slice(0, 9)}.`;
    } else if (st.pendingCount) {
      text = `Деплой не завершён: ждут ${st.pendingCount}.${st.reachable ? "" : " MacBook офлайн."}`;
    }
    if (text) await this.safely(() => this.send(target, text));
  }

  /** MacBook went online or offline: say so, and how much is waiting. */
  async notifyReachability(st: DeployTargetStatus): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const text = st.reachable ? "MacBook снова онлайн." : `MacBook офлайн.${st.pendingCount ? ` Ждут деплоя: ${st.pendingCount}.` : ""}`;
    await this.safely(() => this.send(target, text));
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
      const controller = new AbortController();
      this.controller = controller;
      this.log.info("telegram.started", {});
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
      await this.send(chatId, "Понимаю только текст. /help — список команд.");
      return;
    }
    if (text === "/skip") {
      const wizard = this.wizards.get(chatId);
      if (wizard) return this.feedWizard(wizard, text, chatId);
    }
    if (text.startsWith("/")) {
      const [raw, ...rest] = text.split(/\s+/);
      await this.onCommand(raw.replace(/@\w+$/, ""), rest.join(" ").trim(), chatId);
      return;
    }
    const wizard = this.wizards.get(chatId);
    if (wizard) return this.feedWizard(wizard, text, chatId);
    await this.send(chatId, "Понимаю только команды. /help — список.");
  }

  private async onCommand(cmd: string, arg: string, chatId: number): Promise<void> {
    switch (cmd) {
      case "/start":
      case "/help":
        return this.send(chatId, HELP);
      case "/board":
        return this.send(chatId, this.boardText());
      case "/tickets":
        return this.send(chatId, this.ticketsText(arg));
      case "/ticket":
        return this.ticketCard(chatId, arg);
      case "/new":
        this.wizards.set(chatId, { step: "title" });
        return this.send(chatId, "Новый тикет.\nКак назвать? Пришли название.");
      case "/cancel": {
        const had = this.wizards.delete(chatId);
        return this.send(chatId, had ? "Отменил." : "Нечего отменять.");
      }
      case "/deploy":
        return this.deployNow(chatId);
      case "/probe":
        return this.probeNow(chatId);
      default:
        return this.send(chatId, `Не знаю команду ${cmd}. /help — список.`);
    }
  }

  private async feedWizard(wizard: Wizard, text: string, chatId: number): Promise<void> {
    switch (wizard.step) {
      case "title": {
        const title = text.slice(0, 160).trim();
        if (!title) return this.send(chatId, "Название не пустое. Пришли название тикета.");
        this.wizards.set(chatId, { step: "details", title });
        return this.send(chatId, "Опиши задачу. Пришли текст или /skip.");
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
        ]);
      }
      case "priority":
        return this.send(chatId, "Выбери приоритет кнопкой.");
      case "reason": {
        this.wizards.delete(chatId);
        try {
          const before = this.tickets.get(wizard.ticketId);
          const isQuestion = before?.gate?.kind === "question";
          const updated = this.tickets.answerGate(wizard.ticketId, "needs_work", text);
          await this.agent().sendAnswer(updated, "needs_work", text);
          return this.send(
            chatId,
            isQuestion ? `Передал твои ответы агенту: ${wizard.ticketId}.` : `Сказал агенту доработать: ${wizard.ticketId}.`,
          );
        } catch (error) {
          return this.send(chatId, `Не вышло: ${(error as Error).message}`);
        }
      }
    }
  }

  private async onCallback(cb: TelegramCallbackQuery): Promise<void> {
    const owner = this.settings.get().telegram.userId;
    const chatId = cb.message?.chat.id ?? cb.from.id;
    if (owner === null || cb.from.id !== owner) {
      await this.answer(cb.id);
      return;
    }
    const [kind, first, second] = (cb.data ?? "").split(":");
    if (kind === "prio" && (first === "low" || first === "normal" || first === "high")) {
      return this.createFromWizard(chatId, first, cb.id);
    }
    if (kind === "gate" && first) {
      if (second === "approve") return this.approve(chatId, first, cb.id);
      if (second === "needs") {
        const ticket = this.tickets.get(first);
        const isQuestion = ticket?.gate?.kind === "question";
        this.wizards.set(chatId, { step: "reason", ticketId: first });
        await this.answer(cb.id, isQuestion ? "Пришли ответы текстом" : "Напиши, что поправить");
        return this.send(
          chatId,
          isQuestion
            ? `Пришли ответы по тикету ${first} (можно одним сообщением по пунктам).`
            : `Что поправить в тикете ${first}? Пришли текст.`,
        );
      }
    }
    await this.answer(cb.id);
    await this.send(chatId, "Не понял кнопку.");
  }

  private async createFromWizard(chatId: number, priority: TicketPriority, callbackId: string): Promise<void> {
    const wizard = this.wizards.get(chatId);
    if (!wizard || wizard.step !== "priority") {
      await this.answer(callbackId);
      return this.send(chatId, "Сначала /new.");
    }
    this.wizards.delete(chatId);
    const ticket = this.tickets.create({ title: wizard.title, description: wizard.description, priority, status: "queue" });
    await this.answer(callbackId, "Создан");
    return this.send(chatId, `Тикет создан: ${ticket.id}\n${ticket.title}\nСтатус: ${STATUS_RU[ticket.status]}, приоритет: ${PRIORITY_RU[ticket.priority]}.`);
  }

  /** The human gate from the bot: same effects as the Review card's Approve — gate, agent answer, merge and deploy. */
  private async approve(chatId: number, ticketId: string, callbackId: string): Promise<void> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      await this.answer(callbackId);
      return this.send(chatId, `Нет тикета ${ticketId}.`);
    }
    if (ticket.gate?.kind === "question") {
      await this.answer(callbackId, "Нужны ответы");
      return this.send(chatId, `Тикет ${ticketId} ждёт твоих ответов, а не апрува. Нажми «Ответить».`);
    }
    const updated = this.tickets.answerGate(ticketId, "approved");
    await this.answer(callbackId, "Апрув принят");
    await this.send(chatId, `Принято: ${ticketId}. Мержу и деплою.`);
    await this.agent().sendAnswer(updated, "approved");
    try {
      const res = await this.deploy.mergeAndDeploy(ticketId);
      return this.send(
        chatId,
        res.status === "deployed"
          ? `Готово: задеплоено, коммит ${res.mergedCommit.slice(0, 9)}.`
          : `Смержено ${res.mergedCommit.slice(0, 9)}, деплой ждёт MacBook.`,
      );
    } catch (error) {
      return this.send(chatId, `Смержить не вышло: ${(error as Error).message.slice(0, 800)}`);
    }
  }

  private async deployNow(chatId: number): Promise<void> {
    try {
      const res = await this.deploy.deployPending();
      if (res.status === "noop") return this.send(chatId, "Нет тикетов в ожидании деплоя.");
      if (res.status === "deployed") return this.send(chatId, `Задеплоено: ${res.deployedTicketIds.join(", ") || "последняя сборка"}.`);
      if (res.status === "offline") return this.send(chatId, "MacBook офлайн. Тикеты остаются в ожидании деплоя.");
      return this.send(chatId, `Деплой не прошёл: ${res.message.slice(0, 800)}`);
    } catch (error) {
      return this.send(chatId, `Деплой не прошёл: ${(error as Error).message.slice(0, 800)}`);
    }
  }

  private async probeNow(chatId: number): Promise<void> {
    try {
      const st = await this.deploy.probe();
      return this.send(chatId, st.reachable ? "MacBook онлайн." : "MacBook офлайн.");
    } catch (error) {
      return this.send(chatId, `Проверка не прошла: ${(error as Error).message.slice(0, 800)}`);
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

  private ticketsText(arg: string): string {
    const key = arg.trim().toLowerCase();
    let statuses: TicketStatus[] = TICKET_STATUSES.filter((s) => s !== "done");
    if (key) {
      const status = STATUS_ALIASES[key];
      if (!status) return `Не знаю статус "${arg}". Есть: очередь, план, работа, ревью, деплой, готово.`;
      statuses = [status];
    }
    const list = this.tickets.list().filter((t) => statuses.includes(t.status));
    if (!list.length) return key ? `Статус "${arg}": тикетов нет.` : "Тикетов нет.";
    const out: string[] = [];
    for (const status of statuses) {
      const group = list.filter((t) => t.status === status);
      if (!group.length) continue;
      out.push(STATUS_RU[status]);
      for (const t of group.slice(0, 12)) {
        const priority = t.priority === "normal" ? "" : ` [${PRIORITY_RU[t.priority]}]`;
        const gate =
          t.gateStatus === "pending"
            ? t.gateKind === "question"
              ? " (нужны ответы)"
              : " (нужен апрув)"
            : t.gateStatus === "needs_work"
              ? " (правки)"
              : "";
        out.push(`- ${t.id}${priority} ${t.title.slice(0, 80)}${gate}`);
      }
      if (group.length > 12) out.push(`…и ещё ${group.length - 12}`);
    }
    return out.join("\n");
  }

  private async ticketCard(chatId: number, id: string): Promise<void> {
    const clean = id.trim();
    if (!clean) return this.send(chatId, "Укажи id: /ticket <id>");
    const ticket = this.tickets.get(clean);
    if (!ticket) return this.send(chatId, `Нет тикета ${clean}.`);
    const lines = [ticket.id, ticket.title, `Статус: ${STATUS_RU[ticket.status]}`, `Приоритет: ${PRIORITY_RU[ticket.priority]}`];
    if (ticket.planTotal) lines.push(`План: ${ticket.planDone} из ${ticket.planTotal}`);
    if (ticket.proofCount) lines.push(`Доказательств: ${ticket.proofCount}`);
    if (ticket.branch) lines.push(`Ветка: ${ticket.branch}`);
    if (ticket.mergedCommit) lines.push(`Коммит: ${ticket.mergedCommit.slice(0, 9)}`);
    if (ticket.deployError) lines.push(`Деплой: ${ticket.deployError.slice(0, 300)}`);
    if (ticket.gate?.status === "pending") {
      const label = ticket.gate.kind === "question" ? "Нужны ответы" : `Нужен апрув на коммит ${ticket.gate.commit.slice(0, 9)}`;
      lines.push("", `${label}: ${ticket.gate.question.slice(0, 1200)}`);
    }
    const notes = ticket.notes.slice(-3);
    if (notes.length) {
      lines.push("", "Последние заметки:");
      for (const note of notes) lines.push(`- ${note.text.slice(0, 300)}`);
    }
    const buttons =
      ticket.gate?.status === "pending" ? this.gateButtons(ticket.id, ticket.gate.kind === "question" ? "question" : "approval") : undefined;
    return this.send(chatId, lines.join("\n"), buttons);
  }

  private gateButtons(ticketId: string, kind: "approval" | "question" = "approval"): TelegramKeyboard {
    if (kind === "question") {
      return [[{ text: "Ответить", data: `gate:${ticketId}:needs` }]];
    }
    return [
      [
        { text: "Апрув", data: `gate:${ticketId}:approve` },
        { text: "Нужны правки", data: `gate:${ticketId}:needs` },
      ],
    ];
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
