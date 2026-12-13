import type { JobContext } from "#jobs";
import { deduplicate, inspect, investigationPrompt, questions, researcher, summarize, synthesis, synthesisPrompt, type Finding } from "./analysis.ts";
import { DAY, JOB, options, VERSION, type Options } from "./config.ts";
import { collect, counts, hash, row, type Snapshot } from "./history.ts";
import { compare, record, type RecordSummary } from "./periods.ts";
import { render } from "./report.ts";
import { examples, evaluate } from "./examples.ts";
import { investigations, payload, split, type Decision, type Investigation } from "./sections.ts";

export function allowRun(job: Pick<JobContext, "trigger" | "input"> & { factory: { config: { provider: string } } }) {
  return job.factory.config.provider === "faux" ||
    (job.trigger === "user" && job.input.allowExternal === true) ||
    (job.trigger === "cron" && process.env.TSF_FRICTION_CRON_CONSENT === "1");
}

function history(job: JobContext, end: number, days: number) {
  return job.factory.jobs.resultsSince(JOB, end - 2 * days * DAY)
    .map(r => row(r).record as RecordSummary | undefined)
    .filter((r): r is RecordSummary => !!r && r.version === VERSION);
}

export async function analyze(job: JobContext) {
  const end = job.factory.jobs.getRun(job.runId)!.startedAt;
  // Read only TSF results for retrospective requests. changeAt is epoch ms.
  if (job.input.mode === "history") {
    const days = job.input.days ?? 7;
    const boundary = job.input.changeAt ?? end - Number(days) * DAY;
    if ((days !== 7 && days !== 30) || typeof boundary !== "number" || !Number.isSafeInteger(boundary) || boundary > end)
      throw new Error("Укажите 7 или 30 дней и прошедший момент изменения в миллисекундах.");
    return job.step("history", () => ({
      summary: "Сравнение периодов по сохранённым отчётам. Стоимость $0.",
      comparison: compare(history(job, boundary + days * DAY, days), boundary + days * DAY, days),
    }));
  }
  if (!allowRun(job)) throw new Error("Требуется согласие на передачу учебных данных внешним провайдерам. Анализ не начат.");
  const cfg = await job.step("options", () => options(job.input));
  const benchmark = job.input.mode === "benchmark";
  if (job.input.mode !== undefined && !benchmark && job.input.mode !== "analyze") throw new Error("Неизвестный режим анализа.");
  const snapshot = await job.step("collect", () => benchmark ? examples(end) : collect(job.rootDir, end), {
    note: s => `Активных чатов ${s.lessons.length}, ошибок ${s.errors.length}`,
  });
  const stats = counts(snapshot.lessons, cfg.highConfidence);
  if (!stats.chats) return { summary: "Учебной активности за последние 24 часа нет. Стоимость $0.",
    stats, record: record(end, [], [], cfg, false) };

  const work = await job.step("sections", () => snapshot.lessons.map(lesson => split(lesson, cfg)));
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
      if (spent >= cfg.budget) decision = { section, selected: false, skipped: "бюджет" };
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
      if (decision.skipped) errors.push(section + " — " + decision.skipped);
    }
    groups.push(...investigations(lesson, sections, decisions, cfg));
  }
  const classification = work.flatMap((sections, i) => sections.map(s => ({
    ...decisions.get(s.id)!, chat: hash(snapshot.lessons[i].id), position: s.index + 1,
    refs: s.events.filter(e => e.active).map(e => e.ref),
  })));
  const investigated = await investigate(job, groups, cfg, spent, errors);
  const findings = deduplicate(investigated.findings);
  let aggregate: string | undefined;
  let entry: number | undefined;
  if (findings.length && investigated.spent < cfg.budget) {
    try {
      const result = await job.agent("synthesis", synthesisPrompt(findings), { isolatedInstructions: synthesis });
      entry = result.entry;
      if (result.status === "done") aggregate = result.text;
      else errors.push("Обобщение не завершилось.");
    } catch { job.signal.throwIfAborted(); errors.push("Ошибка обобщения."); }
  } else if (findings.length) errors.push("Бюджет исчерпан до обобщения.");
  const summary = summarize(findings, aggregate, errors);
  const steps = job.factory.jobs.getRun(job.runId)!.steps;
  const costs = { classify: 0, subagent: 0, agent: 0, code: 0, total: 0 };
  for (const step of steps) { costs[step.kind] += step.cost; costs.total += step.cost; }
  if (costs.total > cfg.budget) errors.push("Последний ответ провайдера превысил остаток бюджета.");
  const daily = record(end, snapshot.lessons, findings, cfg, errors.length > 0);
  const comparisons = await job.step("periods", () => {
    const records = [...(benchmark ? [] : history(job, end, 30)), daily];
    return [compare(records, end, 7), compare(records, end, 30)];
  });
  const metrics = {
    ...stats, sections: decisions.size, assessed: classification.filter(d => !d.skipped).length,
    selected: classification.filter(d => d.selected).length, investigated: investigated.sections,
    findings: findings.length, problems: summary.groups.length, recurring: summary.groups.filter(g => g.episodes.length > 1).length,
  };
  const pageId = await job.step("publish", () => {
    const id = "learning-friction-" + job.runId;
    const pages = job.factory.pages;
    const existing = pages.get(id);
    if (existing?.made?.jobRunId === job.runId) return existing.id;
    const html = render({ ...summary, snapshot, costs, metrics, errors, cfg, comparisons, benchmark });
    return pages.create({ id, title: benchmark ? "Синтетическая проверка №" + job.runId : `Как LearnHarness помогает учиться №${job.runId}`, html, tag: benchmark ? "Проверка" : "Обучение",
      headline: `Чатов ${stats.chats}, эпизодов ${findings.length}${errors.length ? ", частичный отчёт" : ""}`,
      origin: { runId: entry ?? 0, jobRunId: job.runId } }, "agent").id;
  });
  return { summary: `${errors.length ? "Частичный отчёт" : "Отчёт"} — ${pageId}. Эпизодов ${findings.length}, проблем ${metrics.problems}.`,
    pageId, metrics, costs, errors, classification, elapsedMs: Date.now() - end,
    ...(benchmark ? { benchmark: evaluate(findings, work, decisions), cfg } : { record: daily }) };
}

async function investigate(job: JobContext, groups: Investigation[], cfg: Options, spent: number, errors: string[]) {
  const findings: Finding[] = [];
  let sections = 0;
  // Reserve the entire batch before starting concurrent work. Replay the same
  // batches and their recorded spend, independent of the order promises settled.
  const parallel = await job.step("concurrency", () => Math.min(cfg.parallel, job.factory.settings.get().subagents.maxRunning));
  for (let i = 0; i < groups.length;) {
    job.signal.throwIfAborted();
    if (spent >= cfg.budget) {
      for (const g of groups.slice(i)) errors.push(g.sections.join(", ") + " — нет бюджета на исследование");
      break;
    }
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
        return { findings: verified, issues, spent: info.spend, sections: issues.length ? 0 : g.sections.length };
      } catch {
        job.signal.throwIfAborted();
        return { findings: [], issues: [g.sections.join(", ") + " — ошибка исследования"], spent: 0, sections: 0 };
      }
    })));
    for (const a of answers) {
      findings.push(...a.findings);
      errors.push(...a.issues);
      sections += a.sections;
      spent += a.spent;
    }
    i += batch.length;
  }
  return { findings, sections, spent };
}

export interface ReportData extends ReturnType<typeof summarize> {
  benchmark: boolean;
  snapshot: Snapshot;
  metrics: ReturnType<typeof counts> & { sections: number; assessed: number; selected: number; investigated: number; findings: number; problems: number; recurring: number };
  costs: { total: number; classify: number; subagent: number; agent: number; code: number };
  errors: string[];
  cfg: Options;
  comparisons: ReturnType<typeof compare>[];
}
