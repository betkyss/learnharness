// Telegram cards are pure views. Callback paths carry a short list cursor so Back also works after a restart.
import {
  COMMAND_OUTCOMES, TICKET_PRIORITIES, canCancelTicket, isTicketStatus, localCommitNextStep,
  type DeployTargetStatus, type LocalCommitRequest, type Ticket, type TicketMeta, type TicketPriority, type TicketStatus,
} from "@tsf/shared";
import type { TelegramButton, TelegramKeyboard } from "./telegram.ts";
import { telegramGateKey } from "./telegram-gates.ts";

export interface Card { text: string; buttons: TelegramKeyboard }
export const button = (text: string, data: string): TelegramButton => ({ text, data });
export const home = button("🏠 Меню", "m:home");
export const back = (data: string) => [button("‹ Назад", data), home];
export const open = (id: string) => button("📄 К тикету", `m:open:${id}`);
export const shortcuts = [["📥 Решения", "📋 Доска"], ["➕ Тикет", "💻 MacBook"]];
export const shortcutCommands = new Map([
  [shortcuts[0][0], "/decisions"], [shortcuts[0][1], "/board"],
  [shortcuts[1][0], "/new"], [shortcuts[1][1], "/macbook"],
]);

const statuses: Record<TicketStatus, string> = {
  queue: "📥 Очередь", plan: "📐 План", in_progress: "🛠 В работе",
  review: "💬 На проверке", pending_deploy: "🚀 Ждут выкладки", done: "✅ Готово",
  cancelled: "🚫 Отменённые",
};
const priorities: Record<TicketPriority, string> = {
  low: "Низкий", normal: "Обычный", high: "Высокий", urgent: "Срочный",
};

export function clipButton(text: string, max = 42): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
}

function decision(t: TicketMeta): string | undefined {
  if (t.status !== "review") return;
  if (t.learningRunId) return "📚";
  if (t.localCommitStatus === "pending") return "📝";
  if (t.gateStatus === "pending") return t.gateKind === "command" ? "⌨️" : t.gateKind === "question" ? "💬" : "🔎";
}

export function mainMenu(list: TicketMeta[], st: DeployTargetStatus): Card {
  const count = list.filter(decision).length;
  return {
    text: `LearnHarness Factory\n${count ? `Нужны решения — ${count}` : "Все запросы разобраны"}`,
    buttons: [
      [button(`📥 Решения  ${count}`, "m:decisions"), button("📋 Доска", "m:board")],
      [button("➕ Тикет", "m:new"), button(`💻 MacBook${st.pendingCount ? `  ${st.pendingCount}` : ""}`, "m:mac")],
      [button("❔ Справка", "m:help")],
    ],
  };
}

// Indices are in already delivered callbacks. Append new lists without moving old cursors.
const lists = ["queue", "plan", "in_progress", "review", "pending_deploy", "done", "active", "decisions", "cancelled"] as const;
type List = typeof lists[number];
const listName = (list: List) => list === "active" ? "📋 Все активные" : list === "decisions" ? "📥 Решения" : statuses[list];
const matches = (t: TicketMeta, list: List) =>
  list === "decisions" ? !!decision(t) : list === "active" ? t.status !== "done" && t.status !== "cancelled" : t.status === list;
const cursor = (list: List, page = 0) => `${lists.indexOf(list)}.${page}`;
const listButton = (list: List, tickets: TicketMeta[]) =>
  button(`${listName(list)}  ${tickets.filter(t => matches(t, list)).length}`, `l:${cursor(list)}`);

export function board(tickets: TicketMeta[], st: DeployTargetStatus): Card {
  const item = (list: List) => listButton(list, tickets);
  return {
    text: `📋 Доска LearnHarness\n${macStatus(st)}`,
    buttons: [
      [item("decisions")], [item("queue"), item("plan")], [item("in_progress"), item("review")],
      [item("pending_deploy"), item("done")], [item("cancelled"), item("active")],
      [button("➕ Тикет", "m:new"), button("🔄 Обновить", "m:board"), home],
    ],
  };
}

export function ticketList(tickets: TicketMeta[], arg: string): Card {
  const [index, rawPage] = arg.split(".");
  const list = isTicketStatus(arg) || arg === "active" || arg === "decisions" ? arg : lists[Number(index)];
  if (!list) return { text: "Неизвестный статус. Выберите колонку на доске.", buttons: [back("m:board")] };
  const items = tickets.filter(t => matches(t, list)).sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  const size = 5;
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const page = Math.max(0, Math.min(last, Math.trunc(Number(rawPage)) || 0));
  const start = page * size;
  const buttons = items.slice(start, start + size).map(t => {
    const icon = decision(t) ?? (t.priority === "urgent" ? "🚩" : statuses[t.status].split(" ")[0]);
    return [button(clipButton(`${icon} ${t.title}`), `t:card:${t.id}:${cursor(list, page)}`)];
  });
  const pager = [];
  if (page) pager.push(button("‹ Предыдущие", `l:${cursor(list, page - 1)}`));
  if (page < last) pager.push(button("Ещё ›", `l:${cursor(list, page + 1)}`));
  if (pager.length) buttons.push(pager);
  buttons.push([button("📋 Доска", "m:board"), home]);
  const count = items.length ? `${start + 1}–${Math.min(start + size, items.length)} из ${items.length}` :
    list === "decisions" ? "Все запросы разобраны" : "Здесь пока нет тикетов";
  return { text: `${listName(list)}\n${count}`, buttons };
}

export function gateActions(ticket: Ticket): TelegramKeyboard {
  const local = ticket.localCommit;
  if (local?.status === "pending") return [
    [button("🔎 Проверить локальные правки", `lv:${ticket.id}:${local.key}`)],
    [button("⏸ Отложить", `ld:${ticket.id}:${local.key}`)],
  ];
  const gate = ticket.gate;
  if (gate?.status !== "pending") return [];
  const target = `${ticket.id}:${telegramGateKey(gate)}`;
  if (gate.command) return [
    [button("🔎 Посмотреть команду", `cv:${target}`), button("✖ Отклонить", `cd:${target}`)],
  ];
  if (gate.kind === "question") {
    const count = gate.questions?.length;
    return count ? [
      [button(`💬 Ответить по шагам (${count})`, `gq:${target}`)],
      [button("✍️ Ответить на всё текстом", `gt:${target}`)],
    ] : [[button("✍️ Ответить", `gq:${target}`)]];
  }
  return [[button("🔎 Проверить изменения", `ga:${target}`), button("✍️ На доработку", `gn:${target}`)]];
}

export function proofActions(ticket: Ticket): TelegramKeyboard {
  return ticket.proofs.length ? [[button(`🖼 Пруфы  ${ticket.proofs.length}`, `p:${ticket.id}`)]] : [];
}

export function proofCard(ticket: Ticket, index: number): Card {
  const { id, title, proofs } = ticket;
  const pager = [];
  if (index > 0) pager.push(button("‹ Предыдущий", `pf:${id}:${proofs[index - 1].id}`));
  if (index + 1 < proofs.length) pager.push(button("Следующий ›", `pf:${id}:${proofs[index + 1].id}`));
  const text = [title, `Пруф ${index + 1} из ${proofs.length}`, proofs[index].caption].filter(Boolean).join("\n");
  return { text, buttons: [...(pager.length ? [pager] : []), [open(id)]] };
}

export function ticketCard(ticket: Ticket, part = "card", from = ""): Card {
  const { id, title, gate, localCommit } = ticket;
  const link = (tab: string) => `t:${tab}:${id}${from ? ":" + from : ""}`;
  const context = gate?.status === "pending" ? gate.question : "";
  if (part !== "card") {
    const section: Record<string, () => string> = {
      spec: () => [context, ticket.description].filter(Boolean).join("\n\n"),
      plan: () => ticket.plan.map(p => `${p.done ? "✅" : "◻️"} ${p.text}`).join("\n\n"),
      notes: () => ticket.notes.slice(-3).map(n => n.text).join("\n\n"),
      tech: () => [
        id, `Приоритет — ${priorities[ticket.priority]}`, ticket.branch && `Ветка — ${ticket.branch}`,
        gate && `Коммит запроса — ${gate.commit.slice(0, 9)}`,
        ticket.mergedCommit && `Слияние — ${ticket.mergedCommit.slice(0, 9)}`,
        ticket.deployedCommit && `Выложен — ${ticket.deployedCommit.slice(0, 9)}`,
        ticket.deployError, localCommit?.error, ticket.proofCount && `Материалов проверки — ${ticket.proofCount}`,
      ].filter(Boolean).join("\n"),
    };
    return { text: `${title}\n\n${section[part]?.() || "Нет данных"}`, buttons: [back(link("card"))] };
  }
  const lines = [title, statuses[ticket.status] + (ticket.planTotal ? `   План ${ticket.planDone} из ${ticket.planTotal}` : "")];
  if (ticket.learningRunId && ticket.status === "review") lines.push("📚 Решение принимается в TSF → Запрос к человеку.");
  if (gate?.command?.outcome) lines.push(COMMAND_OUTCOMES[gate.command.outcome]);
  if (gate?.status === "running") lines.push("⏳ Команда выполняется");
  if (gate?.status === "pending" && gate.question) lines.push(clipButton(gate.question, 150));
  if (localCommit?.status === "deferred") lines.push("⏸ Слияние отложено");
  const buttons = [...gateActions(ticket), ...proofActions(ticket)];
  const extra = [];
  if (ticket.description || context) extra.push(button("📄 Описание", link("spec")));
  if (ticket.planTotal) extra.push(button("📋 План", link("plan")));
  if (extra.length) buttons.push(extra);
  buttons.push([...(ticket.notes.length ? [button("📝 Заметки", link("notes"))] : []), button("⚙ Данные", link("tech"))]);
  if (canCancelTicket(ticket)) buttons.push([button("🚫 Отменить тикет", link("cancel"))]);
  buttons.push(back(from ? `l:${from}` : "m:board"));
  return { text: lines.join("\n"), buttons };
}

export function localCommitPreview(ticket: Ticket, request: LocalCommitRequest): Card {
  const text = [
    `📝 ${ticket.title}`, request.summary, ...request.files.map(path => path.replace(/[\x00-\x1f]/g, " ")),
    "", `Коммит в ${request.branch}`, request.message, "", localCommitNextStep(request),
  ].join("\n");
  return { text, buttons: [
    ...proofActions(ticket),
    [button("✅ Закоммитить и продолжить", `lc:${ticket.id}:${request.key}`)],
    [button("⏸ Отложить", `ld:${ticket.id}:${request.key}`), open(ticket.id)],
  ] };
}

export interface TicketDraft { key: string; title: string; description: string; priority: TicketPriority }
export function newTicketCard(draft: TicketDraft): Card {
  const action = (name: string) => `new:${draft.key}:${name}`;
  const pick = (p: TicketPriority) => button((draft.priority === p ? "✓ " : "") + priorities[p], action(p));
  return {
    text: [draft.title, draft.description].filter(Boolean).join("\n\n"),
    buttons: [
      TICKET_PRIORITIES.slice(0, 2).map(pick), TICKET_PRIORITIES.slice(2).map(pick),
      [button("✅ Создать тикет", action("create"))],
      [button("✍️ Изменить", action("edit")), button("✖ Отмена", action("cancel"))],
    ],
  };
}

export const macStatus = (st: DeployTargetStatus) =>
  st.checkedAt === null ? "💻 MacBook ещё не проверяли" : st.reachable ? "🟢 MacBook онлайн" : "💻 MacBook офлайн";
export const macActions = () => [
  button("🔄 Проверить", "m:probe"), button("📦 Очередь", `l:${cursor("pending_deploy")}`),
];
export function macCard(st: DeployTargetStatus): Card {
  const buttons = [macActions()];
  if (st.pendingCount && !st.deploying) buttons.push([button("🔎 Проверить перед выкладкой", "m:deploy")]);
  if (st.lastError) buttons.push([button("ℹ️ Подробнее", "m:error")]);
  buttons.push([home]);
  return {
    text: `${macStatus(st)}\n${st.deploying ? "⏳ Идёт выкладка" : st.pendingCount ? `Ждут выкладки — ${st.pendingCount}` : "Выкладки не ожидаются"}`,
    buttons,
  };
}
