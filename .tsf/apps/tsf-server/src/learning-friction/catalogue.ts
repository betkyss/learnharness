import type { Finding } from "./analysis.ts";
import type { SourceProof } from "./product.ts";
import { hash } from "./history.ts";
import type { ReportData } from "./run.ts";
import type { Assessment } from "./severity.ts";

type Item = Pick<Finding, "id" | "title" | "outcome"> & { lesson: string };
export type Group = {
  id: string;
  title: string;
  behavior: string;
  effect: string;
  episodes: Item[];
  related: Item[];
  binding: string;
  history: string[];
  review?: string[];
  severity?: Assessment;
  archived?: boolean;
  excluded?: "fixed" | "uncertain";
  proof?: SourceProof;
};
export type Catalogue = {
  root?: number;
  run?: number;
  chats: number;
  partial: boolean;
  preliminary?: boolean;
  groups: Group[];
};

export const groupKey = (report: number, id: string) => "group:" + report + ":" + id;
export const groupLink = (report: number, id: string) => "learning-friction-" + report + "-g-" + id;

export function catalogue(data: ReportData, old?: Catalogue, tickets = new Set<string>()): Catalogue {
  const { root, run, errors, preliminary } = data;
  const labels = new Map(data.snapshot.lessons.map(l => [l.id, l.title.trim() || "Урок без названия"]));
  const item = (f: Finding): Item => ({ id: f.id, title: f.title, outcome: f.outcome, lesson: labels.get(f.chat)! });
  const owners = new Map(old?.groups.flatMap(g => g.episodes.map(e => [e.id, g] as const)));
  const matches = data.groups.filter(p => p.episodes.length).map(p => ({
    p, before: [...new Set(p.episodes.flatMap(f => owners.get(f.id) ?? []))],
  }));
  const counts = new Map<Group, number>();
  for (const { before } of matches) for (const g of before) counts.set(g, (counts.get(g) ?? 0) + 1);
  const groups = matches.map(({ p, before }) => {
    const same = before.length === 1 && counts.get(before[0]) === 1 ? before[0] : undefined;
    const ids = p.episodes.map(f => f.id).sort();
    const id = same?.id ?? hash(root, run, ids);
    const history = [...new Set(before.flatMap(g => [...g.history, g.binding]).filter(k => tickets.has(k)))];
    const review = same ? same.review : history.length ? history : undefined;
    return {
      id, title: p.title, binding: same?.binding ?? id, review, history,
      // Preserve the choice on continuation, but never hide a merged active problem.
      ...(before.length && before.every(g => g.archived) ? { archived: true } : {}),
      ...(p.proof ? { proof:p.proof } : {}),
      behavior: p.behavior || (p.episodes.length > 1 ? "Пример из группы\n" : "") + p.episodes[0].tutor, effect: p.effect || p.episodes[0].difficulty,
      episodes: p.episodes.map(item), related: (p.related ?? []).map(item),
    };
  });
  return { root, run: run ?? root, chats: data.metrics.chats, partial: !!errors.length, preliminary, groups };
}

// A binding belongs to only one current group. The old ticket and its agreed
// contents stay untouched, even when the user chooses a different binding.
export function bind(view: Catalogue, id: string, choice: string) {
  const g = view.groups.find(p => p.id === id);
  if (!g?.review || (choice !== "new" && !g.review.includes(choice))) throw new Error("Связь уже изменилась.");
  if (choice !== "new" && view.groups.some(p => p.binding === choice)) throw new Error("Тикет уже привязан.");
  g.binding = choice === "new" ? id : choice;
  delete g.review;
  for (const other of view.groups) {
    if (other.review) other.review = other.review.filter(k => k !== choice);
  }
}
