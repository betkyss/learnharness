import { areas, outcomes, type Finding, type Problem } from "./analysis.ts";
import { VERSION } from "./config.ts";
import type { Event } from "./history.ts";
import type { Comparison } from "./periods.ts";
import type { ReportData } from "./run.ts";

const esc = (x: string | number) => String(x).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const money = (x: number) => "$" + Number(x.toFixed(6));
const percent = (x: number | null) => x === null ? "—" : Math.round(x * 1000) / 10 + "%";
const stat = (title: string, value: string | number, note: string) =>
  `<div class="card stat"><span class="label">${title}</span><strong class="value">${value}</strong><span class="note">${note}</span></div>`;
const list = (items: string[]) => `<ul class="list">${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
const line = (label: string, value: string) => `<p><b>${label}</b> ${esc(value)}</p>`;
const linked = (f: Finding) => `<a href="#e-${f.id}">${esc(f.title)}</a>`;
const kinds: Record<Event["kind"], string> = {
  text: "Сообщение", selection: "Выбранный вариант", option: "Вариант", thinking: "Собственное рассуждение",
  readingThinking: "Мысль при чтении", answer: "Ответ", result: "Результат", question: "Вопрос", feedback: "Объяснение", problem: "Задача",
};
function quote(e: Event) {
  const who = { learner: "Ученик", tutor: "Тьютор", choice: "Текст варианта", record: "Запись проверки" }[e.author];
  return `<figure><figcaption class="muted small">${who} — ${kinds[e.kind]}${e.side ? " в дополнительном диалоге" : ""}${e.active ? "" : " (предыстория)"}${e.partial ? " (часть ответа)" : ""} <span data-ago="${e.at}"></span></figcaption>
    <blockquote>${esc(e.text)}</blockquote><small class="faint mono">${esc([e.chat, e.side, e.message, e.field].filter(Boolean).join(" / "))}</small></figure>`;
}

function episode(f: Finding, data: ReportData) {
  const lesson = data.snapshot.lessons.find(l => l.id === f.chat)!;
  return `<section id="e-${f.id}" class="episode">
    <h3>${esc(lesson.title || "Урок")} — ${esc(f.concept)}</h3>
    ${line("Что произошло", f.facts)}
    <details open><summary>Дословные фрагменты</summary>${f.evidence.map(quote).join("")}</details>
    <h3>Интерпретация</h3>${line("Затруднение", f.difficulty)}${line("Действия тьютора", f.tutor)}${line("Действия ученика", f.learner)}
    ${line(outcomes[f.outcome] + ".", f.ending)}${line("Что помогло", f.helped)}
    ${line("Гипотеза", f.hypothesis)}${line("Другие объяснения", f.alternatives)}
    ${line("Что изменить", f.improvement)}${line("Как проверить", f.test)}
    <small class="muted">${esc(areas[f.area])}. Потенциальная ценность — ${f.value}. Уточнений ${f.clarifications.length}, повторных объяснений ${f.repeats.length}.</small>
  </section>`;
}
function card(p: Problem, i: number, data: ReportData) {
  return `<article class="card" data-rate="Разбор ${p.episodes[0].id}">
    <h2>${esc(p.title)}</h2>
    <p class="muted">Приоритет №${i + 1}. Независимых случаев ${p.episodes.length}, чатов ${new Set(p.episodes.map(f => f.chat)).size}.</p>
    ${p.episodes.map(f => `<div class="row"><span class="badge">${esc(f.category)}</span><span class="badge accent">Влияние — ${f.impact}</span><span class="badge">Уверенность — ${f.confidence}</span></div>${episode(f, data)}`).join("<hr>")}
  </article>`;
}

function period({ before, after, changes, days }: Comparison) {
  return `<details class="card"><summary>Последние ${days} дней — ${after.chats} чатов, ${after.episodes} эпизодов</summary>
    <p>Покрытие окон ${percent(after.covered)}. Частичных запусков ${after.incomplete}. Практика — ${after.practice} чатов.</p>
    <table><thead><tr><th>Доля затронутых чатов</th><th>Предыдущий период</th><th>Текущий</th></tr></thead><tbody>
    ${changes.map(c => `<tr><td>${esc(c.category)}</td><td>${percent(c.before)}</td><td>${percent(c.after)}</td></tr>`).join("")}
    <tr><td>Долгий цикл</td><td>${percent(before.prolongedShare)}</td><td>${percent(after.prolongedShare)}</td></tr></tbody></table>
    ${list(after.categories.map(c => `<b>${esc(c.category)}</b> — эпизодов ${c.episodes}, чатов ${c.chats}, уточнений ${c.clarifications}, повторов ${c.repeats}. ${Object.entries(c.outcomes).map(([k, n]) => esc(outcomes[k as keyof typeof outcomes]) + " — " + n).join(", ")}. ${Object.entries(c.methods).map(([m, n]) => esc(m) + " — " + n).join(", ")}`))}
    <p>Доля эпизодов с успешной сменой подхода ${percent(after.adaptedShare)}. Доля оставшихся без ответа среди реплик ученика со знаком вопроса ${percent(after.unansweredShare)}. Просьб сменить формат ${after.requests}. Среднее число сообщений до понимания ${after.meanInteractions?.toFixed(1) ?? "—"}.</p>
    <small class="muted">При малом числе наблюдений, пропусках или разном составе уроков делать выводы об эффективности рано. Сложность тем и версии промптов могут различаться. Сравнение не устанавливает причинность. Паузы не считаются временем учёбы.</small></details>`;
}

const directions: Record<string, string> = {
  prompt: "Изменения промптов", instruction: "Изменения промптов", interface: "Интерфейс", existing: "Существующие функции",
  feature: "Новые функции", other: "Дополнительные эксперименты", unknown: "Дополнительные эксперименты",
};
export function render(data: ReportData) {
  const { costs, metrics: m, errors, cfg, insight, comparisons, groups } = data;
  const episodes = groups.flatMap(p => p.episodes);
  const helpful = episodes.filter(f => f.methods.length && !/^недостаточно данных/i.test(f.helped));
  const ideas = new Map<string, string[]>();
  for (const f of episodes) {
    const k = directions[f.area] ?? "Логика обучения";
    if (!ideas.has(k)) ideas.set(k, []);
    ideas.get(k)!.push(`${esc(f.improvement)} — ${linked(f)}`);
  }
  const header = `<style>article,section,figure,td{overflow-wrap:anywhere} figure{margin:16px 0} blockquote{white-space:pre-wrap;color:var(--text);border-color:var(--accent)} summary{cursor:pointer;font-weight:600} .episode h3,details[open] summary{margin:20px 0 12px}.episode{scroll-margin:20px}.value{overflow-wrap:anywhere}</style>
    <main class="stack"><header><p class="muted">${data.benchmark ? "Синтетические примеры для проверки качества" : "Качество обучения за 24 часа"}</p><h1>Где LearnHarness может помочь лучше</h1>
    <span class="badge ${errors.length ? "warn" : "ok"}">${errors.length ? "Частичный анализ" : "Анализ завершён"}</span></header>
    <section><h2>Общая сводка</h2><div class="grid-4">
    ${stat("Активных чатов", m.chats, `Сообщений ученика ${m.messages}, дополнительных диалогов ${m.sides}`)}
    ${stat("Проверок", m.checks, `Верно ${m.correct}, неверно ${m.incorrect}, ошибок с уверенностью от ${cfg.highConfidence}% — ${m.confidentErrors}`)}
    ${stat("Обработано секций", m.assessed + " из " + m.sections, (cfg.filter ? "Отобрано " + m.selected : "Без фильтра") + ", исследовано подробно " + m.investigated)}
    ${stat("Подтверждённых эпизодов", m.findings, `Проблем ${m.problems}, повторяющихся ${m.recurring}`)}</div>
    <p>Стоимость ${money(costs.total)} при бюджете ${money(cfg.budget)}. Код $0, классификация ${money(costs.classify)}, исследования ${money(costs.subagent)}, обобщение ${money(costs.agent)}.</p>
    <small class="muted">Анализатор ${VERSION}. ${cfg.filter ? "Пробный порог " + cfg.threshold : "Фильтр отключён"}. Обменов на секцию до ${cfg.sectionSize}, перекрытие ${cfg.overlap}.</small>
    ${errors.length ? `<details open class="warn"><summary>Ошибки и пропуски — ${errors.length}</summary>${list(errors.slice(0, 100).map(esc))}${errors.length > 100 ? "Полный перечень в результате запуска." : ""}</details>` : ""}</section>
    <section><h2>Главные выводы</h2><p>${esc(insight || (episodes.length ? "Общая оценка недоступна. Ниже приведены подтверждённые эпизоды." : "Подтверждённых проблем в обработанных данных нет."))}</p></section>
    <h2>Найденные проблемы</h2>`;
  const footer = `<section><h2>Что сработало хорошо</h2>${helpful.length ? list(helpful.map(f => `${esc(f.methods.join(", "))} — ${esc(f.helped)}. ${linked(f)}`)) : "Недостаточно данных для оценки."}</section>
    <section><h2>Идеи для развития продукта</h2>${ideas.size ? [...ideas].map(([k, v]) => `<h3>${k}</h3>${list(v)}`).join("") : "Пока нет предложений, подтверждённых эпизодами."}</section>
    <h2>Динамика</h2>${comparisons.map(period).join("")}</main>`;
  // Respect the Pages limit without cutting through HTML, quoting a paraphrase or dropping archived evidence.
  const cards = groups.map((p, i) => card(p, i, data));
  let html = header + cards.join("") + footer;
  if (html.length > 400_000) {
    const warning = "<p class='warn'>Показана часть карточек из-за размера страницы. Полные доказательства сохранены в шагах TSF.</p>";
    html = header + warning;
    for (const c of cards) if (html.length + c.length < 399_950) html += c;
    html += "</main>";
  }
  return html;
}
