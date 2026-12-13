import type { Finding } from "./analysis.ts";
import { DAY, VERSION, type Options } from "./config.ts";
import { hash, type Lesson } from "./history.ts";

// Compact, text-free source identities for deduplication and denominators.
// Detailed findings and exact quotes live in durable steps and the report.
export function record(end: number, lessons: Lesson[], findings: Finding[], cfg: Options, partial: boolean, start = end - DAY) {
  return {
    start, end, version: VERSION, cfg, partial,
    activity: lessons.map(l => ({
      chat: hash(l.id), kind: l.kind, times: [...new Set(l.events.filter(e => e.active).map(e => e.at))],
      models: [...new Set(l.events.filter(e => e.active && e.modelGroup).map(e => e.modelGroup!))],
      questions: l.events.filter(e => e.active && e.author === "learner" && /[?？]/.test(e.text)).map(e => [e.ref, e.at] as const),
    })),
    episodes: findings.map(f => ({
      id: f.id, chat: hash(f.chat), at: f.at, category: f.category, outcome: f.outcome, methods: f.methods,
      refs: f.evidence.map(e => e.ref), start: f.start, impact: f.impact, confidence: f.confidence,
      clarifications: f.clarifications, repeats: f.repeats, requests: f.requests, prolonged: f.prolonged,
      interactions: f.interactions,
    })),
  };
}
export type RecordSummary = ReturnType<typeof record>;
type Episode = RecordSummary["episodes"][number];
const size = (xs: unknown[]) => new Set(xs).size;
const share = (n: number, total: number) => total ? n / total : null;
function frequencies(labels: string[]) {
  const values = new Map<string, number>();
  for (const k of labels) values.set(k, (values.get(k) ?? 0) + 1);
  return Object.fromEntries(values);
}

export function period(records: (RecordSummary & { reportId?: number })[], from: number, to: number) {
  const inside = (t: number) => from < t && t <= to;
  const observed = records.filter(r => r.end > from && (r.start ?? r.end - DAY) < to).sort((a, b) => (a.start ?? a.end - DAY) - (b.start ?? b.end - DAY));
  let covered = 0, cursor = from;
  for (const r of observed) {
    const right = Math.min(to, r.end);
    covered += Math.max(0, right - Math.max(cursor, r.start ?? r.end - DAY));
    cursor = Math.max(cursor, right);
  }
  const activity = observed.flatMap(r => r.activity).filter(a => a.times.some(inside));
  const chats = size(activity.map(a => a.chat));
  const questions = new Set(activity.flatMap(a => a.questions.filter(([, at]) => inside(at)).map(([ref]) => ref)));
  const independent = new Map<string, Episode>();
  const reports = new Map<string, number>();
  for (const r of [...observed].sort((a, b) => a.end - b.end)) {
    for (const e of r.episodes) {
      const existing = independent.get(e.id);
      // Keep the first evidence time and the latest assessment of a continuing episode.
      independent.set(e.id, { ...e, at: Math.min(e.at, existing?.at ?? e.at) });
      if (r.reportId) reports.set(e.id, r.reportId);
    }
  }
  const es = [...independent.values()].filter(e => inside(e.at));
  const examples = new Map<Episode["outcome"], { report: number; id: string }>();
  for (const e of [...es].sort((a, b) => a.at - b.at)) {
    const report = reports.get(e.id);
    if (report) examples.set(e.outcome, { report, id: e.id });
  }
  const countSignals = (set: Episode[]) => ({
    clarifications: size(set.flatMap(e => e.clarifications)), repeats: size(set.flatMap(e => e.repeats)),
    requests: size(set.flatMap(e => e.requests)), outcomes: frequencies(set.map(e => e.outcome)),
    methods: frequencies(set.flatMap(e => e.methods)),
  });
  const categories = [...new Set(es.map(e => e.category))].map(category => {
    const items = es.filter(e => e.category === category);
    const affected = size(items.map(e => e.chat));
    return { category, episodes: items.length, chats: affected, share: share(affected, chats), ...countSignals(items) };
  });
  const interactions = es.flatMap(e => e.interactions === undefined ? [] : [e.interactions]);
  const unanswered = size(es.filter(e => e.outcome === "unanswered").map(e => e.refs.find(ref => questions.has(ref))).filter(Boolean));
  return {
    from, to, covered: covered / (to - from), runs: observed.length, incomplete: observed.filter(r => r.partial).length,
    chats, episodes: es.length, categories, examples: Object.fromEntries(examples), ...countSignals(es),
    prolongedShare: share(size(es.filter(e => e.prolonged).map(e => e.chat)), chats),
    unansweredShare: share(unanswered, questions.size), questions: questions.size,
    adaptedShare: share(es.filter(e => e.outcome === "changed").length, es.length),
    meanInteractions: share(interactions.reduce((a, b) => a + b, 0), interactions.length),
    practice: size(activity.filter(a => a.kind === "practice").map(a => a.chat)),
    modelGroups: [...new Set(activity.flatMap(a => a.models))],
    versions: [...new Set(observed.map(r => r.version))],
    configurations: size(observed.map(r => hash(r.cfg))),
  };
}

export function compare(records: RecordSummary[], end: number, days: number) {
  const boundary = end - days * DAY;
  const before = period(records, boundary - days * DAY, boundary);
  const after = period(records, boundary, end);
  return { days, before, after, changes: [...new Set([...before.categories, ...after.categories].map(c => c.category))].map(category => {
    const prior = before.categories.find(c => c.category === category);
    const current = after.categories.find(c => c.category === category);
    return { category, before: prior?.share ?? (before.chats ? 0 : null), after: current?.share ?? (after.chats ? 0 : null) };
  }) };
}
export type Comparison = ReturnType<typeof compare>;
