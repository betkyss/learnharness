import assert from "node:assert/strict";
import { test } from "node:test";
import { bind, catalogue } from "../src/learning-friction/catalogue.ts";
import { groupFindings } from "../src/learning-friction/grouping.ts";
import type { JobContext } from "#jobs";
import { outcomes, summarize, type Finding } from "../src/learning-friction/analysis.ts";
import { DAY, defaults } from "../src/learning-friction/config.ts";
import { counts, project } from "../src/learning-friction/history.ts";
import { details } from "../src/learning-friction/cards.ts";
import { render } from "../src/learning-friction/report.ts";
import { rankGroups, type Assessment } from "../src/learning-friction/severity.ts";
import { record } from "../src/learning-friction/periods.ts";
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
  return {
    snapshot, groups: [{ title: "Проверка", episodes: findings }], insight: "Итог", cfg: defaults,
    metrics: { ...counts([lesson], 90), sections: 2, assessed: 2, selected: 2, investigated: 2,
      findings: findings.length, problems: 1, recurring: 1 },
    errors: [], costs: { total: 0, agent: 0, subagent: 0, code: 0, classify: 0 }, benchmark: false,
  };
}

const ids = (html: string) => [...html.matchAll(/<article class="episode" id="e-([^"]+)"/g)].map(m => m[1]);

test("Pages ranked list and compact insight cards keep priority, outcome filters and accessible labels", () => {
  const items = (Object.keys(outcomes) as Finding["outcome"][]).map(k => episode(k, k));
  const html = render(report([...items, episode("blocked", "ongoing", { impact: "критическое" })]));
  assert.deepEqual(ids(html).slice(0, 4), ["blocked", "unanswered", "moved", "unchecked"]);
  assert.match(html, /name="outcome" value="all" checked/);
  assert.match(html, /class="list"/);
  assert.match(html, /Диалог продолжается/);
  assert.match(html, /Исход неизвестен/);
  for (const f of items) {
    assert.ok(html.includes('id="only-' + f.outcome + '"'));
    assert.ok(html.includes('data-outcome="' + f.outcome + '"'));
  }
  assert.doesNotMatch(html, /NaN|Infinity|Сравнение за|data-send|\[\[/);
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

test("partial reports link to Jobs without claiming absence of problems", () => {
  const data = report([]);
  const partial = render({ ...data, errors: ["<сбой>"], metrics: { ...data.metrics, selected: 0, investigated: 0 } });
  assert.match(partial, /Частичный анализ/);
  assert.doesNotMatch(partial, /сбой|Подробнее|Как прошёл анализ/);
  assert.doesNotMatch(partial, /проблем в обработанных данных нет|name="outcome"/);
});

test("147 real-size cards fit, with separate intact quotes and an archive fallback for very long lists", () => {
  const large = "слишком длинный фрагмент ".repeat(20_000);
  const items = Array.from({ length: 147 }, (_, i) => episode(String(i).padStart(20, "0"), "unchecked", {
    title: "Тема ".repeat(36), facts: "Сменилась тема", evidence: [{ ...lesson.events[0], text: large }],
  }));
  const data: ReportData = { ...report(items), root: 61, window: { start: 0, end, source: "local", title: "Период" } };
  const html = render(data);
  assert.ok(html.length <= 400_000);
  assert.equal(ids(html).length, 147);
  assert.equal(html.match(/data-create-ticket disabled/g)?.length, 1);
  assert.equal(html.match(/Контекст и цитаты/g)?.length, 147);
  assert.doesNotMatch(html, /слишком длинный фрагмент|data-send|Сравнение за/);
  assert.ok(details(data).every(e => e.detail.quotes[0].text === large));
  assert.match(render(data, 10_000), /Открыть все эпизоды/);
  assert.equal(ids(render(data, Infinity)).length, 147);
});

test("global synthesis brings six terminology episodes from different parts together, retaining a distinct issue and a secondary link", async () => {
  const cases = ["Запуск через Bun","Эвристика","Экземпляр и модель","Модель в коде","Сопоставимые задачи","through-agent","Не вернулся к упражнению"];
  const findings = cases.map((title,i) => episode("ep"+i, i === 2 ? "more" : i === 3 ? "changed" : "unchecked", {
    title, chat: i ? "second" : "first",
    evidence: Array.from({length: 23}, () => ({ ...lesson.events[0], text: title.repeat(60) })),
  }));
  const steps = new Map<string,unknown>();
  const stages: string[] = [];
  const job = {
    factory: { learning: { previous: () => undefined } },
    signal: new AbortController().signal,
    note() {},
    async step(key:string,fn:()=>unknown) {
      const result = await fn();
      steps.set(key,result);
      return result;
    },
    async agent(key:string,prompt:string) {
      const request = JSON.parse(prompt);
      stages.push(request.stage ?? "local");
      const episodes = request.episodes ?? request;
      const ids = episodes.filter((e:{title:string}) => e.title !== cases.at(-1)).map((e:{id:number}) => e.id);
      const other = episodes.find((e:{title:string}) => e.title === cases.at(-1));
      const groups = ids.length ? [{ title:"Новый термин до объяснения",ids }] : [];
      if (other) groups.push({ title:"Нет возврата",ids:[other.id] });
      if (request.stage) {
        assert.equal(episodes.length,7);
        Object.assign(groups[1], { related:[ids[0]] });
      }
      return { status:"done",cost:0,text:JSON.stringify({groups}) };
    },
  } as unknown as JobContext;
  const errors: string[] = [];
  const result = await groupFindings(job,findings,0,50,errors);
  assert.deepEqual(errors,[]);
  assert.ok(stages.filter(s => s==="local").length > 1);
  assert.deepEqual(stages.slice(-2), ["global","audit"]);
  assert.deepEqual(result.groups.map(p => p.episodes.length),[6,1]);
  assert.equal(result.groups[1].related?.length,1);
  assert.equal(result.groups[0].episodes.filter(e => e.outcome === "unchecked").length,4);
  assert.equal(new Set(result.groups.flatMap(p => p.episodes.map(e => e.id))).size,7);
  for (const bad of [[1,1],[1],[1,3]]) {
    const issues: string[] = [];
    const fallback = summarize(findings.slice(0,2),JSON.stringify({groups:[{title:"Ошибка",ids:bad}]}),issues,true);
    assert.ok(issues.length);
    assert.equal(fallback.groups.flatMap(p => p.episodes).length,2);
  }
  const short = await groupFindings(job,findings,15,15,errors);
  assert.equal(short.preliminary,true);
  assert.equal(short.remaining,true);
  assert.equal(short.groups.length,7);
});

test("continuation keeps archived groups hidden without hiding an active group on merge", () => {
  const a = episode("a","unchecked"), b = episode("b","more");
  const initial = catalogue({ ...report([a]), root:7, run:7 });
  initial.groups[0].archived = true;
  const next = catalogue({ ...report([a,b]), root:7, run:8 }, initial);
  assert.equal(next.groups[0].archived,true);
  const split = catalogue({ ...report([]), root:7, run:9,
    groups:[{title:"Одна",episodes:[a]},{title:"Вторая",episodes:[b]}] }, next);
  assert.ok(split.groups.every(g => g.archived));
  delete split.groups[1].archived;
  const merged = catalogue({ ...report([a,b]), root:7,run:10 },split);
  assert.ok(!merged.groups[0].archived);
});

test("continuation preserves the ticket on a growing group, asks before split/merge, retains history", () => {
  const a = episode("a","unchecked"), b = episode("b","more"), c = episode("c","first");
  const initial = catalogue({ ...report([a]), root:7, run:7 });
  const first = initial.groups[0].id;
  const next = catalogue({ ...report([a,b]), root:7, run:8 }, initial, new Set([first]));
  assert.equal(next.groups[0].id,first);
  assert.equal(next.groups[0].review,undefined);
  const split = catalogue({ ...report([]), root:7, run:9,
    groups:[{title:"Одна",episodes:[a]},{title:"Вторая",episodes:[b,c]}] }, next, new Set([first]));
  const [one,two] = split.groups;
  assert.deepEqual(one.review,[first]);
  assert.deepEqual(two.review,[first]);
  bind(split,one.id,first);
  assert.throws(() => bind(split,two.id,first));
  bind(split,two.id,"new");
  const merged = catalogue({ ...report([a,b,c]), root:7,run:10 },split,new Set([first,two.id]));
  assert.deepEqual(merged.groups[0].review,[first,two.id]);
  bind(merged,merged.groups[0].id,two.id);
  assert.equal(merged.groups[0].binding,two.id);
  assert.ok(merged.groups[0].history.includes(first));
  assert.equal(merged.groups[0].review,undefined);
});

test("group severity precedes lesson breadth, primary count and stable ties, regardless of lesson titles and related links", () => {
  const cases: [string, Assessment["reason"] | undefined, string[]][] = [
    ["pending", undefined, ["a", "b"]], ["unclear", "other", ["a"]],
    ["brief", "brief", ["a","b","c"]], ["answer", "clarified", ["a"]],
    ["redirect", "redirected", ["a"]], ["repeat", "repeated", ["a"]],
    ["same", "repeated", ["a","a","a"]], ["different", "repeated", ["a","b"]],
    ["blocked", "blocked", ["b"]],
  ];
  const data = report([]);
  data.snapshot.lessons = ["a","b","c"].map(id => ({ ...lesson, id }));
  data.groups = cases.map(([title,,ids]) => ({ title, episodes: ids.map((chat,i) => episode(title+i,"changed",{chat})) }));
  data.groups[4].related = data.groups[2].episodes;
  const view = catalogue(data);
  for (const [i,g] of view.groups.entries()) {
    const reason = cases[i][1];
    g.severity = !reason ? undefined : reason === "other" ? { stamp: g.id, reason } : { stamp:g.id, reason, episode:g.episodes[0].id };
  }
  rankGroups(view.groups, record(end, data.snapshot.lessons, data.groups.flatMap(g => g.episodes), defaults, false));
  assert.deepEqual(view.groups.map(g => g.title), ["blocked","different","same","redirect","repeat","answer","brief","unclear","pending"]);
});
