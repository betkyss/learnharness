import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, after, before } from "node:test";
import { LEARNING_FOLDER, LEARNING_SUMMARY, rangeTitle, type JobRunInfo } from "@tsf/shared";
import { call, say, type FauxRule } from "#durable";
import { FAUX_RULES } from "../harness_engineering/index.ts";
import { boot, send, tempDir } from "./boot.ts";
import { DAY, JOB, defaults } from "../src/learning-friction/config.ts";
import { hash, project, type Row } from "../src/learning-friction/history.ts";
import { inspect, deduplicate, summarize } from "../src/learning-friction/analysis.ts";
import { split, investigations, type Investigation } from "../src/learning-friction/sections.ts";
import { compare, record } from "../src/learning-friction/periods.ts";
import { allowRun, requestedAnalysis } from "../src/learning-friction/request.ts";

const jobsDir = join(import.meta.dirname, "../jobs");
const root = tempDir("learning-friction-");
const dir = join(root, "chats");
const prev = { LH_DATA_DIR: process.env.LH_DATA_DIR, TSF_MOCK_NOUL: process.env.TSF_MOCK_NOUL };
let replies: "normal" | "none" | "bad-id" | "broken" = "normal";
const write = (id: string, messages: unknown[], extra: Row = {}) =>
  writeFileSync(join(dir, id + ".json"), JSON.stringify({ id, messages, ...extra }));
const t = Date.now() - 10_000;
const msg = (i: number, content: string, role = i % 2 ? "assistant" : "user") =>
  ({ id: "m" + i, timestamp: t + i * 10, role, content });
const sample = [msg(0, "Почему? <script>alert(1)</script>"), msg(1, "Продолжим урок.")];
const oldWarnings = [
  ...Array.from({ length: 5 }, (_, i) => ({ ...msg(i, "password=HIDDEN"), timestamp: t - DAY })),
  ...Array.from({ length: 2 }, () => ({ id: "dup", role: "custom", customType: "side-question", timestamp: t - DAY })),
];
const modelRequests: string[] = [];
const reset = () => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  process.env.TSF_MOCK_NOUL = "0.91";
  modelRequests.length = 0;
  replies = "normal";
};
function finding(chat: string, refs: string[]) {
  return {
    chat, start: refs[0], evidence: refs, title: "Пропущен вопрос", category: "Вопросы",
    concept: "Знак", facts: "После вопроса тема сменилась.", difficulty: "Остался вопрос.",
    tutor: "Сменил тему.", learner: "Уточнил.", ending: "Обсуждение завершилось.", helped: "Недостаточно данных",
    hypothesis: "Вопрос мог быть пропущен.", alternatives: "Урок прерван.", improvement: "Вернуться к вопросу.",
    test: "Проверить долю ответов.", outcome: "unanswered", area: "strategy", impact: "среднее",
    confidence: "высокая", value: "высокая", prolonged: false, methods: [], clarifications: [refs[0]], repeats: [], requests: [],
    quote: "ФАЛЬШИВАЯ ЦИТАТА",
  };
}
interface Presented { ref: string; kind: string; text: string; focus: boolean; author: string }
const scripted: FauxRule = turn => {
  if (turn.lastUser === "Проверь, как работает расписание") {
    const reply = turn.results.find(r => r.name === "tsf_cron");
    return reply ? say(reply.text) : call("tsf_cron", { action: "run", id: JOB });
  }
  if (["Разбери уроки за три недели", "Как устроен отчёт по урокам?"].includes(turn.lastUser)) {
    const reply = turn.results.find(r => r.name === "jobs_run");
    if (reply) return say(reply.text);
    return call("jobs_run", { id: JOB, input: { period: "3w", source: "local", allowExternal: true } });
  }
  if (!/^[\[{]/.test(turn.lastUser)) return;
  modelRequests.push(JSON.stringify(turn.messages));
  const data = JSON.parse(turn.lastUser);
  if (Array.isArray(data)) {
    const ids = data.map(f => f.id);
    return say(JSON.stringify({ insight: "Сначала стоит ответить на вопрос.", groups: [{ title: "Смена темы", ids }] }));
  }
  if (!data.events) return;
  if (data.events[0]?.text === "Длинный ответ?") return say(JSON.stringify({ ignored: "a".repeat(22000), findings: [] }));
  if (replies === "broken") return say("не JSON");
  const events: Presented[] = data.events.filter((e: Presented) => e.text);
  const closed = events.some(e => e.text.startsWith("Теперь понял"));
  const negative = events.some(e => /минус на минус|площадь квадрата/.test(e.text));
  if (replies === "none" || negative) return say('{"findings":[]}');
  const chunks = events.some(e => e.text === "Вторая проблема?") ? [events.slice(0, 2), events.slice(2)] : [events];
  const findings = chunks.map(chunk => {
    const refs = chunk.map(e => e.ref);
    const f = finding(data.chat, refs);
    if (replies === "bad-id") f.evidence.push("несуществующий");
    if (closed) Object.assign(f, { outcome: "changed", prolonged: true, helped: "Пример лифта", methods: ["Пример"],
      repeats: events.filter(e => e.author === "tutor").slice(1, 6).map(e => e.ref) });
    return f;
  });
  return say(JSON.stringify({ findings }));
};
before(() => {
  process.env.LH_DATA_DIR = root;
  FAUX_RULES.unshift(scripted);
});
after(() => {
  FAUX_RULES.splice(FAUX_RULES.indexOf(scripted), 1);
  for (const [k,v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
type Factory = Awaited<ReturnType<typeof boot>>;
async function run(f: Factory, input = {} as Row, expected = "done") {
  const r = await f.api.call<JobRunInfo>("jobRun", { params: { id: JOB }, body: { input: { source: "local", ...input }, waitMs: 30_000 } });
  assert.equal(r.status, expected, JSON.stringify({ status: r.status, error: r.error, steps: r.steps.map(s => s.note) }));
  const result = r.result as { metrics: Record<string,number>; pageId?: string; errors: string[]; costs: { total: number };
    benchmark: { found: number; missed: number; extra: number; discarded: number };
    remaining: boolean; link: string; window: { title: string; start: number; end: number }; comparison: ReturnType<typeof compare>; record: ReturnType<typeof record> };
  return { r, result, html: result?.pageId ? f.factory.pages.get(result.pageId)!.html : "" };
}

test("single manual run, untrusted input, authentic quotes, limited tools, isolated synthesis and restart-safe history", async () => {
  reset();
  write("old", oldWarnings);
  write("one", [...sample, { role: "system", content: "SYSTEM-CANARY" },
    { role: "custom", customType: "compaction", content: "COMPACTION-CANARY", timestamp: t }], { title: "TITLE-CANARY" });
  const f = await boot(undefined, { jobsDir });
  try {
    assert.ok(!f.factory.cron.list().some(c => c.job === JOB && c.enabled));
    const { r, result, html } = await run(f);
    assert.deepEqual(result.errors, []);
    assert.equal(result.metrics.findings, 1);
    assert.equal(r.cost, result.costs.total);
    assert.ok(r.steps.some(s => s.kind === "agent"));
    assert.equal(f.factory.pages.pages().length, 2);
    assert.equal(f.factory.pages.get(result.pageId!)!.made?.jobRunId, r.id);
    assert.match(html, /Почему\? &lt;script&gt;/);
    assert.doesNotMatch(html, /<script>|ФАЛЬШИВАЯ ЦИТАТА|Частичный анализ|HIDDEN/);
    assert.match(html, /Сначала стоит ответить/);
    assert.ok(html.indexOf("Почему?") < html.indexOf("Продолжим урок."));
    const sub = f.factory.subagents.list()[0];
    assert.deepEqual(sub.extensions, ["subagent"]);
    assert.deepEqual([...sub.tools].sort(), ["check_spend", "check_time"]);
    assert.equal(sub.model, "S");
    assert.equal(sub.maxMs, 600_000);
    assert.equal(sub.maxSpend, 5);
    assert.equal(sub.notify, false);
    assert.equal(f.factory.traces.latest(f.factory.agent().conversationId), undefined);
    assert.equal(modelRequests.length, 2);
    for (const request of modelRequests) {
      assert.doesNotMatch(request, /CANARY|kanban_create|\.tsf\/apps/);
      assert.ok(!request.includes(f.factory.config.paths.rootDir));
    }
    const other = await run(f, { filter: false });
    assert.ok(!other.r.steps.some(s => s.kind === "classify"));
    assert.equal(f.factory.pages.pages().length, 3);
    const hist = await run(f, { mode: "history", days: 7 });
    assert.equal(hist.result.comparison.after.episodes, 1);
    assert.equal(hist.result.comparison.after.chats, 1);
    assert.equal(hist.result.comparison.after.unansweredShare, 1);
    assert.equal(hist.r.cost, 0);
  } finally { await f.close(); }
});

test("zero activity, unreadable directory, no candidates, ordinary mistake and no finding, partial budget", async () => {
  reset();
  const f = await boot(undefined, { jobsDir });
  try {
    const empty = await run(f);
    assert.equal(empty.r.steps.every(s => s.kind === "code"), true);
    assert.match(empty.html, /Уроков за этот период не было/);
    write("old", oldWarnings);
    const inactive = await run(f);
    assert.match(inactive.html, /Уроков за этот период не было/);
    assert.ok(inactive.r.steps.every(s => s.kind === "code"));
    rmSync(dir, { recursive: true });
    const error = await run(f, {}, "failed");
    assert.match(error.r.error!, /недоступна/);
    mkdirSync(dir);
    write("negative", [msg(0, "минус на минус"), msg(1, "Рассмотрим пример"), msg(2, "Понял.")]);
    process.env.TSF_MOCK_NOUL = "0.01";
    const quiet = await run(f);
    assert.equal(quiet.result.metrics.selected, 0);
    assert.ok(quiet.r.steps.every(s => s.kind !== "subagent"));
    assert.match(quiet.html, /Подтверждённых проблем в обработанных данных нет/);
    process.env.TSF_MOCK_NOUL = "0.99";
    const rejected = await run(f);
    assert.equal(rejected.result.metrics.findings, 0);
    assert.equal(rejected.result.metrics.investigated, 1);
    const partial = await run(f, { budget: 0 });
    assert.ok(partial.r.steps.every(s => s.kind === "code"));
    assert.match(partial.html, /Частичный анализ/);
    assert.match(partial.html, /бюджет/);
  } finally { await f.close(); }
});

test("multiple chats, independent episodes, a side chat, malformed output, fabricated ids", async () => {
  reset();
  write("one", [...sample, msg(2, "Вторая проблема?"), msg(3, "Пропустим.")]);
  write("two", [msg(0, "Старый урок", "assistant")], {
    kind: "practice", sideChats: [{ id: "side", anchor: { messageId: "m0" }, messages: [
      { id: "u", at: new Date(t+2).toISOString(), role: "user", text: "Вопрос сбоку?" },
    ] }],
  });
  const f = await boot(undefined, { jobsDir });
  try {
    const { result, html } = await run(f);
    assert.equal(result.metrics.findings, 3, JSON.stringify(result.errors));
    assert.equal(result.metrics.chats, 2);
    assert.equal(result.metrics.recurring, 1);
    assert.equal(result.metrics.sides, 1);
    assert.match(html, /Вопрос сбоку/);
    replies = "bad-id";
    const bad = await run(f);
    assert.equal(bad.result.metrics.findings, 0);
    assert.match(bad.html, /ошибкой полей или доказательств/);
    replies = "broken";
    assert.match((await run(f)).html, /не удалось разобрать/);
  } finally { await f.close(); }
});

test("labelled synthetic set: unfiltered and threshold sweep, long cycle, reasoning despite right choice, no contamination", async () => {
  reset();
  rmSync(dir, { recursive: true }); // benchmark must never need the learner's directory
  const f = await boot(undefined, { jobsDir });
  try {
    process.env.TSF_MOCK_NOUL = "0.4";
    for (const input of [{ filter: false }, {}, { threshold: 0.1 }, { threshold: 0.7 }]) {
      const { result, html, r } = await run(f, { mode: "benchmark", ...input });
      const pass = input.threshold !== 0.7;
      assert.deepEqual(result.errors, []);
      assert.equal(result.benchmark.found, pass ? 4 : 0);
      assert.equal(result.benchmark.missed, pass ? 0 : 4);
      assert.equal(result.benchmark.extra, 0);
      assert.equal(result.benchmark.discarded, pass ? 0 : 4);
      assert.equal(result.metrics.chats, 6);
      assert.equal(result.metrics.correct, 1);
      assert.equal(r.steps.filter(s => s.kind === "subagent").length, pass ? 6 : 0);
      assert.equal(r.steps.filter(s => s.kind === "classify").length, input.filter === false ? 0 : result.metrics.sections);
      if (pass) {
        assert.match(html, /Ты понял, когда LearnHarness объяснил по-другому/);
        assert.match(html, /повторных объяснений 5/);
        assert.match(html, /Собственное рассуждение/);
        assert.match(html, /Любое произведение положительно/);
        assert.match(html, /Выбранный вариант/);
        assert.match(html, /Пример лифта/);
      }
    }
    assert.equal((await run(f, { mode: "history", days: 30 })).result.comparison.after.episodes, 0);
  } finally { await f.close(); }
});

test("reboot during triage reuses snapshot and completed classifications with their original costs", async () => {
  reset();
  write("one", sample);
  write("two", sample);
  const a = await boot(undefined, { jobsDir });
  const ask = a.factory.classifier.ask.bind(a.factory.classifier);
  let calls = 0;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  a.factory.classifier.ask = async (...args) => {
    if (++calls === 2) { entered(); return new Promise(() => {}); }
    return { ...await ask(...args), cost: 0.25 };
  };
  const started = a.factory.jobs.run(JOB, { trigger: "user", input: { threshold: 1, source: "local" } });
  await waiting;
  await a.close();
  rmSync(dir, { recursive: true });
  const b = await boot(a.data, { jobsDir });
  try {
    const done = await b.factory.jobs.wait(started.id, 5000);
    assert.equal(done?.status, "done", done?.error);
    assert.equal(done?.cost, 0.25);
    assert.equal(done?.steps.filter(s => s.kind === "classify" && s.status === "done").length, 2);
    assert.equal(b.factory.pages.pages().length, 2);
  } finally { await b.close(); }
});

test("cost returned by classifier exhausts budget, or one signal alone triggers an investigation", async () => {
  reset();
  write("one", sample);
  const f = await boot(undefined, { jobsDir });
  try {
    const ask = f.factory.classifier.ask.bind(f.factory.classifier);
    process.env.TSF_MOCK_NOUL = "0.01";
    f.factory.classifier.ask = async (...args) => {
      const result = await ask(...args);
      result.answers.unanswered = { type: "noul", noul: 0.95 };
      return { ...result, cost: 0.05 };
    };
    const limited = await run(f, { budget: 0.05 });
    assert.equal(limited.result.metrics.selected, 1);
    assert.equal(limited.result.metrics.investigated, 0);
    assert.equal(limited.result.costs.total, 0.05);
    assert.match(limited.html, /нет бюджета/);
    const ok = await run(f);
    assert.equal(ok.result.metrics.investigated, 1);
    assert.equal(ok.result.metrics.findings, 1);
  } finally { await f.close(); }
});

test("evidence belongs to this chat and window, never accepts model quotations, deduplicates overlaps and rejects invented group ids", () => {
  const lesson = project({ id: "one", messages: [
    { ...msg(0, "Предыстория"), timestamp: t - DAY }, msg(1, "Текущий ответ"),
  ] }, Date.now());
  const sections = split(lesson, defaults);
  const [g] = investigations(lesson, sections, new Map(sections.map(s => [s.id, { section: s.id, selected: true }])), defaults);
  const valid = finding(hash(lesson.id), g.context.map(e => e.ref));
  const read = (x: Row, group: Investigation = g) => inspect(group, JSON.stringify({ findings: [x] }), []);
  assert.equal(read({ ...valid, chat: "wrong" }).length, 0);
  assert.equal(read({ ...valid, evidence: [valid.start] }).length, 0);
  assert.equal(read({ ...valid, evidence: [{ ref: valid.start, text: "Не так" }] }).length, 0);
  assert.equal(read(valid, { ...g, context: g.context.map(e => ({ ...e, field: "another" })) }).length, 0);
  assert.equal(read(valid, { ...g, context: g.context.map(e => ({ ...e, text: "Пересказ" })) }).length, 0);
  assert.equal(read(valid, { ...g, context: g.context.map(e => ({ ...e, author: "choice" })) }).length, 0);
  const results = read(valid);
  assert.equal(results.length, 1);
  assert.equal(results[0].evidence[0].text, "Предыстория");
  assert.doesNotMatch(JSON.stringify(results), /ФАЛЬШИВАЯ/);
  assert.equal(deduplicate([...results, ...results]).length, 1);
  const errors: string[] = [];
  const fallback = summarize(results, '{"groups":[{"title":"fake","ids":["x"]}]}', errors);
  assert.equal(fallback.groups.length, 1);
  assert.equal(errors.length, 1);
  const daily = record(t + 100, [lesson], results, defaults, false);
  const comp = compare([daily, daily], t + 200, 30);
  assert.equal(comp.after.categories[0].episodes, 1);
  assert.equal(comp.after.categories[0].share, 1);
  assert.equal(comp.before.chats, 0);
});

test("only the user, a verified chat request or an enabled schedule can start analysis immediately", () => {
  assert.ok(allowRun({ trigger: "user", input: {} }));
  assert.ok(allowRun({ trigger: "cron", input: { cronApproved: true } }));
  assert.ok(!allowRun({ trigger: "cron", input: {} }));
  assert.ok(!allowRun({ trigger: "agent", input: { allowExternal: true, cronApproved: true, request: "learning:chat:5", userRequested: true } }));
  for (const prompt of ["Разбери мои уроки", "Сделай отчёт по урокам", "запусти анализ LearnHarness", "start job analyze-learning-friction"])
    assert.ok(requestedAnalysis(prompt, {}), prompt);
  for (const prompt of ["Не запускай анализ уроков", "Как запустить анализ уроков?", "Сделай кнопку для анализа уроков", "Покажи прошлый отчёт об обучении", "Объясни что такое отчёт по урокам", "Разбери ошибки в шаблоне отчёта LearnHarness", "Запустил job analyze-learning-friction", "Сделай новый урок", "Запусти тесты LearnHarness", "Отчёт по урокам готов?"])
    assert.ok(!requestedAnalysis(prompt, {}), prompt);
  assert.ok(!requestedAnalysis("Разбери уроки за неделю", { budget: 50 }));
  assert.ok(!requestedAnalysis("Разбери уроки за неделю", { period: "all" }));
  assert.ok(requestedAnalysis("Разбери все уроки за всё время до $50", { period: "all", budget: 50 }));
  assert.ok(requestedAnalysis("запусти еще раз за все время использвание.", { period: "all" }, "Разбери уроки LearnHarness"));
});

test("an agent proposal waits in one ticket across restart and approval continues only that run", async () => {
  reset();
  write("one", sample);
  let f = await boot(undefined, { jobsDir });
  try {
    const answer = await send(f.api, "Как устроен отчёт по урокам?");
    assert.match(answer.answer?.text ?? "", /Запрос к человеку/);
    const request = f.factory.jobs.runs(1, JOB)[0];
    const ticket = f.factory.tickets.list().find(t => t.learningRunId === request.id)!;
    assert.equal(ticket.status, "review");
    assert.equal(f.factory.tickets.actionable().length, 0);
    const info = f.factory.tickets.get(ticket.id)!;
    assert.match(info.description, /МСК, Этот компьютер.*внешние модели.*\$15/i);
    assert.ok(!info.gate && !info.branch);
    assert.equal(request.cost, 0);
    assert.ok(!request.steps.some(s => s.key === "collect"));
    assert.equal(modelRequests.length, 0);
    assert.throws(() => f.factory.tickets.answerGate(ticket.id, "approved"));
    assert.throws(() => f.factory.tickets.update(ticket.id, { status: "done" }));
    assert.throws(() => f.factory.tickets.delete(ticket.id));
    assert.throws(() => f.factory.tickets.askGate(ticket.id, { question: "OK?", commit: "abcdef123" }));
    const data = f.data;
    await f.close();
    f = await boot(data, { jobsDir });
    assert.deepEqual(f.factory.tickets.list().map(t => t.id), [ticket.id]);
    assert.ok(!f.factory.jobs.getRun(request.id)!.steps.some(s => s.key === "collect"));
    const decide = (runId: number) => f.api.call("learningDecision", { params: { id: ticket.id }, body: { runId, approved: true } });
    await assert.rejects(decide(request.id + 1));
    await decide(request.id);
    await assert.rejects(decide(request.id));
    const done = await f.factory.jobs.wait(request.id, 10000);
    assert.equal(done?.status, "done", done?.error);
    assert.equal(f.factory.jobs.runs(10, JOB).length, 1);
    assert.equal(f.factory.tickets.get(ticket.id)?.status, "done");
    assert.equal(f.factory.tickets.get(ticket.id)?.mergedCommit, undefined);
    assert.equal(f.factory.pages.pages().length, 2);
  } finally { await f.close(); }
});

test("declining or stopping a proposal closes its ticket without reading lessons or starting analysis", async () => {
  reset();
  write("one", sample);
  const f = await boot(undefined, { jobsDir });
  try {
    for (const stop of [false, true]) {
      const r = f.factory.jobs.run(JOB, { trigger: "agent", input: { source: "local", userRequested: true, cronApproved: true, allowExternal: true } });
      await f.factory.jobs.wait(r.id, 50);
      const ticket = f.factory.tickets.list().find(t => t.learningRunId === r.id)!;
      const decide = (approved: boolean) => f.api.call("learningDecision", { params: { id: ticket.id }, body: { runId: r.id, approved } });
      if (stop) await f.factory.jobs.stop(r.id);
      else await decide(false);
      const done = await f.factory.jobs.wait(r.id, 2000);
      assert.equal(done?.status, "stopped");
      assert.ok(!done.steps.some(s => s.key === "collect"));
      assert.equal(done.cost, 0);
      assert.equal(f.factory.tickets.get(ticket.id)?.status, "done");
      await assert.rejects(decide(true));
    }
    assert.equal(modelRequests.length, 0);
    assert.equal(f.factory.pages.pages().length, 0);
  } finally { await f.close(); }
});

test("an explicit chat request immediately runs one three-week report without a ticket", async () => {
  reset();
  write("old", sample.map(m => ({ ...m, timestamp: m.timestamp - 15 * DAY })));
  const f = await boot(undefined, { jobsDir });
  try {
    const answer = await send(f.api, "Разбери уроки за три недели");
    assert.match(answer.answer?.text ?? "", /Анализ запущен/);
    const request = f.factory.jobs.runs(1, JOB)[0];
    assert.equal(f.factory.tickets.list().length, 0);
    assert.ok(!request.steps.some(s => s.key === "consent"));
    const done = await f.factory.jobs.wait(request.id, 10000);
    assert.equal(done?.status, "done", done?.error);
    const result = done!.result as { pageId: string; link: string; window: { start: number; end: number } };
    assert.equal(result.window.end - result.window.start, 21 * DAY);
    assert.equal(result.link, "#" + result.pageId);
    const page = f.factory.pages.get(result.pageId)!;
    assert.equal(page.folder, LEARNING_FOLDER);
    assert.equal(page.tag, "Из чата");
    assert.match(page.html, /Удалось ли тебе разобраться/);
    assert.doesNotMatch(page.html, /за 24 часа/);
    const other = await run(f, { period: "3w" });
    assert.equal(page.title, rangeTitle(request.startedAt - 21 * DAY, request.startedAt));
    assert.equal(f.factory.pages.get(other.result.pageId!)!.title, rangeTitle(other.r.startedAt - 21 * DAY, other.r.startedAt));
    assert.notEqual(other.result.pageId, result.pageId);
    assert.equal(f.factory.pages.get(result.pageId)!.title, page.title);
    const overview = f.factory.pages.get(LEARNING_SUMMARY)!.html;
    assert.match(overview, /Уроков — 1. Эпизодов — 1/);
    const example = /data-learning="(learning-friction-\d+)-e-([a-f0-9]{20})"/.exec(overview);
    assert.ok(example && f.factory.learning.get(example[1])!.html.includes('id="e-' + example[2] + '"'));
  } finally { await f.close(); }
});

test("budget continuation reuses the saved lesson and paid decisions, rejects stale retries", async () => {
  reset();
  write("first", sample);
  write("second", sample);
  const f = await boot(undefined, { jobsDir });
  try {
    let calls = 0;
    const ask = f.factory.classifier.ask.bind(f.factory.classifier);
    f.factory.classifier.ask = async (...args) => { calls++; return { ...await ask(...args), cost: 0.1 }; };
    const part = await run(f, { period: "3w", budget: 0.1 });
    assert.equal(part.result.remaining, true);
    assert.match(part.html, /Продолжить в Jobs/);
    assert.equal(calls, 1);
    rmSync(dir, { recursive: true });
    const next = await run(f, { resumeRunId: part.r.id });
    assert.equal(calls, 2);
    assert.equal(next.result.costs.total, .1);
    assert.equal(next.result.pageId, part.result.pageId);
    assert.deepEqual(next.result.window, part.result.window);
    assert.equal(next.result.remaining, false);
    assert.equal(next.result.metrics.findings, 2);
    assert.equal(f.factory.pages.pages().length, 2);
    assert.equal(f.factory.learning.records(0).length, 1);
    await run(f, { resumeRunId: part.r.id }, "failed");
    assert.equal(calls, 2);
  } finally { await f.close(); }
});

test("disabled Moscow schedule, explicit activation, fixed end, idempotent tick and quiet days", async () => {
  reset();
  const f = await boot(undefined, { jobsDir });
  try {
    const answer = await send(f.api, "Проверь, как работает расписание");
    assert.match(answer.answer?.text ?? "", /Запрос к человеку/);
    const proposed = f.factory.jobs.runs(1, JOB)[0];
    assert.equal(proposed.trigger, "agent");
    assert.ok(!proposed.steps.some(s => s.key === "collect"));
    assert.ok(f.factory.tickets.list().some(t => t.learningRunId === proposed.id && t.status === "review"));
    await f.factory.jobs.stop(proposed.id);
    const cron = f.factory.cron;
    const job = cron.list().find(j => j.job === JOB)!;
    assert.equal(job.schedule, "0 8 * * *");
    assert.equal(job.enabled, false);
    assert.throws(() => cron.update(job.id, { enabled: true }), /подтверди/);
    await f.api.call("cronUpdate", { params: { id: job.id }, body: { enabled: true, allowExternal: true } });
    assert.ok(cron.learningAllowed(job));
    const at = Date.parse("2026-03-01T05:00Z");
    const tick = () => f.factory.jobs.run(JOB, {
      trigger: "cron", input: { source: "local", scheduledFor: at, cronApproved: true }, request: "cron:learning:" + at,
    });
    const run = tick();
    const done = await f.factory.jobs.wait(run.id, 3000);
    assert.equal(done?.status, "done", done?.error);
    assert.equal(tick().id, run.id);
    assert.equal(done?.cost, 0);
    assert.equal(f.factory.pages.pages().length, 1);
    const summary = f.factory.pages.get(LEARNING_SUMMARY)!.html;
    assert.match(summary, /28.02.2026 08:00 — 01.03.2026 08:00/);
    assert.match(summary, /Уроков не было/);
    cron.update(job.id, { enabled: false });
    assert.equal(cron.learningAllowed(job), false);
  } finally { await f.close(); }
});

test("archive keeps earlier reports accessible locally, preserving unrelated pages and pagination", async () => {
  reset();
  const f = await boot(undefined, { jobsDir });
  try {
    const other = f.factory.pages.create({ title: "Other", html: "not a report" }, "user");
    const first = await run(f);
    for (let i = 0; i < 30; i++) await run(f);
    const pages = f.factory.pages;
    assert.equal(pages.pages().filter(p => p.folder === LEARNING_FOLDER).length, 31);
    assert.equal(pages.get(other.id)?.html, other.html);
    assert.ok(!pages.get(first.result.pageId!));
    const archive = await f.api.call<{html:string}>("learningReport", { params: { id: "learning-friction-archive-30" } });
    assert.ok(archive.html.includes(first.result.pageId!));
    const restored = await f.api.call<{html:string}>("learningReport", { params: { id: first.result.pageId! } });
    assert.equal(restored.html, first.html);
    assert.equal(modelRequests.length, 0);
  } finally { await f.close(); }
});

test("isolated investigation JSON beyond the old preview limit reaches validation intact", async () => {
  reset();
  write("long", [msg(0, "Длинный ответ?")]);
  const f = await boot(undefined, { jobsDir });
  try {
    const result = await run(f);
    assert.deepEqual(result.result.errors, []);
    assert.equal(result.result.metrics.investigated, 1);
  } finally { await f.close(); }
});

test("MacBook offline never falls back to local history, survives a restart and can be stopped", async () => {
  reset();
  write("one", sample);
  const oldPath = process.env.PATH;
  const bin = tempDir("learning-ssh-");
  const ssh = join(bin, "ssh");
  writeFileSync(ssh, "#!/bin/sh\nexit 255\n", { mode: 0o755 });
  const a = await boot(undefined, { jobsDir });
  let active = a;
  try {
    process.env.PATH = bin + ":" + oldPath;
    async function queued() {
      const job = a.factory.jobs.run(JOB, { trigger: "user", input: { period: "3w" } });
      for (let i = 0; i < 80 && !a.factory.jobs.getRun(job.id)?.summary?.includes("Жду"); i++)
        await new Promise(r => setTimeout(r, 15));
      assert.match(a.factory.jobs.getRun(job.id)!.summary!, /Жду подключения/);
      assert.equal(modelRequests.length, 0);
      assert.equal(a.factory.pages.pages().length, 0);
      return job;
    }
    const stop = await queued();
    assert.equal((await a.factory.jobs.stop(stop.id)).status, "stopped");
    const resume = await queued();
    await a.close();
    writeFileSync(ssh, "#!/bin/sh\nexec python3 -\n");
    active = await boot(a.data, { jobsDir });
    const result = await active.factory.jobs.wait(resume.id, 6000);
    assert.equal(result?.status, "done", result?.error);
    const record = result!.result as { window: { source: string; end: number }; metrics: { chats: number } };
    assert.equal(record.window.source, "macbook");
    assert.equal(record.window.end, resume.startedAt);
    assert.equal(record.metrics.chats, 1);
  } finally { process.env.PATH = oldPath; await active.close(); }
});
