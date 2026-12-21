import { readFileSync } from "node:fs";
import type { LearningSource } from "@tsf/shared";
import type { Event } from "./history.ts";
import type { Finding } from "./analysis.ts";
import type { ReportData } from "./run.ts";

export type EpisodeDetail = {
  source: LearningSource;
  title: string;
  facts: string;
  ending: string;
  tutor?: string;
  learner?: string;
  helped?: string;
  difficulty?: string;
  improvement?: string;
  repeatsCount?: number;
  outcome: Finding["outcome"];
  lesson: string;
  quotes: Pick<Event, "author" | "kind" | "text" | "at" | "partial">[];
  nearby: Pick<Event, "author" | "kind" | "text" | "at" | "partial">[];
};

export function details(data: ReportData) {
  const lessons = new Map(data.snapshot.lessons.map(l => [l.id, l]));
  return data.groups.flatMap(g => g.episodes.map(f => {
    const lesson = lessons.get(f.chat)!;
    const refs = new Set(f.evidence.map(e => e.ref));
    const near = new Set<number>();
    lesson.events.forEach((e, i) => {
      if (refs.has(e.ref)) for (const n of [i-2, i-1, i+1, i+2]) near.add(n);
    });
    const project = ({ author, kind, text, at, partial }: Event) => ({ author, kind, text, at, partial });
    const detail: EpisodeDetail = {
      source: data.window!.source, title: f.title, facts: f.facts, ending: f.ending, outcome: f.outcome,
      lesson: lesson.title.trim() || "Урок без названия", tutor: f.tutor, learner: f.learner, helped: f.helped, difficulty: f.difficulty, improvement: f.improvement, repeatsCount: f.repeats.length, quotes: f.evidence.map(project),
      nearby: lesson.events.filter((e,i) => near.has(i) && !refs.has(e.ref)).map(project),
    };
    return { id: f.id, detail };
  }));
}

// Use the built-in Pages templates. A saved user snippet may contain arbitrary scripts
// and must never be able to create a ticket from a generated report.
function builtIn(name: string) {
  return readFileSync(new URL("../../harness_engineering/pages/components/" + name + ".html", import.meta.url), "utf8")
    .replace(/^<!--.*?-->\s*/, "").trim();
}
function fill(template: string, slots: Record<string, string>) {
  return template.replace(/\[\[(\w+)\]\]/g, (_, key) => slots[key] ?? "");
}

const ranked = builtIn("ranked-list").replace(/<li>[\s\S]*<\/li>/, "[[rows]]");
const row = builtIn("ranked-list").match(/<li>.*?\[\[name_2\]\].*?<\/li>/)![0];
const insight = builtIn("insight-card")
  .replace(/<span class="badge[\s\S]*<\/button>/, "[[content]]");

export function outcomeFilter(rows: { key: string; label: string; count: number }[], total: number) {
  const max = Math.max(1, ...rows.map(r => r.count));
  return fill(ranked, {
    what_it_is: "Исходы учебных эпизодов",
    title: `<span class="spread">Чем закончились эпизоды<label><input class="sr" type="radio" name="outcome" value="all" checked>Все ${total}</label></span>`,
    rows: rows.map(({ key, label, count }) => fill(row, {
      name_2: `<label><input class="sr" type="radio" id="only-${key}" name="outcome" value="${key}">${label}</label>`,
      value_2: String(count), share_2: (100 * count / max) + "%",
    })).join(""),
  });
}

export function insightCard(id: string, content: string) {
  return fill(insight, { kind_of_insight: "Проблема " + id, content });
}
