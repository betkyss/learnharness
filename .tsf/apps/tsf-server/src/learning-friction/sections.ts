import type { Options } from "./config.ts";
import { hash, type Event, type Lesson } from "./history.ts";

export interface Section {
  id: string;
  index: number;
  events: Event[];
  topics: string[];
}
export interface Decision {
  section: string;
  scores?: Record<string, number>;
  selected: boolean;
  skipped?: string;
}
export interface Investigation {
  id: string;
  lesson: Lesson;
  sections: string[];
  focus: Set<string>;
  context: Event[];
  signals: Decision[];
}

const unique = <T>(a: T[]) => [...new Set(a)];
const topicsOf = (events: Event[]) => unique(events.flatMap(e => e.topic ? [e.topic] : []));
const author = (e: Event) => e.author === "learner" || e.author === "choice" || e.kind === "result" ? "learner" : "tutor";

// A unit holds a learner turn and the reply, or a posed question with its answer.
// Keep a tool pair intact even when another thread is interleaved.
function exchanges(events: Event[]) {
  const end = new Map<string, number>();
  const keys = events.map((e, i) => {
    const key = e.pair && e.check ? "call:" + e.pair : hash(e.side, e.message);
    end.set(key, i);
    return key;
  });
  const units: Event[][] = [];
  for (let i = 0; i < events.length;) {
    const first = i;
    const take = () => {
      let last = i;
      while (i <= last) last = Math.max(last, end.get(keys[i++])!);
    };
    take();
    if (i < events.length && events[i].side === events[first].side &&
        author(events[first]) === "learner" && author(events[i]) === "tutor") take();
    units.push(events.slice(first, i));
  }
  return units;
}

// A side thread can be the only recent activity. Bring its public teaching
// segment along, even when the explanation and check were in different steps.
function withAnchors(lesson: Lesson, included: Set<string>) {
  const anchors = new Set<string>();
  for (const e of lesson.events) if (e.anchor && included.has(e.ref)) anchors.add(e.anchor.message);
  return lesson.events.filter(e => included.has(e.ref) ||
    (!e.side && (anchors.has(e.message) || (e.segment && anchors.has(e.segment)))));
}

export function split(lesson: Lesson, cfg: Options): Section[] {
  const units = exchanges(lesson.events);
  const first = units.findIndex(u => u.some(e => e.active));
  if (first < 0) return [];
  const sections: Section[] = [];
  let from = first;
  while (from < units.length) {
    const until = Math.min(units.length, from + cfg.sectionSize);
    const core = units.slice(from, until).flat();
    const prefix = from === first ? units.slice(Math.max(0, first - cfg.context), first).flat() : [];
    const refs = new Set([...core, ...prefix].map(e => e.ref));
    const events = withAnchors(lesson, refs);
    sections.push({ id: hash(lesson.id, core.map(e => e.ref)), index: sections.length, events, topics: topicsOf(core) });
    if (until === units.length) break;
    from = until - cfg.overlap;
  }
  return sections;
}

export function investigations(lesson: Lesson, sections: Section[], decisions: Map<string, Decision>, cfg: Options): Investigation[] {
  const groups: Section[][] = [];
  for (const section of sections) {
    if (!decisions.get(section.id)?.selected) continue;
    const group = groups.at(-1);
    const prev = group?.at(-1);
    const adjacent = prev && prev.index + 1 === section.index;
    const related = prev && (!prev.topics.length || !section.topics.length || prev.topics.some(t => section.topics.includes(t)));
    if (group && group.length < 4 && adjacent && related) group.push(section);
    else groups.push([section]);
  }
  return groups.map(group => {
    const ids = group.map(s => s.id);
    const focus = new Set(group.flatMap(s => s.events.filter(e => e.active).map(e => e.ref)));
    const topics = new Set(group.flatMap(s => s.topics));
    const included = new Set(group.flatMap(s => s.events.map(e => e.ref)));
    const left = Math.max(0, group[0].index - cfg.context);
    const last = group.at(-1)!.index;
    for (const section of sections.slice(left, last + 1 + cfg.context)) for (const e of section.events) included.add(e.ref);
    // Follow the same concept through later checks even if triage declined those sections.
    // In a transcript without node ids, include the ending and any later discussion in the same side thread.
    const threads = new Set(group.flatMap(s => s.events.map(e => e.side).filter(Boolean)));
    const anchors = new Set(group.flatMap(s => s.events.flatMap(e => e.segment ? [e.segment, e.message] : [e.anchor?.message ?? e.message])));
    for (const s of sections.slice(last + 1)) {
      if (s.topics.some(t => topics.has(t)) || (!topics.size && s === sections.at(-1))) {
        for (const e of s.events) included.add(e.ref);
      }
    }
    for (const e of lesson.events) {
      if ((e.side && threads.has(e.side)) || (e.anchor && anchors.has(e.anchor.message))) included.add(e.ref);
    }
    // A long lesson can repeat the same topic for weeks. Keep the focus intact and
    // use the context budget for nearby exchanges, anchors, then the actual ending.
    const all = withAnchors(lesson, included);
    const keep = new Set(group.flatMap(s => s.events.map(e => e.ref)));
    const nearby = sections.slice(left, last + 1 + cfg.context).flatMap(s => s.events);
    let room = 80000;
    for (const e of [...nearby, ...all.slice().reverse()]) {
      if (keep.has(e.ref) || e.text.length + 240 > room) continue;
      keep.add(e.ref);
      room -= e.text.length + 240;
    }
    const context = all.filter(e => keep.has(e.ref));
    return { id: hash(lesson.id, ids), lesson, sections: ids, focus, context, signals: ids.map(id => decisions.get(id)!) };
  });
}

// The provider only sees opaque references and the public learning projection.
// Full ids, precise times, tutor model identity and raw source paths remain local.
export function payload(lesson: Lesson, events: Event[], focus?: Set<string>) {
  return {
    chat: hash(lesson.id), kind: lesson.kind,
    events: events.map(e => ({
      ref: e.ref, message: hash(e.message), author: e.author, kind: e.kind, text: e.text,
      focus: e.active && (!focus || focus.has(e.ref)), side: e.side ? hash(e.side) : undefined,
      anchor: e.anchor ? hash(e.anchor.resolvedMessage ?? e.anchor.message) : undefined,
      pair: e.pair ? hash(e.pair) : undefined, topic: e.topic ? hash(e.topic) : undefined,
      check: e.check, correct: e.correct, confidence: e.confidence, unknown: e.unknown,
      dismissed: e.dismissed, partial: e.partial,
    })),
  };
}
