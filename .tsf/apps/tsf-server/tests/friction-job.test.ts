import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, after, before } from "node:test";
import type { JobRunInfo } from "@tsf/shared";
import { say, type FauxRule } from "#durable";
import { FAUX_RULES } from "../harness_engineering/index.ts";
import { boot, tempDir } from "./boot.ts";
import { DAY, JOB, defaults } from "../src/learning-friction/config.ts";
import { hash, project, type Row } from "../src/learning-friction/history.ts";
import { inspect, deduplicate, summarize } from "../src/learning-friction/analysis.ts";
import { split, investigations, type Investigation } from "../src/learning-friction/sections.ts";
import { compare, record } from "../src/learning-friction/periods.ts";
import { allowRun } from "../src/learning-friction/run.ts";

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
  if (!/^[\[{]/.test(turn.lastUser)) return;
  modelRequests.push(JSON.stringify(turn.messages));
  const data = JSON.parse(turn.lastUser);
  if (Array.isArray(data)) {
    const ids = data.map(f => f.id);
    return say(JSON.stringify({ insight: "Сначала стоит ответить на вопрос.", groups: [{ title: "Смена темы", ids }] }));
  }
  if (!data.events) return;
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
  const r = await f.api.call<JobRunInfo>("jobRun", { params: { id: JOB }, body: { input, waitMs: 30_000 } });
  assert.equal(r.status, expected, JSON.stringify({ status: r.status, error: r.error, steps: r.steps.map(s => s.note) }));
  const result = r.result as { metrics: Record<string,number>; pageId?: string; errors: string[]; costs: { total: number };
    benchmark: { found: number; missed: number; extra: number; discarded: number };
    comparison: ReturnType<typeof compare>; record: ReturnType<typeof record> };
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
    assert.equal(f.factory.pages.pages().length, 1);
    assert.equal(f.factory.pages.pages()[0].made?.jobRunId, r.id);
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
    assert.equal(f.factory.pages.pages().length, 2);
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
    assert.equal(empty.html, "");
    write("old", oldWarnings);
    const inactive = await run(f);
    assert.equal(inactive.html, "");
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
  const started = a.factory.jobs.run(JOB, { trigger: "user", input: { threshold: 1 } });
  await waiting;
  await a.close();
  rmSync(dir, { recursive: true });
  const b = await boot(a.data, { jobsDir });
  try {
    const done = await b.factory.jobs.wait(started.id, 5000);
    assert.equal(done?.status, "done", done?.error);
    assert.equal(done?.cost, 0.25);
    assert.equal(done?.steps.filter(s => s.kind === "classify" && s.status === "done").length, 2);
    assert.equal(b.factory.pages.pages().length, 1);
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

test("external access is opt-in and cannot be granted by an agent job", () => {
  const make = (trigger: "user" | "agent", allowExternal?: boolean) => allowRun({
    factory: { config: { provider: "openrouter" } }, trigger, input: { allowExternal },
  });
  assert.equal(make("user"), false);
  assert.equal(make("agent", true), false);
  assert.equal(make("user", true), true);
});
