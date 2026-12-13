import { learningWindow, rangeTitle, sourceName, type LearningWindow } from "@tsf/shared";
import { readSource } from "./source.ts";
import type { JobContext } from "#jobs";
import { deduplicate, inspect, investigationPrompt, questions, researcher, summarize, synthesis, synthesisPrompt, type Finding } from "./analysis.ts";
import { DAY, defaults, options, type Options } from "./config.ts";
import { counts, hash, type Snapshot } from "./history.ts";
import { compare, record } from "./periods.ts";
import { render } from "./report.ts";
import { examples, evaluate } from "./examples.ts";
import { investigations, payload, split, type Decision, type Investigation } from "./sections.ts";

export function allowRun(job: Pick<JobContext, "trigger" | "input"> & { factory: { config: { provider: string } } }) {
  return (job.factory.config.provider === "faux" && job.trigger !== "agent") ||
    (job.trigger === "user" && job.input.allowExternal === true) ||
    (job.trigger === "cron" && job.input.cronApproved === true);
}

function history(job: JobContext, end: number, days: number, omit = 0) {
  return job.factory.learning.records(end - 2 * days * DAY, omit);
}

export async function analyze(job: JobContext) {
  const started = job.factory.jobs.getRun(job.runId)!.startedAt;
  const store = job.factory.learning;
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
    await job.step("consent", () => store.confirm(job,
      `Запуск №${job.runId} — ${subject}. Разрешить передачу диалогов внешним моделям для анализа? Бюджет $${cfg.budget}. Последний ответ может превысить бюджет.`));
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
      } else if (spent >= cfg.budget) decision = { section, selected: false, skipped: "бюджет" };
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
  const findings = deduplicate(investigated.findings);
  let entry: number | undefined;
  let remaining = investigated.remaining || classification.some(d => d.skipped === "бюджет");
  const summary = { insight: "", groups: [] as ReportData["groups"] };
  // Bound each synthesis request too. A saved batch is independent of later budget extensions.
  const chunks: Finding[][] = [];
  let size = 0;
  for (const f of findings) {
    const length = synthesisPrompt([f]).length;
    if (!chunks.length || size + length > 48000) { chunks.push([]); size = 0; }
    chunks.at(-1)!.push(f);
    size += length;
  }
  spent = investigated.spent;
  for (const [i, chunk] of chunks.entries()) {
    const key = "synthesis-" + hash(chunk.map(f => f.id));
    const prior = store.previous<{ text: string }>(previous, "aggregate-" + key);
    let aggregate: string | undefined;
    if (prior?.text || (!remaining && spent < cfg.budget)) {
      job.note(`Обобщаю результаты — часть ${i + 1} из ${chunks.length}`);
      try {
        const result = await job.step("aggregate-" + key, async () => {
          if (prior?.text) return { text: prior.text, cost: 0, entry: undefined };
          const answer = await job.agent(key, synthesisPrompt(chunk), { isolatedInstructions: synthesis });
          return { text: answer.status === "done" ? answer.text : "", cost: answer.cost, entry: answer.entry };
        });
        spent += result.cost;
        entry = result.entry ?? entry;
        if (result.text) aggregate = result.text;
        else errors.push("Обобщение не завершилось.");
      } catch { job.signal.throwIfAborted(); errors.push("Ошибка обобщения."); }
    } else {
      if (!remaining) errors.push("Бюджет исчерпан до обобщения.");
      remaining = true;
    }
    const part = summarize(chunk, aggregate, errors);
    summary.groups.push(...part.groups);
    if (part.insight) summary.insight += (summary.insight ? " " : "") + part.insight;
  }
  const steps = job.factory.jobs.getRun(job.runId)!.steps;
  const costs = { classify: 0, subagent: 0, agent: 0, code: 0, total: 0 };
  for (const step of steps) { costs[step.kind] += step.cost; costs.total += step.cost; }
  if (costs.total > cfg.budget) errors.push("Последний ответ провайдера превысил остаток бюджета.");
  const daily = record(end, snapshot.lessons, findings, cfg, errors.length > 0, window.start);
  const comparisons = await job.step("periods", () => {
    const records = [...(benchmark ? [] : history(job, end, 30, root)), daily];
    return [compare(records, end, 7), compare(records, end, 30)];
  });
  const metrics = {
    ...stats, sections: decisions.size, assessed: classification.filter(d => !d.skipped).length,
    selected: classification.filter(d => d.selected).length, investigated: investigated.sections,
    findings: findings.length, problems: summary.groups.length, recurring: summary.groups.filter(g => g.episodes.length > 1).length,
  };
  const pageId = await job.step("publish", () => {
    const data: ReportData = { ...summary, snapshot, costs, metrics, errors, cfg, comparisons, benchmark, window,
      root: benchmark ? undefined : root, continueRun: remaining && !benchmark ? job.runId : undefined };
    const headline = `Уроков — ${stats.chats}, эпизодов — ${findings.length}${errors.length ? ", частичный отчёт" : ""}`;
    if (benchmark) {
      const pages = job.factory.pages;
      const id = "learning-friction-" + job.runId;
      if (pages.get(id)?.made?.jobRunId === job.runId) return id;
      return pages.create({ id, title: "Синтетическая проверка №" + job.runId, html: render(data), tag: "Проверка", headline,
        origin: { runId: entry ?? 0, jobRunId: job.runId } }, "agent").id;
    }
    const html = !stats.chats && trigger === "cron" ? undefined : render(data);
    const full = html?.includes("На странице показана часть материалов") ? render(data, Infinity) : undefined;
    return store.publish({ root, run: job.runId, entry, trigger, window, record: daily, remaining, headline, html, full });
  });
  const status = !stats.chats ? "Уроков не было. Стоимость $0" : errors.length ? "Частичный отчёт" : "Отчёт";
  return { summary: `${status} — ${window.title} МСК. Проверено ${metrics.assessed} из ${metrics.sections} частей. ${pageId}`,
    pageId, link: "#" + pageId, window, remaining, metrics, costs, errors, classification, elapsedMs: Date.now() - started,
    ...(benchmark ? { benchmark: evaluate(findings, work, decisions), cfg } : { record: daily }) };
}

async function investigate(job: JobContext, groups: Investigation[], cfg: Options, spent: number, errors: string[], previous?: number) {
  const findings: Finding[] = [];
  let sections = 0;
  let remaining = false;
  type Verified = { findings: Finding[]; issues: string[]; spent: number; sections: number };
  const pending: Investigation[] = [];
  for (const g of groups) {
    const prior = job.factory.learning.previous<Verified>(previous, "verify-" + g.id);
    if (!prior || prior.issues.length) { pending.push(g); continue; }
    const saved = await job.step("verify-" + g.id, () => ({ ...prior, spent: 0 }));
    findings.push(...saved.findings);
    sections += saved.sections;
  }
  groups = pending;
  // Reserve the entire batch before starting concurrent work. Replay the same
  // batches and their recorded spend, independent of the order promises settled.
  const parallel = await job.step("concurrency", () => Math.min(cfg.parallel, job.factory.settings.get().subagents.maxRunning));
  for (let i = 0; i < groups.length;) {
    job.signal.throwIfAborted();
    if (spent >= cfg.budget) {
      remaining = true;
      for (const g of groups.slice(i)) errors.push(g.sections.join(", ") + " — нет бюджета на исследование");
      break;
    }
    job.note(`Подробный разбор — ${i} из ${groups.length} групп`);
    const batch = groups.slice(i, i + Math.min(parallel, Math.max(1, Math.floor((cfg.budget - spent) / cfg.maxSpend))));
    const maxSpend = Math.min(cfg.maxSpend, (cfg.budget - spent) / batch.length);
    const answers = await Promise.all(batch.map(g => job.step("verify-" + g.id, async () => {
      const issues: string[] = [];
      try {
        const info = await job.subagent("investigate-" + g.id, {
          name: "Исследователь качества урока", model: cfg.model, maxSpend, maxMinutes: cfg.maxMinutes, notify: false,
          tools: ["check_time", "check_spend"], systemPrompt: researcher, prompt: investigationPrompt(g),
        }, { isolated: true });
        if (info.status !== "done") issues.push(g.sections.join(", ") + " — исследование прервано (" + (info.stopReason ?? info.status) + ")");
        const verified = info.status === "done" ? inspect(g, info.result ?? "", issues) : [];
        return { findings: verified, issues, spent: info.spend, budgetStop: info.stopReason === "budget", sections: issues.length ? 0 : g.sections.length };
      } catch {
        job.signal.throwIfAborted();
        return { findings: [], issues: [g.sections.join(", ") + " — ошибка исследования"], spent: 0, sections: 0 };
      }
    })));
    for (const a of answers) {
      if (a.budgetStop) remaining = true;
      findings.push(...a.findings);
      errors.push(...a.issues);
      sections += a.sections;
      spent += a.spent;
    }
    i += batch.length;
  }
  return { findings, sections, spent, remaining };
}

export interface ReportData extends ReturnType<typeof summarize> {
  benchmark: boolean;
  window?: LearningWindow;
  root?: number;
  continueRun?: number;
  snapshot: Snapshot;
  metrics: ReturnType<typeof counts> & { sections: number; assessed: number; selected: number; investigated: number; findings: number; problems: number; recurring: number };
  costs: { total: number; classify: number; subagent: number; agent: number; code: number };
  errors: string[];
  cfg: Options;
  comparisons: ReturnType<typeof compare>[];
}
