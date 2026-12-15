import { sourceName, type JobTrigger, type LearningSource } from "@tsf/shared";
import { readFileSync } from "node:fs";
import { impactLevels, type Finding } from "./analysis.ts";
import { catalogue, groupKey, groupLink, type Catalogue, type Group } from "./catalogue.ts";
import type { Event } from "./history.ts";
import { insightCard, outcomeFilter, type EpisodeDetail } from "./cards.ts";
import type { ReportData } from "./run.ts";
import { levelOf, levels, reasons } from "./severity.ts";

const css = readFileSync(new URL("./report.css", import.meta.url), "utf8");
const maxHtml = 400_000; // TSF Pages limit, in characters
const esc = (x: string | number) => String(x).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
// Model prose can also come from a resumed run. Never rewrite a source quotation or its identifiers.
const prose = (s: string) => esc(s.replace(/(?<![\p{L}\p{N}_])тьютор(?:а|у|ом|е)?(?![\p{L}\p{N}_])/giu, "LearnHarness"));
const line = (label: string, value: string) => `<p><b>${label}</b> ${prose(value)}</p>`;
const kinds: Record<Event["kind"], string> = {
  text: "Сообщение", selection: "Выбранный вариант", option: "Вариант", thinking: "Собственное рассуждение",
  readingThinking: "Мысль при чтении", answer: "Ответ", result: "Результат", question: "Вопрос", feedback: "Объяснение", problem: "Задача",
};
function quote(e: EpisodeDetail["quotes"][number]) {
  const who = { learner: "Ты", tutor: "LearnHarness", choice: "Текст варианта", record: "Запись проверки" }[e.author];
  return `<figure><figcaption class="muted small">${who} — ${kinds[e.kind]}${e.partial ? " (часть ответа)" : ""} <span data-ago="${e.at}"></span></figcaption>
    <blockquote>${esc(e.text)}</blockquote></figure>`;
}

export function renderEpisode(root: number, id: string, detail: EpisodeDetail, group?: Group) {
  return `<style>${css}</style><div class="friction">
    ${group ? link(groupLink(root,group.id), "К проблеме") : link("learning-friction-" + root, "К отчёту")}
    <h1>${prose(detail.title)}</h1><p class="muted">${esc(detail.lesson)}</p>
    <p>${prose(detail.facts)}</p><p>${prose(detail.ending)}</p>
    <h2>Цитаты</h2>${detail.quotes.map(quote).join("")}
    <details><summary>Соседние реплики</summary>${detail.nearby.map(quote).join("")}</details></div>`;
}

type Outcome = Finding["outcome"];
// In display order. A lack of evidence about the outcome is distinct from an unanswered question.
const results = {
  unanswered: ["Твой вопрос остался без ответа", "bad"],
  moved: ["LearnHarness перешёл дальше, пока ты ещё путался", "bad"],
  unchecked: ["LearnHarness не проверил, понял ли ты тему", "warn"],
  changed: ["Ты понял, когда LearnHarness объяснил по-другому", "ok"],
  more: ["Ты понял, когда LearnHarness объяснил подробнее", "accent"],
  first: ["Ты понял с первого объяснения", "ok"],
  self: ["Ты сказал, что разобрался сам", "accent"],
  ongoing: ["Диалог продолжается", "muted"],
  unknown: ["Исход неизвестен", "muted"],
} as const satisfies Record<Outcome, readonly [string, string]>;
const labels: Record<Outcome, string> = {
  unanswered: "Вопрос без ответа", moved: "Перешли дальше слишком рано", unchecked: "Понимание не проверили",
  changed: "Помог другой подход", more: "Помогли подробности", first: "Понятно с первого раза",
  self: "Разобрался сам", ongoing: "Диалог продолжается", unknown: "Исход неизвестен",
};
const order = Object.keys(results) as Outcome[];
const urgency = (f: Finding) => f.impact === "критическое" ? -1 : order.indexOf(f.outcome);

export function prepare(data: ReportData, old?: Catalogue, tickets?: Set<string>) {
  const score = (a: Finding, b: Finding) => urgency(a) - urgency(b) || impactLevels.indexOf(b.impact) - impactLevels.indexOf(a.impact);
  const groups = data.groups.filter(g => g.episodes.length).map(g => ({ ...g, episodes: [...g.episodes].sort(score) }));
  groups.sort((a,b) => score(a.episodes[0], b.episodes[0]));
  return catalogue({ ...data, groups }, old, tickets);
}

export function render(data: ReportData, limit = maxHtml) {
  return renderView(prepare(data), limit, undefined, data.root ? undefined : data);
}

export function episodeCount(n: number) {
  return n + " " + (n % 100 >= 11 && n % 100 <= 14 ? "эпизодов" :
    n % 10 === 1 ? "эпизод" : [2,3,4].includes(n % 10) ? "эпизода" : "эпизодов");
}

function controls(root: number, g: Group) {
  const past = g.history.filter(k => k !== g.binding).map((k,i) => `<div class="row">
    <button class="report-link" data-past="${groupKey(root,k)}">Прежний тикет ${i+1}</button>
    ${g.review?.includes(k) ? `<button type="button" class="btn" data-bind="${k}">Связать с этой проблемой</button>` : ""}</div>`).join("");
  return past + (g.review ? '<button type="button" class="btn" data-bind="new">Оставить отдельно</button>' :
    `<button class="btn" type="button" data-discuss disabled>Разобрать с агентом</button>`);
}

export function renderView(view: Catalogue, limit = maxHtml, open?: string, inline?: ReportData) {
  const { root, groups } = view;
  const byId = new Map(inline?.groups.flatMap(g => g.episodes.map(e => [e.id, e] as const)));
  const episodes = groups.flatMap(g => g.episodes);
  const rows = order.map(key => ({ key, label: inline?.benchmark ? results[key][0] : labels[key],
    count: episodes.filter(f => f.outcome === key).length })).filter(r => r.count);
  const partial = view.partial ? (view.run ? link("run-" + view.run, "Частичный анализ") : "Частичный анализ") : "";
  const heading = `<style>${css}</style><div class="friction" lang="ru" data-run="${view.run ?? 0}"><header class="spread">
    <strong>Уроков — ${view.chats}. Эпизодов — ${episodes.length}</strong>
    ${partial ? `<span class="badge warn">${partial}</span>` : ""}
    ${view.preliminary ? '<span class="badge warn">Предварительная группировка</span>' : ""}
    ${open ? link("learning-friction-" + root,"К отчёту") : ""}
    ${root ? link("learning-friction-archive-0", "Архив") : ""}</header>
    ${!view.chats ? "<h2>Уроков за этот период не было</h2>" : !episodes.length
      ? view.partial ? "<p>Данных недостаточно для полного разбора</p>" : "<p>Подтверждённых проблем в обработанных данных нет</p>"
      : outcomeFilter(rows, episodes.length)}`;
  const cards = groups.map(g => {
    const level = levelOf(g.severity);
    const { label, color } = levels[level];
    const reason = g.severity?.episode && g.episodes.some(e => e.id === g.severity!.episode)
      ? `<p class="muted small">${reasons[g.severity.reason].text} ${root
        ? link("learning-friction-" + root + "-e-" + g.severity.episode, "Почему такая оценка")
        : ""}</p>` : "";
    const lessons = [...new Set(g.episodes.map(e => e.lesson))];
    const entries = g.episodes.map(e => {
      const [label, color] = results[e.outcome];
      const f = byId.get(e.id);
      const content = f ? `${line("Что произошло", f.facts)}${line("Что помогло", f.helped)}
        <p>Уточнений ${f.clarifications.length}, повторных объяснений ${f.repeats.length}</p>${f.evidence.map(quote).join("")}` :
        `<div data-facts="${esc(e.id)}"></div>${link("learning-friction-" + root + "-e-" + e.id, "Контекст и цитаты")}`;
      return `<article class="episode" id="e-${esc(e.id)}" data-outcome="${e.outcome}"><details>
        <summary><span class="badge ${color}">${inline?.benchmark ? label : labels[e.outcome]}</span>
        <span class="lesson muted">${esc(e.lesson)}</span><strong>${prose(e.title)}</strong></summary>${content}</details></article>`;
    }).join("");
    const related = g.related.map(e => link("learning-friction-" + root + "-e-" + e.id, e.lesson + " — " + e.title)).join("");
    const content = `<details class="problem" data-group="${g.id}" ${root ? `data-discussion="${groupKey(root,g.binding)}"` : ""}
      ${open === g.id ? "open data-current-episode" : ""}>
      <summary><span class="badge ${color}" data-severity="${level}">${label}</span> ${prose(g.title)}<span class="byline">
        <span data-lessons>${esc(lessons[0])}${lessons.length > 1 ? " и ещё " + (lessons.length-1) : ""}</span>
        <span data-count>${episodeCount(g.episodes.length)}</span>
        ${g.review ? '<span class="warn">Проверить связь</span>' : '<span class="accent" data-status></span>'}</span></summary>
      ${reason}<p>${prose(g.behavior)}\n${prose(g.effect)}</p>
      ${root ? controls(root,g) : ""}
      ${entries}<button type="button" class="report-link" data-extra hidden></button>
      ${related ? `<div class="related"><b>Связанные эпизоды</b>${related}</div>` : ""}</details>`;
    return insightCard(g.id, content);
  }).join("");
  const html = heading + cards + "</div>";
  if (html.length <= limit) return html;
  const more = root ? link("learning-friction-" + root, "Открыть все эпизоды") : "Подробности в шагах задания.";
  const compact = heading + more + "</div>";
  return compact.length <= limit ? compact : more;
}

export interface ReportItem {
  id: number;
  runId: number;
  title: string;
  source: LearningSource;
  trigger: JobTrigger;
  empty: number;
  partial: number;
  episodes: number;
}

const link = (id: string, label: string) => `<button type="button" class="report-link" data-learning="${esc(id)}">${esc(label)}</button>`;

export function renderIndex(items: ReportItem[], offset: number, more: boolean) {
  const title = offset ? "Архив отчётов" : "Последние отчёты";
  return `<style>${css}</style><div class="friction" lang="ru">

    <h2>${title}</h2><p class="small muted">Время московское</p>
    ${items.map(item => `<div class="coverage">
      ${item.empty ? esc(item.title) : link("learning-friction-" + item.id, item.title)}
      <div class="small muted">${sourceName(item.source)}. ${{ cron: "По расписанию", user: "Вручную", agent: "Из чата" }[item.trigger]}.
      ${item.empty ? "Уроков не было" : (item.partial ? "Частичный анализ. " : "") + "Эпизодов — " + item.episodes}.
      ${link("run-" + item.runId, "Запуск №" + item.runId)}</div></div>`).join("")}
    ${offset > 30 ? link("learning-friction-archive-" + (offset - 30), "Более новые") : ""}
    ${more ? link("learning-friction-archive-" + (offset + items.length), "Открыть более ранние отчёты") : ""}
  </div>`;
}
