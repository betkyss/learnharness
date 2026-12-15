import type { JobContext } from "#jobs";
import { checkInvestigation, checkRepairs, correctReferences, investigationPrompt, repairPrompt, researcher,
  type Checked, type Finding } from "./analysis.ts";
import type { Options } from "./config.ts";
import type { Investigation } from "./sections.ts";

type Research = { checked: Checked; spent: number; issue?: string };
type Correction = ReturnType<typeof checkRepairs> & { spent: number };
const empty = (): Checked => ({ findings: [], rejected: [], disputes: [] });

export async function investigate(job: JobContext, groups: Investigation[], cfg: Options, spent: number, errors: string[], previous?: number) {
  const store = job.factory.learning;
  const found = new Map<string, Finding[]>();
  const pending: Investigation[] = [];
  const checked = new Map<string, Research>();
  const limit = cfg.budget * 0.8;
  const parallel = await job.step("concurrency", () => Math.min(cfg.parallel, job.factory.settings.get().subagents.maxRunning));
  const stats = { investigated: 0, raw: 0, repaired: 0, rejected: 0, pendingRepair: 0 };
  let remaining = false;

  const ask = (g: Investigation, maxSpend: number, disputes?: Checked["disputes"]) =>
    job.subagent((disputes ? "repair-" : "investigate-") + g.id, {
      name: disputes ? "Проверка ссылок на реплики" : "Исследователь качества урока",
      model: cfg.model, maxSpend, maxMinutes: cfg.maxMinutes, notify: false, tools: ["check_time", "check_spend"],
      systemPrompt: disputes ? correctReferences : researcher,
      prompt: disputes ? repairPrompt(g, disputes) : investigationPrompt(g),
    }, { isolated: true });

  for (const g of groups) {
    // Paid research and paid repairs have separate durable records. An unfinished
    // repair must never discard good findings or cause the same research to run again.
    const key = "checked-" + g.id;
    const saved = store.previous<Research>(previous, key);
    if (saved && !saved.issue) {
      checked.set(g.id, await job.step(key, () => ({ ...saved, spent: 0 })));
      continue;
    }
    const legacy = store.previous<{ findings: Finding[]; issues: string[] }>(previous, "verify-" + g.id);
    if (legacy && !legacy.issues.length) {
      checked.set(g.id, await job.step(key, () => ({ checked: { ...empty(), findings: legacy.findings }, spent: 0 })));
      continue;
    }
    pending.push(g);
  }
  for (let i=0; i<pending.length && spent < limit;) {
    job.signal.throwIfAborted();
    job.note(`Подробный разбор — ${checked.size} из ${groups.length} групп`);
    // Reserve all concurrently running calls before dispatch, then account for actual spend.
    const batch = pending.slice(i, i + Math.min(parallel, Math.max(1, Math.floor((limit - spent) / cfg.maxSpend))));
    const maxSpend = Math.min(cfg.maxSpend, (limit - spent) / batch.length);
    const answers = await Promise.all(batch.map(g => job.step<Research>("checked-" + g.id, async () => {
      try {
        const info = await ask(g, maxSpend);
        if (info.status !== "done") return { checked: empty(), spent: info.spend,
          issue: "Исследование прервано" };
        const result = checkInvestigation(g, info.result ?? "");
        return { checked: result, spent: info.spend, issue: result.malformed ? "Ответ исследователя не удалось разобрать" : undefined };
      } catch {
        job.signal.throwIfAborted();
        return { checked: empty(), spent: 0, issue: "Ошибка исследования" };
      }
    })));
    answers.forEach((v,n) => { spent += v.spent; checked.set(batch[n].id, v); });
    i += batch.length;
  }

  for (const g of groups) {
    const value = checked.get(g.id);
    if (!value) {
      remaining = true;
      errors.push("Не хватило бюджета на исследование");
      continue;
    }
    if (value.issue) {
      errors.push(value.issue);
      remaining = true;
      continue;
    }
    const { findings, rejected, disputes } = value.checked;
    found.set(g.id, [...findings]);
    stats.investigated += g.sections.length;
    stats.raw += findings.length + rejected.length + disputes.length;
    stats.rejected += rejected.length;
    errors.push(...rejected);
    if (!disputes.length) continue;
    const key = "corrected-" + g.id;
    const saved = store.previous<Correction>(previous, key);
    if (!saved && spent >= limit) {
      remaining = true;
      stats.pendingRepair += disputes.length;
      errors.push("Не хватило бюджета на исправление ссылок");
      continue;
    }
    job.note("Проверяю спорные ссылки на реплики");
    const result = await job.step<Correction>(key, async () => {
      if (saved) return { ...saved, spent: 0 };
      try {
        const info = await ask(g, Math.min(cfg.maxSpend, limit - spent), disputes);
        return { ...checkRepairs(g, disputes, info.status === "done" ? info.result ?? "" : ""), spent: info.spend };
      } catch {
        job.signal.throwIfAborted();
        return { ...checkRepairs(g, disputes, ""), spent: 0 };
      }
    });
    spent += result.spent;
    stats.repaired += result.findings.length;
    stats.rejected += result.rejected.length;
    found.get(g.id)!.push(...result.findings);
    errors.push(...result.rejected);
  }
  return { findings: groups.flatMap(g => found.get(g.id) ?? []), stats, spent, remaining };
}
