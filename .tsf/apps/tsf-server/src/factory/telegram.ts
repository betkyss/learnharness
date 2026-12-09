// TelegramService: the board in a phone. A single-user bot with an interactive inline menu, structured question-answer
// flows, English action buttons, deduplicated deploy alerts, and full slash-command parity. The token lives only in the
// root .env as TELEGRAM_BOT_TOKEN; settings.telegram holds whether it runs and who may use it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  TICKET_STATUSES,
  formatGateAnswers,
  formatGateQuestions,
  optionLetter,
  type DeployTargetStatus,
  type Ticket,
  type TicketMeta,
  type TicketPriority,
  type TicketQuestion,
  type TicketQuestionAnswer,
  type TicketStatus,
} from "@tsf/shared";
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

export interface TelegramBotCommand {
  command: string;
  description: string;
}

/** The Bot API surface the service uses; tests inject a fake. */
export interface TelegramApi {
  getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TelegramUpdate[]>;
  sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<void>;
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
      await post(
        "sendMessage",
        {
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
          ...replyMarkup(buttons),
        },
        AbortSignal.timeout(15_000),
      );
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
            ...replyMarkup(buttons),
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

interface QaWizardState {
  step: "qa";
  ticketId: string;
  index: number;
  answers: Record<string, { selected: string[]; custom?: string }>;
  note?: string;
  awaitingText?: { mode: "custom"; questionIndex: number } | { mode: "note" };
}

type Wizard =
  | { step: "title" }
  | { step: "details"; title: string }
  | { step: "priority"; title: string; description: string }
  | { step: "reason"; ticketId: string }
  | QaWizardState;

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

function gateLabelForList(t: Pick<TicketMeta, "status" | "gateStatus" | "gateKind">): string {
  if (t.status === "done" || t.status === "pending_deploy") return "";
  if (t.gateStatus === "pending") return t.gateKind === "question" ? " (нужны ответы)" : " (нужен апрув)";
  if (t.gateStatus === "answered" || (t.gateKind === "question" && t.gateStatus === "needs_work")) return " (ответы отправлены)";
  if (t.gateStatus === "needs_work") return " (правки)";
  return "";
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
  private commandsRegistered = false;
  private lastBoardDeployKey: string | null = null;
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

  /** A ticket reached Waiting for Human with a pending gate: ask approval or structured developer answers. */
  async notifyAskApproval(ticketId: string): Promise<void> {
    const target = this.notifyTarget();
    if (!target) return;
    const ticket = this.tickets.get(ticketId);
    if (!ticket?.gate || ticket.gate.status !== "pending") return;
    const isQuestion = ticket.gate.kind === "question";
    const text = isQuestion
      ? [`Ждёт ответа: ${ticket.title}`, `${ticket.id}`, "", formatGateQuestions(ticket.gate).slice(0, 3500)].join("\n")
      : [`Нужен апрув: ${ticket.title}`, `${ticket.id}, коммит ${ticket.gate.commit.slice(0, 9)}`, ticket.gate.question.slice(0, 1200)].join("\n");
    await this.safely(() => this.send(target, text, this.gateButtons(ticket)));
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
    if (text) await this.safely(() => this.send(target, text));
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
    if (text.startsWith("/")) {
      const [raw, ...rest] = text.split(/\s+/);
      await this.onCommand(raw.replace(/@\w+$/, ""), rest.join(" ").trim(), chatId);
      return;
    }
    const wizard = this.wizards.get(chatId);
    if (wizard) return this.feedWizard(wizard, text, chatId);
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
        this.wizards.set(chatId, { step: "title" });
        return this.send(chatId, "Новый тикет.\nКак назвать? Пришли название.", [[{ text: "Cancel", data: "wiz:cancel" }]]);
      case "/cancel": {
        const had = this.wizards.delete(chatId);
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
      case "reason": {
        this.wizards.delete(chatId);
        try {
          const before = this.tickets.get(wizard.ticketId);
          const isQuestion = before?.gate?.kind === "question";
          const decision = isQuestion ? "answered" : "needs_work";
          const updated = this.tickets.answerGate(wizard.ticketId, decision, text);
          await this.agent().sendAnswer(updated, decision, text);
          return this.send(
            chatId,
            isQuestion
              ? `Ответы отправлены по тикету ${wizard.ticketId}. Карточка перенесена в Queue.`
              : `Сказал агенту доработать: ${wizard.ticketId}. Карточка перенесена в Queue.`,
            [[{ text: "Меню", data: "m:home" }]],
          );
        } catch (error) {
          return this.send(chatId, `Не вышло: ${(error as Error).message}`);
        }
      }
      case "qa": {
        if (!wizard.awaitingText) {
          return this.send(chatId, "Используй кнопки под вопросом или нажми Custom answer / Add comment.");
        }
        const ticket = this.tickets.get(wizard.ticketId);
        const questions = ticket?.gate?.status === "pending" ? ticket.gate.questions : undefined;
        if (!ticket || !questions?.length) {
          this.wizards.delete(chatId);
          return this.send(chatId, "Вопросы по этому тикету уже неактуальны.", [[{ text: "Меню", data: "m:home" }]]);
        }
        const mode = wizard.awaitingText;
        wizard.awaitingText = undefined;
        if (mode.mode === "custom") {
          const q = questions[mode.questionIndex];
          if (q) {
            const cur = wizard.answers[q.id] ?? { selected: [] };
            wizard.answers[q.id] = {
              selected: q.multiSelect ? cur.selected : [],
              custom: text.slice(0, 1500),
            };
            if (!q.multiSelect) wizard.index = Math.min(questions.length, mode.questionIndex + 1);
            else wizard.index = mode.questionIndex;
          }
        } else {
          wizard.note = text.slice(0, 4000);
          wizard.index = questions.length;
        }
        return this.renderQaStep(chatId, ticket, wizard);
      }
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
    const [kind, first, second, third] = raw.split(":");

    // Menu navigation
    if (kind === "m") {
      await this.answer(cb.id);
      if (first === "home") return this.showMainMenu(chatId, msgId);
      if (first === "board") return this.showBoard(chatId, msgId);
      if (first === "tickets") return this.showTicketStatusPicker(chatId, msgId);
      if (first === "s" && second) return this.showTicketsByStatus(chatId, second, msgId);
      if (first === "open") {
        const ticketId = raw.slice("m:open:".length);
        return this.ticketCard(chatId, ticketId, msgId);
      }
      if (first === "new") {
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

    // Human gate actions
    if (kind === "gate" && first) {
      if (second === "approve") return this.approve(chatId, first, cb.id);
      if (second === "answer") return this.startQaWizard(chatId, first, cb.id);
      if (second === "needs") {
        const ticket = this.tickets.get(first);
        if (!ticket?.gate || ticket.gate.status !== "pending") {
          await this.answer(cb.id);
          return;
        }
        const isQuestion = ticket.gate.kind === "question";
        if (isQuestion && ticket.gate.questions?.length) {
          return this.startQaWizard(chatId, first, cb.id);
        }
        this.wizards.set(chatId, { step: "reason", ticketId: first });
        await this.answer(cb.id, isQuestion ? "Send answers" : "Send feedback");
        return this.send(
          chatId,
          isQuestion
            ? `Пришли ответы по тикету ${first} (можно одним сообщением по пунктам).`
            : `Что поправить в тикете ${first}? Пришли текст.`,
          [[{ text: "Cancel", data: "wiz:cancel" }]],
        );
      }
    }

    // Interactive Q&A wizard callbacks
    if (kind === "qa") {
      return this.onQaCallback(chatId, msgId, cb.id, first, second, third);
    }

    await this.answer(cb.id);
    await this.send(chatId, "Не понял кнопку.");
  }

  // ---------------------------------------------------------------- structured Q&A wizard

  private async startQaWizard(chatId: number, ticketId: string, callbackId: string): Promise<void> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket?.gate || ticket.gate.status !== "pending") {
      await this.answer(callbackId);
      return;
    }
    if (ticket.gate.kind !== "question" || !ticket.gate.questions?.length) {
      this.wizards.set(chatId, { step: "reason", ticketId });
      await this.answer(callbackId, "Send answers");
      return this.send(chatId, `Пришли ответы по тикету ${ticketId}.`, [[{ text: "Cancel", data: "wiz:cancel" }]]);
    }
    const wizard: QaWizardState = { step: "qa", ticketId, index: 0, answers: {} };
    this.wizards.set(chatId, wizard);
    await this.answer(callbackId);
    return this.renderQaStep(chatId, ticket, wizard);
  }

  private async onQaCallback(
    chatId: number,
    msgId: number | undefined,
    callbackId: string,
    action: string | undefined,
    arg1: string | undefined,
    arg2: string | undefined,
  ): Promise<void> {
    const wizard = this.wizards.get(chatId);
    if (!wizard || wizard.step !== "qa") {
      await this.answer(callbackId, "Session expired");
      return;
    }
    const ticket = this.tickets.get(wizard.ticketId);
    const questions = ticket?.gate?.status === "pending" ? ticket.gate.questions : undefined;
    if (!ticket || !questions?.length) {
      this.wizards.delete(chatId);
      await this.answer(callbackId);
      return this.render(chatId, "Вопросы по этому тикету уже закрыты.", [[{ text: "Меню", data: "m:home" }]], msgId);
    }

    if (action === "cancel") {
      this.wizards.delete(chatId);
      await this.answer(callbackId, "Cancelled");
      return this.render(chatId, "Выбор ответов отменён.", [[{ text: "Меню", data: "m:home" }]], msgId);
    }

    if (action === "reset") {
      wizard.index = 0;
      wizard.answers = {};
      wizard.note = undefined;
      wizard.awaitingText = undefined;
      await this.answer(callbackId, "Reset");
      return this.renderQaStep(chatId, ticket, wizard, msgId);
    }

    if (action === "o") {
      const qi = Number(arg1);
      const oi = Number(arg2);
      const q = questions[qi];
      const opt = q?.options[oi];
      if (!q || !opt) {
        await this.answer(callbackId);
        return;
      }
      wizard.awaitingText = undefined;
      const cur = wizard.answers[q.id] ?? { selected: [] };
      if (q.multiSelect) {
        const exists = cur.selected.includes(opt.id);
        const next = exists ? cur.selected.filter((id) => id !== opt.id) : [...cur.selected, opt.id];
        wizard.answers[q.id] = { ...cur, selected: next };
        wizard.index = qi;
        await this.answer(callbackId, exists ? "Unchecked" : "Selected");
      } else {
        wizard.answers[q.id] = { selected: [opt.id] };
        wizard.index = Math.min(questions.length, qi + 1);
        await this.answer(callbackId, `Selected ${optionLetter(oi)}`);
      }
      return this.renderQaStep(chatId, ticket, wizard, msgId);
    }

    if (action === "c") {
      const qi = Number(arg1);
      const q = questions[qi];
      if (!q) {
        await this.answer(callbackId);
        return;
      }
      wizard.index = qi;
      wizard.awaitingText = { mode: "custom", questionIndex: qi };
      await this.answer(callbackId, "Type custom answer");
      return this.send(
        chatId,
        `Напиши свой вариант ответа для вопроса ${qi + 1}:\n${q.prompt}`,
        [[{ text: "Cancel", data: "qa:cancel" }]],
      );
    }

    if (action === "next") {
      const q = questions[wizard.index];
      if (q && !this.isQaAnswered(wizard, q)) {
        await this.answer(callbackId, "Pick an option or Custom answer");
        return;
      }
      wizard.awaitingText = undefined;
      wizard.index = Math.min(questions.length, wizard.index + 1);
      await this.answer(callbackId);
      return this.renderQaStep(chatId, ticket, wizard, msgId);
    }

    if (action === "back") {
      wizard.awaitingText = undefined;
      wizard.index = Math.max(0, wizard.index - 1);
      await this.answer(callbackId);
      return this.renderQaStep(chatId, ticket, wizard, msgId);
    }

    if (action === "note") {
      wizard.awaitingText = { mode: "note" };
      await this.answer(callbackId, "Type additional note");
      return this.send(chatId, "Напиши дополнительный комментарий к ответам:", [[{ text: "Cancel", data: "qa:cancel" }]]);
    }

    if (action === "send") {
      const missing = questions.findIndex((q) => !this.isQaAnswered(wizard, q));
      if (missing >= 0) {
        wizard.index = missing;
        await this.answer(callbackId, `Answer question ${missing + 1}`);
        return this.renderQaStep(chatId, ticket, wizard, msgId);
      }
      const payload: TicketQuestionAnswer[] = questions.map((q) => {
        const entry = wizard.answers[q.id] ?? { selected: [] };
        return { questionId: q.id, selected: entry.selected, ...(entry.custom ? { custom: entry.custom } : {}) };
      });
      const note = wizard.note;
      this.wizards.delete(chatId);
      try {
        const updated = this.tickets.answerGate(ticket.id, "answered", note, payload);
        await this.agent().sendAnswer(updated, "answered", note);
        await this.answer(callbackId, "Answers sent");
        const summary = formatGateAnswers(questions, payload, note);
        return this.render(
          chatId,
          `Ответы отправлены по тикету ${ticket.id}.\nКарточка перенесена в Queue, агент продолжает работу.\n\n${summary}`,
          [[{ text: "Меню", data: "m:home" }]],
          msgId,
        );
      } catch (error) {
        await this.answer(callbackId, "Error");
        return this.send(chatId, `Не вышло: ${(error as Error).message}`);
      }
    }

    await this.answer(callbackId);
  }

  private isQaAnswered(wizard: QaWizardState, q: TicketQuestion): boolean {
    const entry = wizard.answers[q.id];
    return Boolean(entry && (entry.selected.length > 0 || entry.custom?.trim()));
  }

  private async renderQaStep(chatId: number, ticket: Ticket, wizard: QaWizardState, editMessageId?: number): Promise<void> {
    const questions = ticket.gate?.questions ?? [];
    if (wizard.index >= questions.length) {
      const answersArr: TicketQuestionAnswer[] = questions.map((q) => {
        const entry = wizard.answers[q.id] ?? { selected: [] };
        return { questionId: q.id, selected: entry.selected, ...(entry.custom ? { custom: entry.custom } : {}) };
      });
      const lines = [
        `Проверь ответы: ${ticket.title}`,
        ticket.id,
        "",
        formatGateAnswers(questions, answersArr, wizard.note),
      ];
      const buttons: TelegramKeyboard = [
        [{ text: "Send my answers", data: "qa:send" }],
        [
          { text: wizard.note ? "Edit comment" : "Add comment", data: "qa:note" },
          { text: "Back", data: "qa:back" },
        ],
        [
          { text: "Reset", data: "qa:reset" },
          { text: "Cancel", data: "qa:cancel" },
        ],
      ];
      return this.render(chatId, lines.join("\n"), buttons, editMessageId);
    }

    const qi = wizard.index;
    const q = questions[qi];
    const entry = wizard.answers[q.id] ?? { selected: [] };
    const lines = [
      `${ticket.title}`,
      `Вопрос ${qi + 1} из ${questions.length}${q.multiSelect ? " (можно выбрать несколько)" : ""}`,
      "",
      q.prompt,
      "",
    ];
    q.options.forEach((opt, oi) => {
      const picked = entry.selected.includes(opt.id) ? "✓ " : "";
      lines.push(`${picked}${optionLetter(oi)}) ${opt.label}${opt.description ? ` — ${opt.description}` : ""}`);
    });
    if (entry.custom) lines.push("", `Свой вариант: ${entry.custom}`);

    const buttons: TelegramKeyboard = q.options.map((opt, oi) => {
      const checked = entry.selected.includes(opt.id) ? "✓ " : "";
      return [{ text: clipButton(`${checked}${optionLetter(oi)}. ${opt.label}`, 48), data: `qa:o:${qi}:${oi}` }];
    });
    buttons.push([{ text: entry.custom ? "Edit custom answer" : "Custom answer", data: `qa:c:${qi}` }]);

    const nav: TelegramButton[] = [];
    if (qi > 0) nav.push({ text: "Back", data: "qa:back" });
    if (q.multiSelect || this.isQaAnswered(wizard, q)) {
      nav.push({ text: qi === questions.length - 1 ? "Review answers" : "Next", data: "qa:next" });
    }
    nav.push({ text: "Cancel", data: "qa:cancel" });
    buttons.push(nav);

    return this.render(chatId, lines.join("\n"), buttons, editMessageId);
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

  /** The human gate from the bot: same effects as the UI card's Approve — gate, agent answer, merge and deploy. */
  private async approve(chatId: number, ticketId: string, callbackId: string): Promise<void> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      await this.answer(callbackId);
      return this.send(chatId, `Нет тикета ${ticketId}.`);
    }
    if (!ticket.gate || ticket.gate.status !== "pending") {
      await this.answer(callbackId);
      return;
    }
    if (ticket.gate.kind === "question") {
      await this.answer(callbackId, "Answers needed");
      return this.send(chatId, `Тикет ${ticketId} ждёт твоих ответов, а не апрува. Нажми «Answer questions».`);
    }
    const updated = this.tickets.answerGate(ticketId, "approved");
    await this.answer(callbackId, "Approved");
    await this.send(chatId, `Принято: ${ticketId}. Мержу и деплою.`);
    await this.agent().sendAnswer(updated, "approved");
    try {
      const res = await this.deploy.mergeAndDeploy(ticketId);
      this.lastBoardDeployKey = res.status === "deployed" ? `deployed:${res.mergedCommit}` : null;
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

  private async ticketCard(chatId: number, id: string, editMessageId?: number): Promise<void> {
    const clean = id.trim();
    if (!clean) return this.send(chatId, "Укажи id: /ticket <id>");
    const ticket = this.tickets.get(clean);
    if (!ticket) return this.send(chatId, `Нет тикета ${clean}.`);
    const lines = [ticket.id, ticket.title, `Статус: ${STATUS_RU[ticket.status]}`, `Приоритет: ${PRIORITY_RU[ticket.priority]}`];
    if (ticket.planTotal) lines.push(`План: ${ticket.planDone} из ${ticket.planTotal}`);
    if (ticket.proofCount) lines.push(`Доказательств: ${ticket.proofCount}`);
    if (ticket.branch) lines.push(`Ветка: ${ticket.branch}`);
    if (ticket.mergedCommit) lines.push(`Коммит: ${ticket.mergedCommit.slice(0, 9)}`);
    if (ticket.deployedCommit) lines.push(`Задеплоено: ${ticket.deployedCommit.slice(0, 9)}`);
    if (ticket.deployError) lines.push(`Деплой: ${ticket.deployError.slice(0, 300)}`);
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
    if (ticket.gate?.status === "pending") {
      buttons.push(...this.gateButtons(ticket));
    }
    buttons.push([
      { text: "Тикеты", data: "m:tickets" },
      { text: "Меню", data: "m:home" },
    ]);
    return this.render(chatId, lines.join("\n"), buttons, editMessageId);
  }

  private gateButtons(ticket: Pick<Ticket, "id" | "gate">): TelegramKeyboard {
    if (ticket.gate?.kind === "question") {
      const action = ticket.gate.questions?.length ? "answer" : "needs";
      return [[{ text: "Answer questions", data: `gate:${ticket.id}:${action}` }]];
    }
    return [
      [
        { text: "Approve", data: `gate:${ticket.id}:approve` },
        { text: "Needs work", data: `gate:${ticket.id}:needs` },
      ],
    ];
  }

  private async render(chatId: number, text: string, buttons?: TelegramKeyboard, editMessageId?: number): Promise<void> {
    const api = this.api();
    if (!api) return;
    if (editMessageId !== undefined && api.editMessage && text.length <= 4000) {
      try {
        await api.editMessage(chatId, editMessageId, text, buttons);
        return;
      } catch {
        // Fall through to sending a fresh message if the original cannot be edited.
      }
    }
    await this.send(chatId, text, buttons);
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
