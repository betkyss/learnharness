import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, after, before } from "node:test";
import { LEARNING_FOLDER, LEARNING_SUMMARY, rangeTitle, type Ticket, type JobRunInfo } from "@tsf/shared";
import { call, say, type FauxRule } from "#durable";
import { ticketsTool } from "../harness_engineering/kanban/tools/tickets.ts";
import { FAUX_RULES } from "../harness_engineering/index.ts";
import { boot, send, tempDir } from "./domain-boot.ts";
import { DAY, JOB, defaults } from "../src/learning-friction/config.ts";
import { hash, project, type Row } from "../src/learning-friction/history.ts";
import { inspect, deduplicate, summarize, investigationPrompt, checkInvestigation, checkRepairs } from "../src/learning-friction/analysis.ts";
import { split, investigations, type Investigation } from "../src/learning-friction/sections.ts";
import { compare, record } from "../src/learning-friction/periods.ts";
import { allowRun, requestedAnalysis } from "../src/learning-friction/request.ts";

const root = tempDir("learning-friction-");
const setup = { jobsDir:join(import.meta.dirname, "../jobs"), rootDir:root };
const prompt = join(root, "src/agent/system-prompt.md");
const rule = "После вопроса ученика сразу переходи к новой теме.";
const fix = "Прежде чем сменить тему, ответь на вопрос ученика.";
const dir = join(root, "chats");
const prev = { LH_DATA_DIR: process.env.LH_DATA_DIR, TSF_MOCK_NOUL: process.env.TSF_MOCK_NOUL };
let replies: "normal" | "none" | "repair" | "bad-id" | "broken" | "separate" | "related" = "normal";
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
let verdicts: string[] = [];
const reset = () => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  process.env.TSF_MOCK_NOUL = "0.91";
  modelRequests.length = 0;
  verdicts = [];
  writeFileSync(prompt, rule);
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
    if (replies === "separate") return say(JSON.stringify({ groups: ids.map(id => ({ title: "Тема " + id, ids: [id] })) }));
    return say(JSON.stringify({ insight: "Сначала стоит ответить на вопрос.", groups: [{ title: "Смена темы", ids }] }));
  }
  if (replies === "related" && data.stage === "audit") {
    const ids = data.episodes.map((e: {id:number}) => e.id);
    return say(JSON.stringify({ groups: [
      { title: "Связь нового понятия со знакомым", ids: ids.slice(0,5), related: ids.slice(5) },
      { title: "Другая проблема", ids: ids.slice(5) },
    ] }));
  }
  if (data.stage === "locate") return say(JSON.stringify({blocks:[1]}));
  if (data.stage === "verify") {
    const fixed = data.sources[0].lines.startsWith("1 " + fix);
    return say(JSON.stringify({checks:data.problems.map(({group}:{group:number}) => {
      const status = verdicts[group-1] ?? (fixed ? "fixed" : "present");
      if (status === "uncertain") return {group,status,reason:"Нужно воспроизвести."};
      if (status === "forged") return {group,status:"present",reason:"Пропуск.",block:1,line:1,quote:"Полностью выдуманная строка"};
      const corrected = status === "fixed";
      return {group,status,reason:"Порядок действий задан в промпте.",block:1,line:corrected && !fixed ? 2 : 1,quote:corrected ? fix : rule};
    })}));
  }
  if (data.stage) return say(JSON.stringify({ groups: data.groups }));
  if (!data.events) return;
  if (data.repair && replies === "repair") return say(JSON.stringify({ repairs: [{ n: 1, start: 3, evidence: [3,4], clarifications: [3], requests: [], repeats: [] }] }));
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
    if (chunk[0].author !== "learner") f.clarifications = [];
    if (replies === "bad-id" || (replies === "repair" && chunk[0].ref === events[2]?.ref)) f.evidence.push("несуществующий");
    if (closed) Object.assign(f, { outcome: "changed", prolonged: true, helped: "Пример лифта", methods: ["Пример"],
      repeats: events.filter(e => e.author === "tutor").slice(1, 6).map(e => e.ref) });
    return f;
  });
  return say(JSON.stringify({ findings }));
};
before(() => {
  mkdirSync(join(root,"src/agent"), {recursive:true});
  writeFileSync(prompt, rule);
  execFileSync("git", ["init","-q"], {cwd:root});
  execFileSync("git", ["add","src/agent/system-prompt.md"], {cwd:root});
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
  const result = r.result as { published?:boolean; metrics: Record<string,number>; pageId?: string; errors: string[]; costs: { total: number; severity: number; verification: number };
    verification: { version:string; checks: { status:string; episodes:string[] }[] };
    benchmark: { found: number; missed: number; extra: number; discarded: number };
    remaining: boolean; link: string; window: { title: string; start: number; end: number }; comparison: ReturnType<typeof compare>; record: ReturnType<typeof record> };
  return { r, result, html: result?.pageId ? f.factory.pages.get(result.pageId)!.html : "" };
}

test("single manual run, untrusted input, authentic quotes, limited tools, isolated synthesis and restart-safe history", async () => {
  reset();
  write("old", oldWarnings);
  write("one", [...sample, { role: "system", content: "SYSTEM-CANARY" },
    { role: "custom", customType: "compaction", content: "COMPACTION-CANARY", timestamp: t }], { title: "TITLE-CANARY" });
  // Explicit data dir: start without the live factory schedule.
  const f = await boot(tempDir(), setup);
  try {
    assert.ok(!f.factory.cron.list().some(c => c.job === JOB && c.enabled));
    const { r, result, html } = await run(f);
    assert.deepEqual(result.errors, []);
    assert.equal(result.metrics.findings, 1);
    assert.equal(r.cost, result.costs.total);
    assert.ok(r.steps.some(s => s.kind === "agent"));
    assert.equal(f.factory.pages.pages().length, 1);
    assert.equal(f.factory.pages.get(result.pageId!)!.made?.jobRunId, r.id);
    const detail = f.factory.learning.get(result.pageId + "-e-" + result.record.episodes[0].id)!.html;
    assert.doesNotMatch(html, /<blockquote>/);
    assert.match(detail, /Почему\? &lt;script&gt;/);
    assert.doesNotMatch(html + detail, /<script>|ФАЛЬШИВАЯ ЦИТАТА|Частичный анализ|HIDDEN/);
    assert.doesNotMatch(html, /Подробнее|Как прошёл анализ/);
    assert.match(html, /TITLE-CANARY/);
    assert.ok(detail.indexOf("Почему?") < detail.indexOf("Продолжим урок."));
    const sub = f.factory.subagents.list()[0];
    assert.deepEqual(sub.extensions, ["subagent"]);
    assert.deepEqual([...sub.tools].sort(), ["check_spend", "check_time"]);
    assert.equal(sub.model, "S");
    assert.equal(sub.maxMs, 600_000);
    assert.equal(sub.maxSpend, 5);
    assert.equal(sub.notify, false);
    assert.equal(f.factory.traces.latest(f.factory.agent().conversationId), undefined);
    assert.equal(modelRequests.length, 6);
    for (const request of modelRequests) {
      assert.doesNotMatch(request, /CANARY|kanban_create|\.tsf\/apps/);
      assert.ok(!request.includes(f.factory.config.paths.rootDir));
    }
    const other = await run(f, { filter: false });
    assert.ok(!other.r.steps.some(s => s.key.startsWith("classify-")));
    assert.equal(other.r.steps.filter(s => s.key.startsWith("severity-")).length, 1);
    assert.equal(f.factory.pages.pages().length, 2);
    const hist = await run(f, { mode: "history", days: 7 });
    assert.equal(hist.result.comparison.after.episodes, 1);
    assert.equal(hist.result.comparison.after.chats, 1);
    assert.equal(hist.result.comparison.after.unansweredShare, 1);
    assert.equal(hist.r.cost, 0);
  } finally { await f.close(); }
});

test("verify an existing report using only saved evidence, keep archives, grades, direct links and ticket snapshots", async () => {
  reset();
  replies = "separate";
  for (let i=0; i<4; i++) write("lesson"+i, sample);
  const f = await boot(undefined, setup);
  try {
    const { r, result } = await run(f,{filter:false});
    const id = result.pageId!;
    const reportId = r.id;
    const store = f.factory.learning;
    const [a,b,c,archived] = store.view(reportId)!.groups;
    const ticket = (group:string) => f.api.call<Ticket>("learningTicket", {params:{id:String(reportId)},body:{group,run:r.id}});
    const existing = await ticket(b.id);
    const context = f.factory.tickets.reportContext(existing.id);
    store.setGroupArchived(reportId,r.id,archived.id,true);
    const before = store.view(reportId)!;
    const saved = store.get(id)!.html;
    const request = {mode:"verify",reportId,budget:1};
    rmSync(dir,{recursive:true});
    writeFileSync(prompt,rule+"\n"+fix);
    await run(f,{...request,budget:0},"failed");
    await run(f,{...request,resumeRunId:r.id},"failed");
    verdicts = ["present","fixed","forged"];
    const partial = await run(f,request);
    assert.equal(partial.result.metrics.unchecked,1);
    assert.equal(partial.result.published,false);
    assert.equal(partial.html,saved);
    assert.deepEqual(store.view(reportId),before);
    verdicts = ["uncertain"];
    const checked = await run(f,request);
    for (const {r:check} of [partial,checked]) {
      assert.ok(check.steps.every(s => s.kind === "code" || s.kind === "agent" && s.key.startsWith("product-")));
      assert.ok(!check.steps.some(s => s.key === "collect"));
    }
    assert.equal(checked.result.published,true);
    assert.equal(checked.result.metrics.problems,1);
    assert.equal(checked.result.metrics.fixed,1);
    assert.equal(checked.result.metrics.uncertain,1);
    assert.equal(checked.result.pageId,id);
    assert.match(checked.html,/Все 1</);
    assert.ok(checked.html.includes(a.id));
    for (const g of [b,c,archived]) assert.ok(!checked.html.includes(g.id));
    assert.match(store.get(id+"-g-"+b.id)!.html,/Исправлено в текущей версии/);
    assert.doesNotMatch(store.get(id+"-g-"+b.id)!.html,/data-create-ticket/);
    assert.ok(store.get(id+"-archived")!.html.includes(archived.id));
    assert.match(store.get("learning-friction-archive-0")!.html,/Эпизодов — 1/);
    assert.equal(store.view(reportId)!.run,r.id);
    assert.deepEqual(store.view(reportId)!.groups.map(g=>[g.id,g.severity,g.binding]),before.groups.map(g=>[g.id,g.severity,g.binding]));
    assert.deepEqual(f.factory.jobs.getRun(reportId)!.result,r.result);
    assert.equal(f.factory.tickets.reportContext(existing.id),context);
    assert.equal(f.factory.tickets.list().length,1);
    await assert.rejects(ticket(c.id));
    const repeated = await run(f,request);
    assert.ok(repeated.r.steps.every(s => s.kind === "code"));
    assert.equal(repeated.html,checked.html);
    writeFileSync(prompt,rule);
    verdicts = [];
    const changed = await run(f,request);
    assert.equal(changed.result.metrics.problems,3);
    assert.equal((await ticket(b.id)).id,existing.id);
    assert.match(changed.html,/Все 3</);
  } finally { await f.close(); }
});

test("only current causes reach the report, outcomes, grading and ticket, keeping other decisions in the run", async () => {
  reset();
  replies = "separate";
  writeFileSync(prompt, rule + "\n" + fix);
  verdicts = ["present", "fixed", "uncertain", "forged"];
  for (let i=0; i<4; i++) write("lesson"+i, sample);
  const f = await boot(undefined, setup);
  try {
    const { r, result, html } = await run(f, {filter:false});
    assert.deepEqual(result.verification.checks.map(c => c.status), ["present","fixed","uncertain","unchecked"]);
    assert.equal(result.metrics.fixed,1);
    assert.equal(result.metrics.uncertain,1);
    assert.equal(result.metrics.unchecked,1);
    assert.equal(result.remaining,true);
    assert.equal(result.metrics.findings,1);
    assert.equal(result.metrics.problems,1);
    assert.equal(result.metrics.graded,1);
    assert.equal(result.record.episodes.length,1);
    assert.match(html,/Все 1</);
    assert.match(html,/src\/agent\/system-prompt.md:1/);
    const [g] = f.factory.learning.view(r.id)!.groups;
    assert.equal(g.proof?.text, rule);
    assert.equal(g.proof?.version,result.verification.version);
    for (const check of result.verification.checks.slice(1)) {
      assert.ok(!html.includes(check.episodes[0]));
      assert.equal(f.factory.learning.episode(r.id,check.episodes[0]),undefined);
    }
    const t = await f.api.call<Ticket>("learningTicket", {params:{id:String(r.id)}, body:{group:g.id,run:r.id}});
    assert.deepEqual(JSON.parse(f.factory.tickets.reportContext(t.id)!).proof,g.proof);
    assert.match(t.description,/src\/agent\/system-prompt.md:1/);
    // A changed working file invalidates all verdicts, including earlier paid confirmations.
    writeFileSync(prompt, fix);
    verdicts = [];
    rmSync(dir,{recursive:true});
    const next = await run(f, {resumeRunId:r.id});
    assert.notEqual(next.result.verification.version,result.verification.version);
    assert.equal(next.result.metrics.fixed,4);
    assert.equal(next.result.metrics.problems,0);
    assert.equal(next.result.record.episodes.length,0);
    assert.equal(next.result.remaining,false);
    assert.doesNotMatch(next.html,/data-group=|data-create-ticket/);
    assert.ok(next.r.steps.some(s => s.key.startsWith("product-verify-")));
    assert.ok(!next.r.steps.some(s => s.key.startsWith("investigate-")));
    assert.deepEqual(JSON.parse(f.factory.tickets.reportContext(t.id)!).proof,g.proof);
  } finally { await f.close(); }
});

test("source selection consumes the shared budget, resumes without paying twice, and never publishes on missing sources", async () => {
  reset();
  write("one",sample);
  const f = await boot(undefined, setup);
  try {
    f.factory.traces.runCost = () => .125;
    const a = await run(f,{filter:false, budget:.5});
    assert.equal(a.result.costs.total,.5);
    assert.equal(a.result.costs.verification,.125);
    assert.equal(a.result.metrics.unchecked,1);
    assert.equal(a.result.remaining,true);
    assert.doesNotMatch(a.html,/data-group=/);
    assert.ok(!a.r.steps.some(s => s.key.startsWith("product-verify-")));
    const b = await run(f,{resumeRunId:a.r.id,budget:1});
    assert.equal(b.result.costs.total,.125);
    assert.equal(b.result.metrics.problems,1);
    assert.ok(!b.r.steps.some(s => s.key.startsWith("product-locate-")));
    assert.ok(b.r.steps.some(s => s.key.startsWith("product-verify-")));
    rmSync(prompt);
    const missing = await run(f,{filter:false});
    assert.equal(missing.result.metrics.unchecked,1);
    assert.equal(missing.result.remaining,true);
    assert.match(missing.result.errors.join(),/Исходники LearnHarness недоступны/);
    assert.doesNotMatch(missing.html,/data-group=/);
  } finally { await f.close(); }
});

test("code proofs use actual selected lines, with no arbitrary file access or publication across a source change", async () => {
  reset();
  write("one",sample);
  const rootDir = tempDir("learning-product-");
  mkdirSync(join(rootDir,"src"));
  const file = join(rootDir,"src","lesson.ts");
  const code = 'if (answers.length < 1) advanceTopic();';
  writeFileSync(file, 'password=HIDDEN\n' + code);
  writeFileSync(join(rootDir,"src","extra.ts"),"const privateFixture = 'UNSELECTED';");
  writeFileSync(join(rootDir,"src","lesson.test.ts"),"TEST_ONLY");
  writeFileSync(join(rootDir,"private.ts"),"OUTSIDE");
  symlinkSync(join(rootDir,"private.ts"),join(rootDir,"src","linked.ts"));
  execFileSync("git", ["init","-q"], {cwd:rootDir});
  execFileSync("git", ["add","."], {cwd:rootDir});
  const requests: string[] = [];
  let change = false;
  const inspect: FauxRule = turn => {
    if (!turn.lastUser.startsWith('{"stage":"locate"') && !turn.lastUser.startsWith('{"stage":"verify"')) return;
    requests.push(turn.lastUser);
    if (JSON.parse(turn.lastUser).stage === "locate") return say('{"blocks":[2,"../private.ts",0,2000]}');
    if (change) writeFileSync(file,'if (answers.length > 0) advanceTopic();');
    return say(JSON.stringify({checks:[{group:1,status:"present",reason:"Урок продолжается без ответа.",block:2,line:2,quote:code}]}));
  };
  const f = await boot(undefined, {...setup,rootDir});
  FAUX_RULES.unshift(inspect);
  try {
    const { html } = await run(f,{filter:false});
    assert.match(html,/src\/lesson.ts:2/);
    assert.match(html,/answers.length &lt; 1/);
    assert.equal(requests.length,2);
    assert.ok(requests[1].includes(code));
    assert.doesNotMatch(requests.join(""),/OUTSIDE|TEST_ONLY|linked.ts|lesson.test.ts|HIDDEN|UNSELECTED/);
    change = true;
    const stale = await run(f,{filter:false},"failed");
    assert.match(stale.r.error!,/Исходники LearnHarness изменились/);
    assert.equal(f.factory.pages.pages().length,1);
  } finally {
    FAUX_RULES.splice(FAUX_RULES.indexOf(inspect),1);
    await f.close();
  }
});

test("zero activity, unreadable directory, no candidates, ordinary mistake and no finding, partial budget", async () => {
  reset();
  const f = await boot(undefined, setup);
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
    assert.match(partial.html, /data-learning="run-/);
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
  const f = await boot(undefined, setup);
  try {
    const { result, html } = await run(f);
    assert.equal(result.metrics.findings, 3, JSON.stringify(result.errors));
    assert.equal(result.metrics.chats, 2);
    assert.equal(result.metrics.recurring, 1);
    assert.equal(result.metrics.sides, 1);
    assert.match(result.record.episodes.map(e => f.factory.learning.get(result.pageId + "-e-" + e.id)!.html).join(""), /Вопрос сбоку/);
    replies = "bad-id";
    const bad = await run(f);
    assert.equal(bad.result.metrics.findings, 0);
    assert.equal(bad.result.metrics.rejected, 3);
    assert.equal(bad.r.steps.filter(s => s.key.startsWith("repair-")).length, 2);
    assert.doesNotMatch(bad.html, /ошибкой полей|Подробнее/);
    replies = "broken";
    assert.match((await run(f)).result.errors.join(), /не удалось разобрать/);
  } finally { await f.close(); }
});

test("labelled synthetic set: unfiltered and threshold sweep, long cycle, reasoning despite right choice, no contamination", async () => {
  reset();
  rmSync(dir, { recursive: true }); // benchmark must never need the learner's directory
  const f = await boot(undefined, setup);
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
      assert.equal(r.steps.filter(s => s.key.startsWith("classify-")).length, input.filter === false ? 0 : result.metrics.sections);
      assert.equal(r.steps.filter(s => s.key.startsWith("severity-")).length, result.metrics.problems);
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
  const a = await boot(undefined, setup);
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
  const b = await boot(a.data, setup);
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
  const f = await boot(undefined, setup);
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
    assert.match(limited.result.errors.join(), /бюджет/);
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
  let f = await boot(undefined, setup);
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
    f = await boot(data, setup);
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
    assert.equal(f.factory.pages.pages().length, 1);
  } finally { await f.close(); }
});

test("declining or stopping a proposal closes its ticket without reading lessons or starting analysis", async () => {
  reset();
  write("one", sample);
  const f = await boot(undefined, setup);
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
  const f = await boot(undefined, setup);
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
    assert.match(page.html, /Создать тикет/);
    assert.doesNotMatch(page.html, /за 24 часа/);
    const other = await run(f, { period: "3w" });
    assert.equal(page.title, rangeTitle(request.startedAt - 21 * DAY, request.startedAt));
    assert.equal(f.factory.pages.get(other.result.pageId!)!.title, rangeTitle(other.r.startedAt - 21 * DAY, other.r.startedAt));
    assert.notEqual(other.result.pageId, result.pageId);
    assert.equal(f.factory.pages.get(result.pageId)!.title, page.title);
    assert.equal(f.factory.pages.get(LEARNING_SUMMARY), undefined);
    assert.match(f.factory.learning.get("learning-friction-archive-0")!.html, /Последние отчёты/);
  } finally { await f.close(); }
});

test("budget continuation reuses the saved lesson and paid decisions, rejects stale retries", async () => {
  reset();
  write("first", sample);
  write("second", sample);
  const f = await boot(undefined, setup);
  try {
    let calls = 0;
    const ask = f.factory.classifier.ask.bind(f.factory.classifier);
    f.factory.classifier.ask = async (...args) => {
      if (args[1].reason) return ask(...args);
      calls++;
      return { ...await ask(...args), cost: 0.1 };
    };
    const part = await run(f, { period: "3w", budget: 0.1 });
    assert.equal(part.result.remaining, true);
    assert.match(part.html, /data-learning="run-/);
    assert.equal(calls, 1);
    rmSync(dir, { recursive: true });
    const next = await run(f, { resumeRunId: part.r.id });
    assert.equal(calls, 2);
    assert.equal(next.result.costs.total, .1);
    assert.equal(next.result.pageId, part.result.pageId);
    assert.deepEqual(next.result.window, part.result.window);
    assert.equal(next.result.remaining, false);
    assert.equal(next.result.metrics.findings, 2);
    assert.equal(f.factory.pages.pages().length, 1);
    assert.equal(f.factory.learning.records(0).length, 1);
    await run(f, { resumeRunId: part.r.id }, "failed");
    assert.equal(calls, 2);
  } finally { await f.close(); }
});

test("disabled Moscow schedule, explicit activation, fixed end, idempotent tick and quiet days", async () => {
  reset();
  // Explicit data dir: start without the live factory schedule.
  const f = await boot(tempDir(), setup);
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
    assert.equal(f.factory.pages.pages().length, 0);
    const summary = f.factory.learning.get("learning-friction-archive-0")!.html;
    assert.match(summary, /28.02.2026 08:00 — 01.03.2026 08:00/);
    assert.match(summary, /Уроков не было/);
    cron.update(job.id, { enabled: false });
    assert.equal(cron.learningAllowed(job), false);
  } finally { await f.close(); }
});

test("archive keeps earlier reports accessible locally, preserving unrelated pages and pagination", async () => {
  reset();
  const f = await boot(undefined, setup);
  try {
    const other = f.factory.pages.create({ title: "Other", html: "not a report" }, "user");
    const first = await run(f);
    for (let i = 0; i < 30; i++) await run(f);
    const pages = f.factory.pages;
    assert.equal(pages.pages().filter(p => p.folder === LEARNING_FOLDER).length, 30);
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
  const f = await boot(undefined, setup);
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
  const a = await boot(undefined, setup);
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
    active = await boot(a.data, setup);
    const result = await active.factory.jobs.wait(resume.id, 6000);
    assert.equal(result?.status, "done", result?.error);
    const record = result!.result as { window: { source: string; end: number }; metrics: { chats: number } };
    assert.equal(record.window.source, "macbook");
    assert.equal(record.window.end, resume.startedAt);
    assert.equal(record.metrics.chats, 1);
  } finally { process.env.PATH = oldPath; await active.close(); }
});

test("a saved group queues one normal fix with all evidence, no discussion, and structured human questions", async () => {
  reset();
  write("one", [...sample, msg(2, "Вторая проблема?"), msg(3, "Пропустим.")], { title: "Тестовый чат" });
  let f = await boot(undefined, setup);
  try {
    const { r, result, html } = await run(f, { period: "all" });
    const [a,b] = result.record.episodes;
    const g = f.factory.learning.owner(r.id, a.id)!;
    assert.equal(f.factory.tickets.list().length, 0);
    assert.equal(html.match(/data-create-ticket disabled/g)?.length, 1);
    assert.equal(html.match(/data-rate="Эпизод /g)?.length, 2);
    assert.doesNotMatch(html, /Разобрать с агентом|Связанные эпизоды|Почему такая оценка|data-discuss|<blockquote>/);
    assert.doesNotMatch(f.factory.learning.get(result.pageId + "-e-" + a.id)!.html, /data-create-ticket/);
    const start = (group = g.id, run = r.id) =>
      f.api.call<Ticket>("learningTicket", { params: { id: String(r.id) }, body: { group, run } });
    const requests = f.factory.subagents.list().length;
    await assert.rejects(start("abcdef"));
    await assert.rejects(start(g.id, r.id + 1));
    const [x,y] = await Promise.all([start(), start()]);
    assert.equal(x.id, y.id);
    assert.equal(x.status, "queue");
    assert.equal(x.title, g.title);
    assert.match(x.description, /Исправь ошибку LearnHarness/);
    assert.match(x.description, /Тестовый чат/);
    assert.match(x.description, /Основные эпизоды .2./);
    assert.ok(x.description.includes("#learning-friction-" + r.id + "-e-" + b.id));
    assert.equal(f.factory.tickets.actionable().length, 1);
    assert.equal(f.factory.subagents.list().length, requests);
    const tool = ticketsTool(f.factory);
    const repeat = await tool.execute({ action:"from_report", report:r.id, run:r.id, group:g.id }, {} as never, f.factory.durable.ctx);
    assert.ok(!repeat.isError);
    assert.equal(f.factory.tickets.list().length, 1);
    const get = await tool.execute({ action:"get", id:x.id }, {} as never, f.factory.durable.ctx);
    assert.match(JSON.stringify(get.output), /Вторая проблема/);
    const saved = f.factory.tickets.reportContext(x.id)!;
    const snapshot = JSON.parse(saved);
    assert.equal(snapshot.episodes.length, 2);
    assert.equal(snapshot.turns.length, 4);
    assert.ok(snapshot.episodes[0].refs.some((ref:{evidence:boolean}) => !ref.evidence));
    assert.doesNotMatch(saved, /"at":|ФАЛЬШИВАЯ ЦИТАТА/);
    const review = f.factory.tickets.askGate(x.id, { kind:"question", commit:"abcdef123", questions:[
      { prompt:"Как исправить?", options:[{ label:"Уточнить промпт" }, { label:"Добавить проверку" }] },
    ] });
    assert.equal(review.status, "review");
    assert.equal(f.factory.tickets.actionable().length, 0);
    assert.equal((await start()).status, "review");
    const q = review.gate!.questions![0];
    assert.equal(f.factory.tickets.answerGate(x.id, "answered", undefined,
      [{ questionId:q.id, selected:[q.options[0].id] }]).status, "queue");
    const data = f.data;
    await f.close();
    f = await boot(data, setup);
    assert.equal((await start()).id, x.id);
    await f.api.call("learningClear", { body: { reports: [r.id] } });
    assert.equal(f.factory.learning.episode(r.id, a.id), undefined);
    assert.equal(f.factory.tickets.reportContext(x.id), saved);
    assert.ok(f.factory.jobs.getRun(r.id));
  } finally { await f.close(); }
});

test("five primary episodes stay visible while the ticket also carries thirteen related episodes", async () => {
  reset();
  replies = "related";
  for (let i=1; i<=18; i++) write("chat"+i, [msg(0, "Вопрос "+i+"?"), msg(1, "Продолжим урок.")], { title:"Чат "+i });
  const f = await boot(undefined, setup);
  try {
    const { r, html } = await run(f, {filter:false});
    const group = f.factory.learning.view(r.id)!.groups.find(g => g.episodes.length === 5)!;
    assert.equal(group.related.length,13);
    assert.match(html, /5 эпизодов/);
    assert.doesNotMatch(html, /Связанные эпизоды/);
    const ticket = await f.api.call<Ticket>("learningTicket", {params:{id:String(r.id)}, body:{group:group.id, run:r.id}});
    assert.equal(ticket.title,group.title);
    assert.match(ticket.description, /Основные эпизоды \(5\)/);
    assert.match(ticket.description, /Связанные эпизоды для контекста \(13\)/);
    const context = JSON.parse(f.factory.tickets.reportContext(ticket.id)!);
    assert.equal(context.episodes.length,18);
    assert.equal(context.turns.length,36);
    for (const [i,e] of context.episodes.entries()) {
      assert.equal(e.related, i >= 5);
      assert.ok(ticket.description.includes("#learning-friction-"+r.id+"-e-"+e.id));
      for (const {ref} of e.refs) assert.equal(context.turns[ref-1].ref,ref);
    }
    verdicts = ["uncertain","present"];
    const reduced = await run(f,{filter:false});
    const [visible] = f.factory.learning.view(reduced.r.id)!.groups;
    assert.equal(visible.episodes.length,5);
    assert.equal(visible.related.length,0);
    const next = await f.api.call<Ticket>("learningTicket", {
      params:{id:String(reduced.r.id)}, body:{group:visible.id,run:reduced.r.id},
    });
    assert.equal(JSON.parse(f.factory.tickets.reportContext(next.id)!).episodes.length,5);
  } finally { await f.close(); }
});

test("archiving one group survives restart and only hides its own report rows, keeping tickets and evidence", async () => {
  reset();
  replies = "separate";
  write("one", sample);
  write("two", sample);
  let f = await boot(undefined, setup);
  try {
    const { r, result, html } = await run(f, { filter:false });
    const other = await run(f, { filter:false });
    const id = result.pageId!;
    const [g,h] = f.factory.learning.view(r.id)!.groups;
    const params = { id: String(r.id) };
    const body = { group:g.id, run:r.id };
    const archive = (archived: boolean, extra = {}) => f.api.call("learningGroupArchive", { params, body:{ ...body, archived, ...extra } });
    const ticket = await f.api.call<Ticket>("learningTicket", { params, body });
    const calls = modelRequests.length;
    await assert.rejects(archive(true, { run:r.id+1 }));
    await assert.rejects(archive(true, { group:"missing" }));
    await assert.rejects(archive(true, { archived:"false" }));
    await archive(true);
    await archive(true);
    const page = f.factory.pages.get(id)!.html;
    assert.match(page, /Все 1</);
    assert.ok(page.includes('data-group="' + h.id + '"'));
    assert.ok(!page.includes(g.id) && !page.includes(g.episodes[0].id));
    assert.match(page, /Архив групп .1./);
    assert.equal(f.factory.pages.get(other.result.pageId!)!.html, other.html);
    const data = f.data;
    await f.close();
    f = await boot(data, setup);
    const saved = f.factory.learning.get(id + "-archived")!.html;
    assert.ok(saved.includes(g.id) && !saved.includes(h.id));
    assert.match(saved, /Восстановить/);
    assert.doesNotMatch(saved, /data-create-ticket/);
    assert.match(f.factory.learning.get(id + "-g-" + g.id)!.html, /Восстановить/);
    assert.ok(f.factory.learning.get(id + "-e-" + g.episodes[0].id));
    await assert.rejects(f.api.call("learningTicket", { params, body }));
    await archive(false);
    assert.equal(f.factory.pages.get(id)!.html, html);
    assert.match(f.factory.learning.get(id + "-archived")!.html, /Архив групп пуст/);
    assert.deepEqual(f.factory.tickets.list().map(t => [t.id,t.status]), [[ticket.id, "queue"]]);
    assert.equal(modelRequests.length, calls);
  } finally { await f.close(); }
});

test("rebuild saved presentation without reading lessons, rerunning jobs or changing the catalogue", async () => {
  reset();
  write("one", sample);
  const f = await boot(undefined, setup);
  try {
    const { r, result, html } = await run(f);
    const before = f.factory.learning.view(r.id);
    const calls = modelRequests.length;
    const runs = f.factory.jobs.runs(10, JOB).length;
    const id = result.pageId!;
    f.factory.pages.update(id, { html: "old presentation" }, "agent");
    rmSync(dir, {recursive:true});
    const rebuild = (run: number, preview:boolean) => f.api.call("learningUpgrade", { params:{ id:String(r.id) }, body:{ run, preview } });
    await assert.rejects(rebuild(r.id+1,false));
    await rebuild(r.id,true);
    assert.equal(f.factory.pages.get(id)!.html, "old presentation");
    await rebuild(r.id,false);
    assert.equal(f.factory.pages.get(id)!.html, html);
    assert.equal(f.factory.learning.get(id)!.html, html);
    assert.deepEqual(f.factory.learning.view(r.id), before);
    assert.equal(f.factory.jobs.runs(10, JOB).length, runs);
    assert.equal(modelRequests.length, calls);
    assert.equal(f.factory.tickets.list().length, 0);
  } finally { await f.close(); }
});

test("delete one report and its archive, preserving the newer report and job history", async () => {
  reset();
  write("one", sample);
  const f = await boot(undefined, setup);
  try {
    const old = await run(f, { period: "all" });
    const next = await run(f, { period: "all" });
    const id = old.r.id;
    const remove = (run: number) => f.api.call("learningDelete", { params: { id: String(id) }, body: { run } });
    await assert.rejects(remove(next.r.id));
    assert.ok(f.factory.learning.view(id));
    assert.deepEqual(await remove(id), { removed: id });
    assert.equal(f.factory.learning.view(id), undefined);
    assert.equal(f.factory.learning.episode(id, old.result.record.episodes[0].id), undefined);
    assert.equal(f.factory.learning.get(old.result.pageId!), undefined);
    assert.equal(f.factory.pages.get(old.result.pageId!), undefined);
    assert.ok(f.factory.jobs.getRun(id));
    assert.equal(f.factory.learning.get(next.result.pageId!)?.html, next.html);
    assert.equal(f.factory.pages.get(next.result.pageId!)?.html, next.html);
    assert.ok(f.factory.learning.episode(next.r.id, next.result.record.episodes[0].id));
    await assert.rejects(remove(id));
  } finally { await f.close(); }
});

test("numbered citations bind to nonempty original fields, and one repair preserves valid peers", async () => {
  reset();
  const lesson = project({ id: "one", messages: sample }, Date.now());
  const sections = split(lesson, defaults);
  const [g] = investigations(lesson, sections, new Map(sections.map(s => [s.id,{ section:s.id, selected:true }])), defaults);
  const prompt = JSON.parse(investigationPrompt(g));
  assert.deepEqual(prompt.events.map((e: Presented) => e.ref), [1,2]);
  const original = { ...finding("ignored",[]), chat: undefined, start:1, evidence:[1,2], clarifications:[1] };
  const incorrect = checkInvestigation(g,JSON.stringify({ findings:[{ ...original,clarifications:[2] }] }));
  assert.equal(incorrect.findings.length,0);
  assert.match(incorrect.disputes[0].reason,/автора/);
  const repaired = checkRepairs(g,incorrect.disputes,JSON.stringify({
    repairs:[{...original,n:1,title:"Не изменять описание"}],
  }));
  assert.equal(repaired.findings[0].title,original.title);
  assert.equal(repaired.findings[0].evidence[0].text,lesson.events[0].text);
  const empty = { ...g.context[0], text:"", ref:"empty", kind:"result" as const };
  const context = { ...g,context:[empty,...g.context] };
  const numbered = JSON.parse(investigationPrompt(context)).events;
  assert.equal(numbered[0].ref,undefined);
  assert.equal(numbered[1].ref,1);
  assert.equal(checkInvestigation(g,JSON.stringify({ findings:[{ ...original,start:"1" }] })).findings.length,0);
  assert.equal(checkInvestigation({ ...g,focus:new Set() },JSON.stringify({findings:[original]})).findings.length,0);
  assert.equal(checkInvestigation(g,JSON.stringify({findings:[{...original,chat:"other"}]})).rejected.length,1);
  assert.doesNotMatch(JSON.stringify(prompt), /[a-f0-9]{20}/);
  const f = await boot(undefined, setup);
  try {
    replies = "repair";
    write("one", [...sample, msg(2, "Вторая проблема?"), msg(3, "Пропустим.")]);
    const { r, result } = await run(f);
    assert.deepEqual(result.errors, []);
    assert.equal(result.metrics.raw, 2);
    assert.equal(result.metrics.repaired, 1);
    assert.equal(result.metrics.rejected, 0);
    assert.equal(result.metrics.findings, 2);
    assert.equal(r.steps.filter(s => s.key.startsWith("repair-")).length, 1);
    assert.equal(result.metrics.investigated, 1);
    assert.equal(result.record.episodes[0].start, lesson.events[0].ref);
  } finally { await f.close(); }
});

test("budget reserves 20 percent, a deferred correction survives restart and resumes without another investigation", async () => {
  reset();
  replies = "repair";
  write("one", [...sample, msg(2, "Вторая проблема?"), msg(3, "Пропустим.")]);
  let f = await boot(undefined, setup);
  try {
    const wait = f.factory.subagents.wait.bind(f.factory.subagents);
    f.factory.subagents.wait = async (...args) => ({ ...await wait(...args), spend: 0.8 });
    const first = await run(f,{budget:1,filter:false});
    assert.equal(first.result.metrics.pendingRepair,1);
    assert.equal(first.result.metrics.findings,1);
    assert.equal(first.result.remaining,true);
    assert.equal(f.factory.subagents.list()[0].maxSpend,0.8);
    assert.ok(first.r.steps.some(s => s.key.startsWith("group-audit-")));
    const group = f.factory.learning.view(first.r.id)!.groups[0];
    const ticket = await f.api.call<Ticket>("learningTicket", { params:{ id:String(first.r.id) }, body:{ group:group.id, run:first.r.id } });
    const data = f.data;
    await f.close();
    f = await boot(data,setup);
    rmSync(dir,{recursive:true});
    const second = await run(f,{resumeRunId:first.r.id,budget:1});
    assert.deepEqual(second.result.errors,[]);
    assert.equal(second.result.pageId,first.result.pageId);
    assert.equal(second.result.metrics.repaired,1);
    assert.equal(second.result.metrics.findings,2);
    assert.ok(!second.r.steps.some(s => s.key.startsWith("investigate-")));
    assert.equal(second.r.steps.filter(s => s.key.startsWith("repair-")).length,1);
    const after = f.factory.learning.owner(first.r.id,group.episodes[0].id)!;
    assert.equal(after.id,group.id);
    assert.equal(f.factory.tickets.episode(ticket.episodeKey!)?.id,ticket.id);
    assert.match(f.factory.learning.get(first.result.pageId+"-g-"+group.id)!.html,/data-current-episode/);
  } finally { await f.close(); }
});

test("classification after audit keeps paid grades on continuation and links to a verified primary episode", async () => {
  reset();
  replies = "separate";
  write("first", sample, { title: "CANARY_TITLE" });
  write("second", sample, { title: "CANARY_TITLE" });
  const f = await boot(undefined, setup);
  try {
    let calls = 0;
    const ask = f.factory.classifier.ask.bind(f.factory.classifier);
    f.factory.classifier.ask = async (...args) => {
      const result = await ask(...args);
      if (!args[1].reason) return result;
      assert.doesNotMatch(JSON.stringify(args[0]), /CANARY_TITLE|first|second/);
      assert.match(JSON.stringify(args[0]), /Почему/);
      const answer = result.answers.reason;
      assert.equal(answer.type, "choice");
      answer.choice = ++calls === 1 ? "brief" : "blocked";
      return { ...result, cost: .05 };
    };
    const first = await run(f, { budget: .05 });
    assert.equal(first.result.metrics.problems, 2);
    assert.ok(first.r.steps.findIndex(s => s.key.startsWith("group-audit-")) >= 0);
    assert.equal(first.result.costs.severity, .05);
    assert.equal(first.r.cost, .05);
    assert.equal(first.result.remaining, true);
    assert.equal(first.result.metrics.ungraded, 1);
    assert.match(first.html, /Не оценено/);
    const old = f.factory.learning.view(first.r.id)!.groups;
    rmSync(dir, { recursive: true });
    const next = await run(f, { resumeRunId: first.r.id, budget: .1 });
    assert.equal(next.result.remaining, false);
    assert.equal(next.result.metrics.reused, 1);
    assert.equal(next.result.metrics.graded, 2);
    assert.equal(next.result.costs.total, .05);
    assert.equal(calls, 2);
    assert.ok(!next.r.steps.some(s => s.kind === "agent" || s.kind === "subagent"));
    const groups = f.factory.learning.view(first.r.id)!.groups;
    assert.deepEqual(groups.map(g => g.id), [old[1].id,old[0].id]);
    assert.deepEqual(groups[1].severity, old[0].severity);
    assert.ok(next.html.indexOf("Критическая") < next.html.indexOf("Низкая"));
    for (const g of groups) {
      const target = first.result.pageId + "-e-" + g.episodes[0].id;
      assert.equal(g.severity!.episode, g.episodes[0].id);
      assert.ok(next.html.includes('data-learning="' + target + '" title="Контекст и цитаты"'));
      assert.match(f.factory.learning.get(target)!.html, /Почему/);
    }
  } finally { await f.close(); }
});

test("saved-only grading needs an explicit budget, rejects invented evidence and preserves independent groups, page and bindings", async () => {
  reset();
  replies = "separate";
  write("first", sample);
  write("second", sample);
  const f = await boot(undefined, setup);
  try {
    let calls = 0;
    const ask = f.factory.classifier.ask.bind(f.factory.classifier);
    f.factory.classifier.ask = async (...args) => {
      const result = await ask(...args);
      if (!args[1].reason) return result;
      const { episode, reason } = result.answers;
      assert.equal(episode.type, "choice");
      assert.equal(reason.type, "choice");
      if (++calls === 1) episode.choice = "e999";
      if (calls === 2) reason.choice = "other";
      return { ...result, cost: .01 };
    };
    const first = await run(f);
    const reportId = first.r.id;
    assert.equal(first.result.metrics.insufficient, 1);
    assert.equal(first.result.metrics.ungraded, 1);
    assert.match(first.html, /Недостаточно данных/);
    assert.doesNotMatch(first.html, /Почему такая оценка|e999/);
    const original = f.factory.learning.view(reportId)!;
    rmSync(dir, { recursive: true });
    const request = { mode: "severity", reportId };
    await run(f, request, "failed");
    const updated = await run(f, { ...request, budget: .1 });
    assert.equal(updated.result.pageId, first.result.pageId);
    assert.equal(updated.result.metrics.reused, 1);
    assert.equal(updated.result.metrics.graded, 1);
    assert.equal(updated.r.cost, .01);
    assert.ok(updated.r.steps.every(s => s.kind === "code" || s.key.startsWith("severity-")));
    const now = f.factory.learning.view(reportId)!;
    assert.equal(now.run, original.run);
    assert.deepEqual(now.groups.map(g => g.binding).sort(), original.groups.map(g => g.binding).sort());
    assert.match(updated.html, /data-severity="low" title=/);
    const repeated = await run(f, { ...request, budget: .1 });
    assert.equal(repeated.r.cost, 0);
    assert.equal(repeated.result.metrics.reused, 2);
    assert.equal(calls, 3);
    assert.equal(f.factory.pages.pages().length, 1);
  } finally { await f.close(); }
});
