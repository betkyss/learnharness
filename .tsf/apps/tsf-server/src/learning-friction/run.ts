import { learningWindow, rangeTitle, sourceName, type LearningWindow } from "@tsf/shared";
import { readSource } from "./source.ts";
import type { JobContext } from "#jobs";
import { deduplicate, questions, type Problem } from "./analysis.ts";
import { investigate } from "./investigate.ts";
import { groupFindings } from "./grouping.ts";
import { DAY, defaults, options, type Options } from "./config.ts";
import { counts, hash, type Snapshot } from "./history.ts";
import { compare, record } from "./periods.ts";
import { details } from "./cards.ts";
import { prepare, renderView } from "./report.ts";
import { checkCurrent, type Decision as CurrentDecision } from "./current.ts";
import { productSources } from "./product.ts";
import { assessGroups } from "./severity.ts";
import { examples, evaluate } from "./examples.ts";
import { investigations, payload, split, type Decision, type Investigation } from "./sections.ts";
import { allowRun } from "./request.ts";

function history(job: JobContext, end: number, days: number, omit = 0) {
  return job.factory.learning.records(end - 2 * days * DAY, omit);
}

function expenses(job: JobContext) {
  const costs = { classify: 0, subagent: 0, agent: 0, code: 0, total: 0, repair: 0, global: 0, severity: 0, verification: 0 };
  for (const step of job.factory.jobs.getRun(job.runId)!.steps) {
    if (step.key.startsWith("repair-")) costs.repair += step.cost;
    if (step.key.startsWith("product-")) costs.verification += step.cost;
    if (step.key.startsWith("severity-")) costs.severity += step.cost;
    if (/^group-(global|audit)-/.test(step.key)) costs.global += step.cost;
    costs[step.kind] += step.cost;
    costs.total += step.cost;
  }
  return costs;
}

async function gradeSaved(job: JobContext) {
  const { reportId, budget } = job.input;
  if (job.trigger !== "user" || typeof reportId !== "number" || !Number.isSafeInteger(reportId) ||
      typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || job.input.resumeRunId !== undefined)
    throw new Error("Для оценки групп вручную укажи номер отчёта и бюджет.");
  const store = job.factory.learning;
  const { view, record } = store.savedReport(reportId, job.runId);
  const run = await job.step("saved-report", () => view.run!);
  if (run !== view.run) throw new Error("Отчёт изменился во время оценки.");
  const entries = new Map(record.episodes.map(e => [e.id, store.episode(reportId, e.id)!]));
  if (!view.groups.length || view.groups.some(g => g.episodes.some(e => !entries.get(e.id))))
    throw new Error("Для оценки нужны сохранённые группы и эпизоды.");
  const errors: string[] = [];
  const metrics = { problems: view.groups.length, ...await assessGroups(job, view, entries, record, 0, budget, errors, view) };
  const costs = expenses(job);
  if (costs.total > budget) errors.push("Последний ответ провайдера превысил остаток бюджета.");
  const pageId = await job.step("publish", () => {
    if (metrics.reused + metrics.ungraded < metrics.problems) store.saveSeverity(view);
    return "learning-friction-" + reportId;
  });
  return { summary: `Оценка критичности №${reportId}. Проверено ${metrics.problems - metrics.ungraded} из ${metrics.problems} проблем.`,
    pageId, link: "#" + pageId, severityOnly: true, preliminary: view.preliminary, metrics, costs, errors };
}

async function verifySaved(job: JobContext) {
  const { reportId, budget } = job.input;
  if (job.trigger !== "user" || typeof reportId !== "number" || !Number.isSafeInteger(reportId) ||
      typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || job.input.resumeRunId !== undefined)
    throw new Error("Для проверки актуальности вручную укажи номер отчёта и бюджет.");
  const store = job.factory.learning;
  const { view, record } = store.savedReport(reportId, job.runId);
  const { problems, lessons, ids, previous } = store.savedProblems(view, record);
  if (!problems.length) throw new Error("В отчёте нет групп для проверки.");
  const snapshot = await job.step("saved-report", () => ({run:view.run!, ids}));
  if (snapshot.run !== view.run || hash(snapshot.ids) !== hash(ids)) throw new Error("Группы отчёта изменились.");
  const errors: string[] = [];
  const result = await checkCurrent(job, problems, lessons, 0, budget, errors, previous);
  const costs = expenses(job);
  if (costs.total > budget) errors.push("Последний ответ провайдера превысил остаток бюджета.");
  const checks = result.checks.map((c,i) => ({...c, group:ids[i]}));
  const metrics = { ...result.metrics, problems:result.groups.length,
    findings:result.groups.reduce((n,g) => n + g.episodes.length,0) };
  // An incomplete pass must never empty an existing report. A retry reuses valid decisions.
  const published = await job.step("publish", async () => {
    if (metrics.unchecked) return false;
    if ((await productSources(job.rootDir)).version !== result.version)
      throw new Error("Исходники LearnHarness изменились во время проверки. Отчёт сохранён без изменений.");
    job.signal.throwIfAborted();
    const decisions = new Map<string,CurrentDecision>();
    for (const c of checks) if (c.status !== "unchecked") decisions.set(c.group,c);
    store.saveVerification(reportId, snapshot.run, decisions);
    return true;
  });
  const pageId = "learning-friction-" + reportId;
  const summary = `Актуальность №${reportId}. Проверено ${checks.length-metrics.unchecked} из ${checks.length} групп. ` +
    (published ? `Подтверждено — ${metrics.problems}, исправлено — ${metrics.fixed}, недостаточно доказательств — ${metrics.uncertain}.` :
      "Отчёт не изменён. Повтори проверку для оставшихся групп.");
  return { summary, pageId, link:"#"+pageId, verificationOnly:true, published, metrics, costs, errors,
    verification:{version:result.version,checks} };
}

export async function analyze(job: JobContext) {
  const started = job.factory.jobs.getRun(job.runId)!.startedAt;
  const store = job.factory.learning;
  if (job.input.mode === "verify") return verifySaved(job);
  if (job.input.mode === "severity") return gradeSaved(job);
  // Read only TSF results for retrospective requests. changeAt is epoch ms.
  if (job.input.mode === "history") {
    const end = started;
    const days = job.input.days ?? 7;
    const boundary = job.input.changeAt ?? end - Number(days) * DAY;
    if ((days !== 7 && days !== 30) || typeof boundary !== "number" || !Number.isSafeInteger(boundary) || boundary > end)
      throw new Error("Укажите 7 или 30 дней и прошедший момент изменения в миллисекундах.");
    return job.step("history", () => ({
      summary: "Сравнение периодов по сохранённым отчётам. Стоимость $0.",
      comparison: compare(history(job, boundary + days * DAY, days), boundary + days * DAY, days),
    }));
  }
  const benchmark = job.input.mode === "benchmark";
  if (job.input.mode !== undefined && !benchmark && job.input.mode !== "analyze") throw new Error("Неизвестный режим анализа.");
  const chain = await job.step("request", () => {
    if (job.input.resumeRunId === undefined) return { root: job.runId, trigger: job.trigger, previous: undefined };
    if (benchmark || job.trigger === "cron") throw new Error("Продолжение доступно только для ручного анализа.");
    return store.continuation(job.input.resumeRunId, job.runId);
  });
  const { previous, root, trigger } = chain;
  const cfg = await job.step("options", () => previous
    ? options({ ...store.previous<Options>(previous, "options"), budget: job.input.budget ?? defaults.budget })
    : options(job.input));
  const window = await job.step("window", () => {
    if (previous) return store.previous<LearningWindow>(previous, "window")!;
    const scheduled = job.trigger === "cron" && typeof job.input.scheduledFor === "number";
    return learningWindow(job.input, scheduled ? Number(job.input.scheduledFor) : started);
  });
  const { end } = window;
  if (!allowRun(job)) {
    if (job.trigger === "cron") throw new Error("Не подтверждён автоматический анализ.");
    const subject = benchmark ? "синтетические примеры" : window.title + " МСК, " + sourceName(window.source);
    const data = benchmark ? "Внешние модели получат только тестовые примеры." : "Внешние модели получат диалоги и фрагменты кода и промптов LearnHarness.";
    await job.step("consent", () => store.confirm(job,
      `Запуск №${job.runId} — ${subject}. ${data} Бюджет $${cfg.budget}. Последний ответ может превысить бюджет.`));
  }
  job.note("Читаю уроки — " + window.title + " МСК");
  const snapshot = await job.step("collect", () => {
    if (benchmark) return examples(end);
    if (previous) {
      const prior = store.previous<Snapshot>(previous, "collect");
      if (!prior) throw new Error("Не найден сохранённый снимок уроков.");
      return prior;
    }
    return readSource(job, window);
  }, { note: s => `Активных чатов ${s.lessons.length}, ошибок ${s.errors.length}` });
  const stats = counts(snapshot.lessons, cfg.highConfidence);
  if (!window.start && stats.chats) {
    const first = snapshot.lessons.reduce((t, l) => l.events.reduce((a, e) => Math.min(a, e.at), t), end);
    window.start = first - 1;
    window.title = rangeTitle(first, end);
  }
  const work = await job.step("sections", () => snapshot.lessons.map(lesson => split(lesson, cfg)));
  const total = work.reduce((n, sections) => n + sections.length, 0);
  const errors = [...snapshot.errors];
  let spent = 0;
  const decisions = new Map<string, Decision>();
  const groups: Investigation[] = [];
  for (const [i, sections] of work.entries()) {
    const lesson = snapshot.lessons[i];
    for (const s of sections) {
      job.signal.throwIfAborted();
      const section = s.id;
      let decision: Decision = { section, selected: true };
      const prior = store.previous<{ decision: Decision }>(previous, "decision-" + section);
      if (prior && !prior.decision.skipped) {
        const saved = await job.step("decision-" + section, () => ({ cost: 0, decision: prior.decision }));
        decision = saved.decision;
      } else if (spent >= cfg.budget * 0.8) decision = { section, selected: false, skipped: "бюджет" };
      else if (cfg.filter) {
        const result = await job.step("decision-" + section, async () => {
          try {
            const response = await job.classify("classify-" + section, payload(lesson, s.events), questions);
            const scores: Record<string, number> = {};
            for (const key of Object.keys(questions)) {
              const a = response.answers[key];
              if (a?.type !== "noul" || !Number.isFinite(a.noul) || a.noul < 0 || a.noul > 1)
                return { cost: response.cost, decision: { section, selected: false, skipped: "неверный ответ классификатора" } };
              scores[key] = a.noul;
            }
            return { cost: response.cost, decision: { section, scores, selected: Math.max(...Object.values(scores)) >= cfg.threshold } };
          } catch {
            job.signal.throwIfAborted();
            return { cost: 0, decision: { section, selected: false, skipped: "ошибка классификатора" } };
          }
        });
        spent += result.cost;
        decision = result.decision;
      }
      decisions.set(section, decision);
      if (!decision.skipped) job.note(`Проверено частей уроков — ${decisions.size} из ${total}. ${window.title} МСК`);
      if (decision.skipped) errors.push(section + " — " + decision.skipped);
    }
    groups.push(...investigations(lesson, sections, decisions, cfg));
  }
  const classification = work.flatMap((sections, i) => sections.map(s => ({
    ...decisions.get(s.id)!, chat: hash(snapshot.lessons[i].id), position: s.index + 1,
    refs: s.events.filter(e => e.active).map(e => e.ref),
  })));
  const investigated = await investigate(job, groups, cfg, spent, errors, previous);
  const previousIds = previous ? new Set(store.view(root)?.groups.flatMap(g => g.episodes.map(e => e.id))) : undefined;
  const candidates = deduplicate(investigated.findings, previousIds);
  const summary = await groupFindings(job, candidates, investigated.spent, cfg.budget, errors, previous);
  const { entry } = summary;
  // Benchmarks measure detection on synthetic lessons, independently of the installed product.
  const current = benchmark ? undefined : await checkCurrent(job, summary.groups, snapshot.lessons, summary.spent, cfg.budget, errors, previous);
  const published = current?.groups ?? summary.groups;
  const included = new Set(published.flatMap(g => g.episodes.map(e => e.id)));
  const findings = candidates.filter(f => included.has(f.id));
  const daily = record(end, snapshot.lessons, findings, cfg, errors.length > 0, window.start);
  const metrics = {
    ...stats, sections: decisions.size, assessed: classification.filter(d => !d.skipped).length,
    selected: classification.filter(d => d.selected).length, ...investigated.stats,
    duplicates: investigated.findings.length - candidates.length, skippedFields: snapshot.errors.filter(e => e.includes("поле с возможным секретом")).length,
    unprocessed: classification.filter(d => d.skipped || d.selected).length - investigated.stats.investigated,
    ...current?.metrics, findings: findings.length, problems: published.length, recurring: published.filter(g => g.episodes.length > 1).length,
  };
  const data: ReportData = { ...summary, groups:published, run: job.runId, snapshot, metrics, errors, cfg, benchmark, window,
    root: benchmark ? undefined : root };
  const episodes = details(data);
  const prior = previous ? store.view(root) : undefined;
  const view = prepare(data, prior);
  const grading = await assessGroups(job, view, new Map(episodes.map(e => [e.id, e.detail])), daily, current?.spent ?? summary.spent, cfg.budget, errors, prior);
  const remaining = investigated.remaining || summary.remaining || !!current?.metrics.unchecked || classification.some(d => !!d.skipped) || !!grading.ungraded;
  const costs = expenses(job);
  if (costs.total > cfg.budget) errors.push("Последний ответ провайдера превысил остаток бюджета.");
  daily.partial = view.partial = errors.length > 0;
  const pageId = await job.step("publish", async () => {
    if (current?.version && (await productSources(job.rootDir)).version !== current.version)
      throw new Error("Исходники LearnHarness изменились во время проверки. Устаревший отчёт не опубликован.");
    job.signal.throwIfAborted();
    const headline = `Уроков — ${stats.chats}, эпизодов — ${findings.length}${errors.length ? ", частичный отчёт" : ""}`;
    if (benchmark) {
      const pages = job.factory.pages;
      const id = "learning-friction-" + job.runId;
      if (pages.get(id)?.made?.jobRunId === job.runId) return id;
      return pages.create({ id, title: "Синтетическая проверка №" + job.runId, html: renderView(view, undefined, undefined, data), tag: "Проверка", headline,
        origin: { runId: entry ?? 0, jobRunId: job.runId } }, "agent").id;
    }
    // Load the latest ticket bindings immediately before the atomic publish.
    if (previous) {
      const current = new Map(store.prepare(data).groups.map(g => [g.id, g]));
      view.groups = view.groups.map(g => ({ ...current.get(g.id)!, severity: g.severity }));
    }
    const html = !stats.chats && trigger === "cron" ? undefined : renderView(view);
    const full = html?.includes("Открыть все эпизоды") ? renderView(view, Infinity) : undefined;
    const allTime = job.input.period === "all" || store.allTime(root);
    return store.publish({ root, view, run: job.runId, entry, trigger, window, record: daily, remaining, headline, html, full, episodes, allTime });
  });
  const status = !stats.chats ? "Уроков не было. Стоимость $0" : errors.length ? "Частичный отчёт" : "Отчёт";
  return { summary: `${status} — ${window.title} МСК. Проверено ${metrics.assessed} из ${metrics.sections} частей. ${pageId}`,
    pageId, link: "#" + pageId, window, remaining, preliminary: summary.preliminary, metrics: { ...metrics, ...grading }, costs, errors, classification, elapsedMs: Date.now() - started,
    ...(benchmark ? { benchmark: evaluate(findings, work, decisions), cfg } : { record: daily, verification: { version:current?.version, checks:current?.checks } }) };
}

export interface ReportData {
  groups: Problem[];
  run?: number;
  preliminary?: boolean;
  insight?: string;
  benchmark: boolean;
  window?: LearningWindow;
  root?: number;
  snapshot: Snapshot;
  metrics: ReturnType<typeof counts> & { sections: number; assessed: number; selected: number; investigated: number; findings: number; problems: number; recurring: number };
  costs?: { total: number; classify: number; subagent: number; agent: number; code: number };
  errors: string[];
  cfg: Options;
}
