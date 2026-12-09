// User preferences: what the engineer wants more or less of, as text with a weight of 1x to 3x either way. Thumbs in any
// page (data-rate), the agent's preference tools, the Preferences tab and the CLI all write this one list in tsf.sqlite.
//
// Loading is per context, so the system prompt stays steady while a context runs: eager preferences are snapshotted into
// the agent's prompt when the server boots, when a new context starts and when a compaction lands, or on request (load).
// Lazy ones show only as their condition; the agent reads one when its condition applies.
import type { DatabaseSync } from "node:sqlite";
import { clip, isPreferenceWeight, weightLabel, type Preference, type PreferenceLoad, type PreferenceSource, type PreferenceWeight } from "@tsf/shared";
import type { LoggerLike } from "#durable";
import type { Bus } from "./bus.ts";

export class PreferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreferenceError";
  }
}

interface Row {
  n: number;
  id: string;
  text: string;
  weight: number;
  load: PreferenceLoad;
  condition: string | null;
  source: PreferenceSource;
  page_id: string | null;
  page_title: string | null;
  created_at: number;
  updated_at: number;
}

const toPreference = (r: Row): Preference => ({
  id: r.id,
  text: r.text,
  weight: r.weight as PreferenceWeight,
  load: r.load,
  ...(r.condition ? { condition: r.condition } : {}),
  source: r.source,
  ...(r.page_id ? { page: { id: r.page_id, title: r.page_title ?? r.page_id } } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export interface PreferenceInput {
  text: string;
  weight: number;
  load?: PreferenceLoad;
  condition?: string;
  source: PreferenceSource;
  page?: { id: string; title: string };
}

const MAX_TEXT = 400;

function checkText(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new PreferenceError("A preference needs text: what to repeat or avoid, in words.");
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length > MAX_TEXT) throw new PreferenceError(`Keep a preference under ${MAX_TEXT} characters; it has ${clean.length}.`);
  return clean;
}

function checkWeight(weight: unknown): PreferenceWeight {
  if (!isPreferenceWeight(weight)) throw new PreferenceError("weight is -3, -2, -1 (against) or 1, 2, 3 (for): how strongly, 1x to 3x.");
  return weight;
}

function checkLoad(load: unknown, condition: unknown): { load: PreferenceLoad; condition: string | null } {
  const l = load ?? "eager";
  if (l !== "eager" && l !== "lazy") throw new PreferenceError('load is "eager" (always in context) or "lazy" (only when its condition applies).');
  const c = typeof condition === "string" && condition.trim() ? clip(condition.trim().replace(/\s+/g, " "), 160) : null;
  if (l === "lazy" && !c) throw new PreferenceError('A lazy preference needs a condition: when it applies, like "when building charts".');
  return { load: l, condition: l === "lazy" ? c : null };
}

export class PreferenceService {
  private readonly db: DatabaseSync;
  private readonly bus: Bus;
  private readonly log: LoggerLike;
  /** The eager and lazy preferences in the agent's current context, as of `at`. */
  private snapshot: { eager: Preference[]; lazy: Preference[]; at: number } = { eager: [], lazy: [], at: 0 };

  constructor(db: DatabaseSync, bus: Bus, log: LoggerLike) {
    this.db = db;
    this.bus = bus;
    this.log = log;
    this.load("boot");
  }

  list(): Preference[] {
    return (this.db.prepare("SELECT * FROM preferences ORDER BY updated_at DESC, n DESC").all() as unknown as Row[]).map(toPreference);
  }

  get(id: string): Preference | undefined {
    const row = this.db.prepare("SELECT * FROM preferences WHERE id = ?").get(id) as Row | undefined;
    return row ? toPreference(row) : undefined;
  }

  create(input: PreferenceInput): Preference {
    const text = checkText(input.text);
    const weight = checkWeight(input.weight);
    const { load, condition } = checkLoad(input.load, input.condition);
    const now = Date.now();
    // Ids follow the row number, which AUTOINCREMENT never hands out twice, so a deleted id is never reused.
    const { lastInsertRowid } = this.db
      .prepare(
        "INSERT INTO preferences (id, text, weight, load, condition, source, page_id, page_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(`new-${crypto.randomUUID()}`, text, weight, load, condition, input.source, input.page?.id ?? null, input.page?.title ?? null, now, now);
    const id = `pref-${lastInsertRowid}`;
    this.db.prepare("UPDATE preferences SET id = ? WHERE n = ?").run(id, lastInsertRowid);
    this.log.info("preference.created", { id, weight, load, source: input.source });
    this.bus.changed();
    return this.get(id)!;
  }

  update(id: string, change: { text?: string; weight?: number; load?: PreferenceLoad; condition?: string }): Preference {
    const current = this.get(id);
    if (!current) throw new PreferenceError(`No preference "${id}". Preferences: ${this.list().map((p) => p.id).join(", ") || "none"}.`);
    const text = change.text !== undefined ? checkText(change.text) : current.text;
    const weight = change.weight !== undefined ? checkWeight(change.weight) : current.weight;
    const { load, condition } = checkLoad(change.load ?? current.load, change.condition ?? current.condition);
    this.db
      .prepare("UPDATE preferences SET text = ?, weight = ?, load = ?, condition = ?, updated_at = ? WHERE id = ?")
      .run(text, weight, load, condition, Date.now(), id);
    this.bus.changed();
    return this.get(id)!;
  }

  delete(id: string): void {
    if (!this.get(id)) throw new PreferenceError(`No preference "${id}".`);
    this.db.prepare("DELETE FROM preferences WHERE id = ?").run(id);
    this.bus.changed();
  }

  /** A thumb in a page: one preference per page and rated text. Weight 0 clears it. */
  rate(input: { pageId: string; pageTitle: string; text: string; weight: number }): Preference | undefined {
    const text = checkText(input.text);
    const row = this.db.prepare("SELECT * FROM preferences WHERE source = 'rating' AND page_id = ? AND text = ?").get(input.pageId, text) as Row | undefined;
    if (input.weight === 0) {
      if (row) this.delete(row.id);
      return undefined;
    }
    if (row) return this.update(row.id, { weight: input.weight });
    return this.create({ text, weight: input.weight, source: "rating", page: { id: input.pageId, title: input.pageTitle } });
  }

  /** Take a fresh snapshot for the agent's context: at boot, a new context, a compaction, or when asked. */
  load(reason: string): { eager: number; lazy: number } {
    const all = this.list();
    const byWeight = (a: Preference, b: Preference) => Math.abs(b.weight) - Math.abs(a.weight) || b.updatedAt - a.updatedAt;
    this.snapshot = { eager: all.filter((p) => p.load === "eager").sort(byWeight), lazy: all.filter((p) => p.load === "lazy").sort(byWeight), at: Date.now() };
    this.log.info("preferences.loaded", { reason, eager: this.snapshot.eager.length, lazy: this.snapshot.lazy.length });
    this.bus.changed();
    return { eager: this.snapshot.eager.length, lazy: this.snapshot.lazy.length };
  }

  /** What the agent's current context holds. */
  loaded(): { ids: string[]; at: number } {
    return { ids: [...this.snapshot.eager, ...this.snapshot.lazy].map((p) => p.id), at: this.snapshot.at };
  }

  /** The preferences section of the system prompt, from the snapshot. Nothing while there are none. */
  section(): string | undefined {
    const { eager, lazy } = this.snapshot;
    if (!eager.length && !lazy.length) return undefined;
    const line = (p: Preference) => `- ${weightLabel(p.weight)} ${p.text}${p.page ? ` (rated in "${p.page.title}")` : ""}`;
    return [
      "## User preferences",
      "",
      "What the engineer wants more of (+) and less of (-). 3x is strong, 1x is a lean. Follow them in everything you make, and say so when one changes what you would have done.",
      ...(eager.length ? ["", ...eager.map(line)] : []),
      ...(lazy.length
        ? ["", "Lazy preferences. When one's condition applies, read it with read_user_preferences (ids) before you act:", "", ...lazy.map((p) => `- ${p.id}: ${p.condition}`)]
        : []),
    ].join("\n");
  }

  /** Preferences as lines for a tool result or a job's prompt. */
  lines(list: Preference[] = this.list()): string[] {
    return list.map(
      (p) =>
        `${p.id} ${weightLabel(p.weight)} ${p.load}${p.condition ? ` (when ${p.condition})` : ""}: ${p.text}${p.page ? ` [rated in "${p.page.title}"]` : ""} (${p.source})`,
    );
  }
}
