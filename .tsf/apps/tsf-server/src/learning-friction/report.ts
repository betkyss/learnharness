import { readFileSync } from "node:fs";
import { areas, impactLevels, outcomes, type Finding, type Problem } from "./analysis.ts";
import { VERSION } from "./config.ts";
import type { Event } from "./history.ts";
import type { Comparison } from "./periods.ts";
import type { ReportData } from "./run.ts";

const css = readFileSync(new URL("./report.css", import.meta.url), "utf8");
const maxHtml = 400_000; // TSF Pages limit, in characters
const esc = (x: string | number) => String(x).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const money = (x: number) => "$" + Number(x.toFixed(6));
const percent = (x: number | null) => x === null ? "нет данных" : Math.round(x * 1000) / 10 + "%";
const list = (items: string[]) => `<ul class="list">${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
const line = (label: string, value: string) => `<p><b>${label}</b> ${esc(value)}</p>`;
const kinds: Record<Event["kind"], string> = {
  text: "Сообщение", selection: "Выбранный вариант", option: "Вариант", thinking: "Собственное рассуждение",
  readingThinking: "Мысль при чтении", answer: "Ответ", result: "Результат", question: "Вопрос", feedback: "Объяснение", problem: "Задача",
};
function quote(e: Event) {
  const who = { learner: "Ученик", tutor: "Тьютор", choice: "Текст варианта", record: "Запись проверки" }[e.author];
  return `<figure><figcaption class="muted small">${who} — ${kinds[e.kind]}${e.side ? " в дополнительном диалоге" : ""}${e.active ? "" : " (предыстория)"}${e.partial ? " (часть ответа)" : ""} <span data-ago="${e.at}"></span></figcaption>
    <blockquote>${esc(e.text)}</blockquote><small class="faint mono">${esc([e.chat, e.side, e.message, e.field].filter(Boolean).join(" / "))}</small></figure>`;
}

type Outcome = Finding["outcome"];
// In display order. A lack of evidence about the outcome is distinct from an unanswered question.
const results = {
  unanswered: ["Вопрос без ответа", "вопрос остался без ответа", "bad"],
  moved: ["Перешли дальше при путанице", "тьютор пошёл дальше, пока оставалась путаница", "bad"],
  unchecked: ["Понимание не проверили", "тьютор не проверил, помогло ли объяснение", "warn"],
  changed: ["Помогла смена подхода", "помогла смена подхода", "ok"],
  more: ["Помогли пояснения", "помогли дополнительные пояснения", "accent"],
  first: ["Хватило первого объяснения", "хватило первого объяснения", "ok"],
  self: ["Ученик разобрался сам", "ученик сообщил, что разобрался сам", "accent"],
  ongoing: ["Диалог продолжается", "диалог ещё продолжается", "muted"],
  unknown: ["Исход неизвестен", "пока неясно, чем закончился разговор", "muted"],
} as const satisfies Record<Outcome, readonly [string, string, string]>;
const order = Object.keys(results) as Outcome[];
const resolved = new Set<Outcome>(["changed", "more", "first", "self"]);
const urgency = (f: Finding) => f.impact === "критическое" ? -1 : order.indexOf(f.outcome);

// Stable sorting leaves the existing problem priority as the tie-breaker.
function ranked(groups: Problem[]) {
  return groups.flatMap(group => group.episodes.map(f => ({ f, group })))
    .sort(({ f: a }, { f: b }) => urgency(a) - urgency(b) || impactLevels.indexOf(b.impact) - impactLevels.indexOf(a.impact));
}

const bar = (count: number, max: number) =>
  `<span class="bar" aria-hidden="true"><span style="width:${max ? 100 * count / max : 0}%"></span></span>`;
const short = (s: string, n: number) => s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, "") + "…";

function overview(data: ReportData, episodes: ReturnType<typeof ranked>) {
  const count = episodes.length;
  const first = episodes[0]?.f;
  const partial = data.errors.length > 0;
  const top = `<header><div class="spread small muted"><span>${data.benchmark ? "Синтетические примеры для проверки качества" : "Качество обучения за 24 часа"}</span>
    <span class="badge ${partial ? "warn" : "ok"}">${partial ? "Частичный анализ" : "Анализ завершён"}</span></div>`;
  if (!first) return top + `<h1>${partial ? "Данных недостаточно для полного разбора" : "Подтверждённых проблем в обработанных данных нет"}</h1></header>`;
  const totals = new Map<Outcome, number>();
  for (const { f } of episodes) totals.set(f.outcome, (totals.get(f.outcome) ?? 0) + 1);
  const title = count === 1 || first.impact === "критическое" ? short(first.title, 140)
    : `В ${totals.get(first.outcome)} из ${count} эпизодов ${results[first.outcome][1]}`;
  const helped = resolved.has(first.outcome) && !/^недостаточно данных/i.test(first.helped);
  const advice = helped ? first.helped : first.improvement;
  const keys = order.filter(k => totals.has(k));
  // Native radio controls work with keyboard, touch and the sandbox, without a script or an agent call.
  const rules = keys.map(k => `.friction:has(#only-${k}:checked) .episode:not([data-outcome="${k}"]){display:none}`).join("\n");
  return `${top}<h1>${esc(title)}</h1>
    ${/^недостаточно данных/i.test(advice) ? "" : `<p class="lead"><b>${helped ? "Что помогло" : "Что изменить"}</b> — ${esc(short(advice, 220))}</p>`}</header>
    <style>${rules}</style>
    <div class="filters" role="radiogroup" aria-labelledby="outcome-title" data-rate="Исходы учебных эпизодов">
    <h2 id="outcome-title">Чем закончились эпизоды</h2>
    <div class="spread small muted"><span>${keys.length > 1 ? "Выберите исход, чтобы увидеть примеры" : "Раскройте эпизод для разбора"}</span>
      <label class="all"><input class="sr" type="radio" name="outcome" value="all" checked>Все ${count}</label></div>
    ${keys.map(k => `<label class="result" style="--tone:var(--${results[k][2]})">
      <input class="sr" type="radio" name="outcome" value="${k}" id="only-${k}"><span>${results[k][0]}</span>
      ${bar(totals.get(k)!, count)}<b class="amount">${totals.get(k)}</b></label>`).join("")}</div>`;
}

function episode(f: Finding, group: Problem, lesson: string, maxQuestions: number, evidence: string) {
  const [label, , color] = results[f.outcome];
  const n = f.clarifications.length;
  return `<details class="episode" id="e-${esc(f.id)}" data-outcome="${f.outcome}">
    <summary class="episode-title"><span>${esc(f.title)}
      <span class="outcome small muted"><span class="dot" style="--tone:var(--${color})"></span>${label}${f.impact === "критическое" ? " — критическое влияние" : ""}</span></span>
      ${bar(n, maxQuestions)}<span class="num"><span class="sr">Уточнений </span>${n}</span></summary>
    <div class="reading" data-rate="Разбор ${esc(f.id)}">
      <h3>${esc(lesson)} — ${esc(f.concept)}</h3>
      ${line("Что произошло", f.facts)}
      ${line(outcomes[f.outcome], f.ending)}
      ${line("Что изменить", f.improvement)}${line("Как проверить", f.test)}
      <p class="muted small">Влияние — ${f.impact}. Уверенность в выводе — ${f.confidence}. Уточнений ${n}, повторных объяснений ${f.repeats.length}.</p>
      ${evidence}
      <details><summary>Контекст и возможные причины</summary>
        ${line("Затруднение", f.difficulty)}${line("Действия тьютора", f.tutor)}${line("Действия ученика", f.learner)}
        ${line("Что помогло", f.helped)}${f.methods.length ? line("Приёмы", f.methods.join(", ")) : ""}
        ${line("Гипотеза", f.hypothesis)}${line("Другие объяснения", f.alternatives)}
        ${line("Группа", group.title)}<p class="muted small">Эпизодов в группе — ${group.episodes.length}. ${esc(f.category)}. ${areas[f.area]}. Потенциальная ценность — ${f.value}.</p>
      </details>
    </div></details>`;
}

function takeaways(episodes: ReturnType<typeof ranked>, insight: string) {
  const helpful = episodes.filter(({ f }) => f.methods.length && !/^недостаточно данных/i.test(f.helped));
  const ideas = Map.groupBy(episodes, ({ f }) => f.area);
  return `<details><summary>Общие выводы и идеи для улучшения</summary>
    ${insight ? `<p>${esc(insight)}</p>` : ""}
    ${helpful.length ? `<h3>Что сработало хорошо</h3>${list(helpful.map(({ f }) =>
      `<b>${esc(f.methods.join(", "))}</b> — ${esc(f.helped)}`))}` : ""}
    ${[...ideas].map(([area, entries]) => `<h3>${areas[area]}</h3>${list(entries.map(({ f }) =>
      `<b>${esc(f.title)}</b> — ${esc(f.improvement)}`))}`).join("")}</details>`;
}

function period({ before, after, changes, days }: Comparison) {
  const window = (p: Comparison["after"]) => p.runs
    ? `Охват ${percent(p.covered)}. Чатов — ${p.chats}, эпизодов — ${p.episodes}, частичных запусков — ${p.incomplete}.`
    : "нет данных";
  return `<details><summary>Сравнение за ${days} дней</summary>
    <dl class="kv"><dt>Предыдущие ${days} дней</dt><dd>${window(before)}</dd><dt>Последние ${days} дней</dt><dd>${window(after)}</dd></dl>
    ${before.chats && after.chats ? `<div class="scroll"><table><thead><tr><th>Доля затронутых чатов</th><th>Раньше</th><th>Сейчас</th></tr></thead><tbody>
    ${changes.map(c => `<tr><td>${esc(c.category)}</td><td>${percent(c.before)}</td><td>${percent(c.after)}</td></tr>`).join("")}
    <tr><td>Долгий цикл</td><td>${percent(before.prolongedShare)}</td><td>${percent(after.prolongedShare)}</td></tr></tbody></table></div>`
    : "<p>Для сравнения периодов нет данных.</p>"}
    ${list(after.categories.map(c => `<b>${esc(c.category)}</b> — эпизодов ${c.episodes}, чатов ${c.chats}, уточнений ${c.clarifications}, повторов ${c.repeats}. ${Object.entries(c.outcomes).map(([k, n]) => esc(outcomes[k as Outcome]) + " — " + n).join(", ")}. ${Object.entries(c.methods).map(([m, n]) => esc(m) + " — " + n).join(", ")}`))}
    <p>Чатов с практикой — ${after.practice}. Доля эпизодов с успешной сменой подхода — ${percent(after.adaptedShare)}. Доля вопросов без ответа среди реплик ученика со знаком вопроса — ${percent(after.unansweredShare)}. Просьб сменить формат — ${after.requests}. Среднее число сообщений до понимания — ${after.meanInteractions?.toFixed(1) ?? "нет данных"}.</p>
    <p class="small muted">Состав уроков и охват могут различаться. Сравнение не устанавливает причинность. Паузы не считаются временем учёбы.</p></details>`;
}

function diagnostics({ metrics: m, costs, cfg, errors }: ReportData) {
  return `<details><summary>Как прошёл анализ${errors.length ? ` — ошибок и пропусков ${errors.length}` : ""}</summary>
    ${errors.length ? `<div class="warn">${list(errors.slice(0, 100).map(esc))}${errors.length > 100 ? "Полный перечень в результате запуска." : ""}</div>` : ""}
    <dl class="kv"><dt>Активность</dt><dd>Чатов — ${m.chats}, сообщений ученика — ${m.messages}, дополнительных диалогов — ${m.sides}.</dd>
    <dt>Проверки</dt><dd>Всего ${m.checks}. Верно ${m.correct}, неверно ${m.incorrect}, ошибок с уверенностью от ${cfg.highConfidence}% — ${m.confidentErrors}.</dd>
    <dt>Обработка секций</dt><dd>Оценено ${m.assessed} из ${m.sections}. Отобрано ${m.selected}, полностью разобрано ${m.investigated}.</dd>
    <dt>Результат</dt><dd>Эпизодов — ${m.findings}, проблем — ${m.problems}, повторяющихся — ${m.recurring}.</dd>
    <dt>Стоимость</dt><dd>${money(costs.total)} при бюджете ${money(cfg.budget)}. Код $0, классификация ${money(costs.classify)}, исследования ${money(costs.subagent)}, обобщение ${money(costs.agent)}.</dd>
    <dt>Анализатор ${VERSION}</dt><dd>${cfg.filter ? "Пробный порог " + cfg.threshold : "Фильтр отключён"}. Обменов на секцию до ${cfg.sectionSize}, перекрытие ${cfg.overlap}.</dd></dl></details>`;
}

export function render(data: ReportData) {
  const { groups, snapshot, insight, comparisons, metrics } = data;
  const episodes = ranked(groups);
  const lessons = new Map(snapshot.lessons.map(l => [l.id, l.title]));
  const maxQuestions = episodes.reduce((max, { f }) => Math.max(max, f.clarifications.length), 0);
  const start = `<style>${css}</style><div class="friction" lang="ru">${overview(data, episodes)}
    ${episodes.length ? '<section class="episodes"><div class="spread"><h2>Разбор эпизодов</h2><span class="small muted">Уточнения ученика</span></div>' : ""}`;
  const coverage = metrics.selected ? `Полностью разобрано ${metrics.investigated} из ${metrics.selected} отобранных секций.`
    : "Для подробного разбора секции не отобраны.";
  const end = `${episodes.length ? "</section>" : ""}
    <p class="coverage small muted">Чатов — ${metrics.chats}. ${coverage} Всего секций — ${metrics.sections}.</p><footer>`;
  const extras = [
    episodes.length ? takeaways(episodes, insight) : "",
    diagnostics(data),
    ...comparisons.map(period),
  ];
  // Reserve space for the analysis of each episode before filling in complete quotes, in priority order.
  const warning = '<p class="warn">Часть материалов не поместилась на странице. Полные разборы и цитаты сохранены в шагах задания TSF.</p>';
  const omitted = '<p class="warn">Цитаты к этому эпизоду остались в шагах задания TSF.</p>';
  const closing = "</footer></div>";
  const missing = (key: Outcome, n: number) => `<p class="episode warn" data-outcome="${key}">${results[key][0]}. За пределами страницы осталось эпизодов — ${n}.</p>`;
  const reserve = order.reduce((sum, k) => sum + missing(k, episodes.length).length, 0);
  let left = maxHtml - start.length - end.length - closing.length - warning.length - reserve;
  let truncated = false;
  const rows: { html: string; f: Finding }[] = [];
  const skipped = new Map<Outcome, number>();
  for (const { f, group } of episodes) {
    const html = episode(f, group, lessons.get(f.chat) || "Урок", maxQuestions, omitted);
    if (html.length > left) {
      truncated = true;
      skipped.set(f.outcome, (skipped.get(f.outcome) ?? 0) + 1);
      continue;
    }
    rows.push({ html, f });
    left -= html.length;
  }
  const notices = [...skipped].map(([k, n]) => missing(k, n)).join("");
  left += reserve - notices.length;
  const footer = extras.filter(section => {
    if (section.length > left) { truncated = true; return false; }
    left -= section.length;
    return true;
  });
  for (const row of rows) {
    const { evidence } = row.f;
    const quotes = `<details class="evidence"><summary>Дословные фрагменты (${evidence.length})</summary>${evidence.map(quote).join("")}</details>`;
    if (quotes.length - omitted.length > left) { truncated = true; continue; }
    left -= quotes.length - omitted.length;
    row.html = row.html.replace(omitted, () => quotes);
  }
  return start + (truncated ? warning : "") + rows.map(row => row.html).join("") + notices + end + footer.join("") + closing;
}
