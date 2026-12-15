import type { JobContext } from "#jobs";
import { hash } from "./history.ts";
import { summarize, synthesis, type Finding, type Problem } from "./analysis.ts";

type Stage = "local" | "global" | "audit";
const phase = {
  local: "Сгруппируй эпизоды этой части.",
  global: "Сопоставь предварительные группы разных частей и уроков. Объедини совпадения и раздели необоснованные объединения.",
  audit: "Проверь итог по исходным наблюдениям. Исправь дубли, смешение разных проблем, неподтверждённые описания, потерянные связи и ошибочные основные группы. Верни полное исправленное распределение.",
};

export function groupingPrompt(stage: Stage, groups: Problem[]) {
  const all = groups.flatMap(p => p.episodes);
  const number = new Map(all.map((f,i) => [f.id,i+1]));
  const lessons = new Map<string, number>();
  const detail = stage === "local";
  const length = detail ? 450 : Math.max(30, Math.min(140, Math.floor(19000 / all.length)));
  const chronology = new Map([...all].sort((a,b) => a.at - b.at).map((f,i) => [f.id,i+1]));
  const episodes = all.map((f,i) => {
    if (!lessons.has(f.chat)) lessons.set(f.chat, lessons.size + 1);
    const { title, facts, difficulty, tutor, learner, ending, outcome } = f;
    const evidence = detail ? f.evidence : [f.evidence[0], f.evidence.at(-1)!].filter(Boolean);
    return { id: i+1, lesson: lessons.get(f.chat), order: chronology.get(f.id), concept: f.concept.slice(0,length), title: title.slice(0, length*2),
      facts: facts.slice(0,length), difficulty: difficulty.slice(0,length), tutor: tutor.slice(0,length),
      learner: learner.slice(0,length), ending: ending.slice(0,length), outcome,
      evidence: evidence.map(e => [e.author, e.kind, e.text.slice(0,length)]) };
  });
  if (detail) return JSON.stringify(episodes);
  return JSON.stringify({ stage, episodes, groups: groups.map(p => ({
    title: p.title, behavior: p.behavior, effect: p.effect,
    ids: p.episodes.map(f => number.get(f.id)), related: (p.related ?? []).flatMap(f => number.get(f.id) ?? []),
  })) });
}

function chunks<T>(items: T[], size: (item:T) => number, max: number) {
  const out: T[][] = [];
  let length = 0;
  for (const item of items) {
    const n = size(item);
    if (!out.length || length + n > max) { out.push([]); length = 0; }
    out.at(-1)!.push(item);
    length += n;
  }
  return out;
}

// Large reports use a running catalogue. Compare every incoming batch with each
// earlier partition. Preserve links to episodes outside the current comparison.
export async function reconcile(parts: Problem[][], compare: (input: Problem[]) => Promise<Problem[]>) {
  if (parts.length === 1) return compare(parts[0]);
  const catalogue: Problem[][] = [];
  for (const part of parts) {
    let incoming = part;
    for (let i=0; i<catalogue.length; i++) {
      if (!incoming.length) break;
      const old = new Set(catalogue[i].flatMap(p => p.episodes.map(f => f.id)));
      const combined = await compare([...catalogue[i], ...incoming]);
      catalogue[i] = combined.filter(p => p.episodes.some(f => old.has(f.id)));
      incoming = combined.filter(p => !p.episodes.some(f => old.has(f.id)));
    }
    if (incoming.length) catalogue.push(incoming);
  }
  return catalogue.flat();
}

export async function groupFindings(job: JobContext, findings: Finding[], spent: number, budget: number,
  errors: string[], previous?: number) {
  let preliminary = false, remaining = false, entry: number | undefined;
  const store = job.factory.learning;
  const process = async (stage: Stage, input: Problem[]) => {
    const episodes = input.flatMap(p => p.episodes);
    const prompt = groupingPrompt(stage, input);
    const key = stage + "-" + hash(episodes.map(f => f.id), prompt);
    const saved = store.previous<{ text: string }>(previous, "aggregate-" + key);
    const decode = (text: string) => {
      const issues: string[] = [];
      const result = summarize(episodes, text, issues, true);
      return issues.length ? undefined : result.groups;
    };
    const reused = saved?.text && decode(saved.text);
    if (!reused && spent >= budget) {
      if (!remaining) errors.push("Не хватило бюджета на группировку и её проверку");
      remaining = preliminary = true;
      return input;
    }
    const result = await job.step("aggregate-" + key, async () => {
      if (reused) return { text: saved!.text, cost: 0, entry: undefined };
      try {
        const answer = await job.agent("group-" + key, prompt, { isolatedInstructions: synthesis + " " + phase[stage] });
        return { text: answer.status === "done" ? answer.text : "", cost: answer.cost, entry: answer.entry };
      } catch {
        job.signal.throwIfAborted();
        return { text: "", cost: 0, entry: undefined };
      }
    });
    spent += result.cost;
    entry = result.entry ?? entry;
    const output = decode(result.text);
    if (!output) {
      errors.push("Группировка не прошла проверку. Сохранено предыдущее распределение");
      remaining = preliminary = true;
      return input;
    }
    const ids = new Set(episodes.map(f => f.id));
    for (const prior of input) {
      const external = prior.related?.filter(f => !ids.has(f.id));
      if (!external?.length) continue;
      const owner = output.find(p => p.episodes.includes(prior.episodes[0]))!;
      owner.related = [...new Set([...(owner.related ?? []), ...external])];
    }
    return output;
  };

  const single = (f: Finding) => ({ title: f.title, episodes: [f] });
  // Keep the boundaries of paid chunks stable when a continuation adds findings.
  const byId = new Map(findings.map(f => [f.id, f]));
  const batches: Finding[][] = [];
  for (const ids of store.previous<string[][]>(previous, "local-batches") ?? []) {
    if (ids.every(id => byId.has(id))) {
      batches.push(ids.map(id => byId.get(id)!));
      for (const id of ids) byId.delete(id);
    }
  }
  batches.push(...chunks([...byId.values()], f => groupingPrompt("local", [single(f)]).length, 48_000));
  await job.step("local-batches", () => batches.map(b => b.map(f => f.id)));
  let groups: Problem[] = [];
  for (const [i,batch] of batches.entries()) {
    job.note(`Группирую эпизоды — часть ${i+1} из ${batches.length}`);
    groups.push(...await process("local", batch.map(single)));
  }
  for (const stage of ["global","audit"] as const) {
    if (!groups.length || remaining) break;
    job.note(stage === "global" ? "Сопоставляю проблемы всех уроков" : "Проверяю группы и дубли");
    const parts = groupingPrompt(stage, groups).length <= 120_000 ? [groups] :
      chunks(groups, p => groupingPrompt(stage, [p]).length, 48_000);
    groups = await reconcile(parts, input => process(stage, input));
  }
  return { groups, preliminary, remaining, entry, spent };
}
