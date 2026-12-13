import assert from "node:assert/strict";
import { test } from "node:test";
import { outcomes, type Finding } from "../src/learning-friction/analysis.ts";
import { DAY, defaults } from "../src/learning-friction/config.ts";
import { counts, project } from "../src/learning-friction/history.ts";
import { compare, record } from "../src/learning-friction/periods.ts";
import { render } from "../src/learning-friction/report.ts";
import type { ReportData } from "../src/learning-friction/run.ts";

const end = 60 * DAY;
const lesson = project({ id: "one", title: "Тема <1>", messages: [
  { id: "a", timestamp: end - 2, role: "user", content: "Почему? $&" },
  { id: "b", timestamp: end - 1, role: "assistant", content: "Пример <script>" },
] }, end);

function episode(id: string, outcome: Finding["outcome"], extra: Partial<Finding> = {}): Finding {
  return {
    id, chat: lesson.id, start: id, at: end - 2, title: id, category: "Объяснение", concept: "Пример",
    facts: "Сменилась тема", difficulty: "Путаница", tutor: "Ответил", learner: "Уточнил",
    ending: "Обсудили", helped: "Пример с числами", hypothesis: "Темп", alternatives: "Усталость",
    improvement: "Проверить ещё раз", test: "Новая задача", outcome, area: "check",
    impact: "среднее", confidence: "высокая", value: "средняя", evidence: lesson.events,
    clarifications: [], repeats: [], requests: [], methods: [], prolonged: false, ...extra,
  };
}

function report(findings: Finding[]): ReportData {
  const snapshot = { lessons: [lesson], end, files: 1, errors: [] };
  const daily = record(end, [lesson], findings, defaults, false);
  return {
    snapshot, groups: [{ title: "Проверка", episodes: findings }], insight: "Итог", cfg: defaults,
    metrics: { ...counts([lesson], 90), sections: 2, assessed: 2, selected: 2, investigated: 2,
      findings: findings.length, problems: 1, recurring: 1 },
    errors: [], costs: { total: 0, agent: 0, subagent: 0, code: 0, classify: 0 }, benchmark: false,
    comparisons: [compare([daily], end, 7), compare([daily], end, 30)],
  };
}

const ids = (html: string) => [...html.matchAll(/<details class="episode" id="e-([^"]+)"/g)].map(m => m[1]);

test("one row per episode, outcome filters, independent clarification scale and closed, escaped evidence", () => {
  const html = render(report([
    episode("success", "changed", { clarifications: ["a", "b"] }),
    episode("zero", "unchecked"),
    episode("important", "unchecked", { impact: "высокое", clarifications: ["c"] }),
  ]));
  assert.deepEqual(ids(html), ["important", "zero", "success"]);
  assert.match(html, /В 2 из 3 эпизодов LearnHarness не проверил, понял ли ты тему/);
  assert.match(html, /id="only-unchecked"[^]*?<b class="amount">2<\/b>/);
  assert.match(html, /id="only-changed"[^]*?<b class="amount">1<\/b>/);
  assert.doesNotMatch(html, /id="only-unknown"|<details[^>]* open|<script>|NaN|Infinity/);
  assert.match(html, /name="outcome" value="all" checked/);
  assert.match(html, /e-important"[^]*?width:50%/);
  assert.match(html, /e-zero"[^]*?width:0%/);
  assert.equal(html.match(/<blockquote>/g)?.length, 6);
  assert.match(html, /Почему\? \$&amp;[^]*?Пример &lt;script&gt;/);
  assert.match(html, /Предыдущие 7 дней<\/dt><dd>нет данных/);
  assert.match(html, /Последние 7 дней<\/dt><dd>Охват 14.3%/);
  assert.doesNotMatch(html, /<table>/);
});

test("the chart, episode labels, expanded details and comparisons use the same direct wording", () => {
  const html = render(report([
    episode("miss", "unchecked"), episode("another", "changed"), episode("details", "more"),
  ]));
  assert.match(html, /Удалось ли тебе разобраться\?/);
  const plain = html.replace(/<\/?strong>/g, "");
  for (const [key, label] of Object.entries({
    unchecked: "LearnHarness не проверил, понял ли ты тему",
    changed: "Ты понял, когда LearnHarness объяснил по-другому",
    more: "Ты понял, когда LearnHarness объяснил подробнее",
  })) {
    assert.ok(plain.includes(`id="only-${key}"><span>${label}</span>`));
    const row = plain.split(`data-outcome="${key}">`).at(-1)!.split("</summary>")[0];
    assert.ok(row.includes(label));
    assert.ok(plain.includes(`<b>${label}</b>`));
    assert.ok(plain.includes(`${label} — 1`));
  }
  assert.doesNotMatch(html, /тьютор|ученик/iu);
});

test("legacy wording is changed in generated prose only, preserving original evidence", () => {
  const text = "Тьютор ответил <пример>";
  const html = render(report([episode("saved", "unchecked", {
    title: text, facts: "После объяснения тьютора", area: "instruction",
    evidence: [{ ...lesson.events[0], text }, { ...lesson.events[1], text }],
  })]));
  assert.match(html, /LearnHarness ответил &lt;пример&gt;/);
  assert.match(html, /После объяснения LearnHarness/);
  assert.match(html, /Ты — Сообщение/);
  assert.match(html, /LearnHarness — Сообщение/);
  assert.equal(html.match(/<blockquote>Тьютор ответил &lt;пример&gt;<\/blockquote>/g)?.length, 2);
  assert.doesNotMatch(html.replace(/<blockquote>.*?<\/blockquote>/g, ""), /тьютор/iu);
});

test("critical episodes first, then unanswered, moved and unchecked; all outcomes remain distinct", () => {
  const items = (Object.keys(outcomes) as Finding["outcome"][]).map(k => episode(k, k));
  const html = render(report([...items, episode("blocked", "ongoing", { impact: "критическое" })]));
  assert.deepEqual(ids(html).slice(0, 4), ["blocked", "unanswered", "moved", "unchecked"]);
  assert.match(html, /<h1>blocked<\/h1>/);
  assert.equal(html.match(/class="result"/g)?.length, items.length);
  assert.match(html, /Диалог продолжается/);
  assert.match(html, /Исход неизвестен/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test("resolved headline credits the useful method; partial reports do not claim no problems", () => {
  const data = report([episode("example", "changed", { methods: ["Образец"] })]);
  assert.match(render(data), /<b>Что помогло<\/b> — Пример с числами/);
  const partial = render({ ...data, groups: [], errors: ["<сбой>"], metrics: { ...data.metrics, findings: 0, selected: 0, investigated: 0 } });
  assert.match(partial, /Частичный анализ/);
  assert.match(partial, /&lt;сбой&gt;/);
  assert.doesNotMatch(partial, /проблем в обработанных данных нет|<fieldset|role="radiogroup"|0 из 0/);
});

test("large report keeps smaller cases and counts, never publishes a cut-off quotation", () => {
  const large = "слишком длинный фрагмент ".repeat(20_000);
  const html = render(report([
    episode("long", "unanswered", { evidence: [{ ...lesson.events[0], text: large }] }),
    episode("oversize", "moved", { facts: large }),
    episode("fits", "unchecked"),
  ]));
  assert.ok(html.length <= 400_000);
  assert.deepEqual(ids(html), ["long", "fits"]);
  assert.match(html, /Цитаты к этому эпизоду остались/);
  assert.match(html, /data-outcome="moved">LearnHarness перешёл дальше, пока ты ещё путался. За пределами страницы осталось эпизодов — 1/);
  assert.doesNotMatch(html, /слишком длинный фрагмент/);
  assert.equal(html.match(/<blockquote>/g)?.length, 2);
  assert.ok(html.endsWith("</footer></div>"));
});
