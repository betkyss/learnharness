// Pages and folders: the list on the left of the factory. The agent writes pages (HTML panels) with the pages tools and
// sorts them into folders; people can rename, move and delete both. Stored in tsf.sqlite; a page's version bumps when its
// title or html changes, and every change goes out on the stream.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { slug, type Folder, type Page, type PageComponent, type PageMeta, type PageTree } from "@tsf/shared";
import type { Bus } from "./bus.ts";

export class PageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageError";
  }
}

const MAX_HTML = 400_000;
// A running factory's list grows by itself (a report a day), so the cap is generous; the list scrolls.
const MAX_PAGES = 200;
const MAX_FOLDERS = 24;

interface PageRow {
  id: string;
  title: string;
  html: string;
  folder: string | null;
  version: number;
  position: number;
  created_at: number;
  updated_at: number;
  by: "agent" | "user";
  tag: string | null;
  headline: string | null;
  origin_run: number | null;
  origin_job_run: number | null;
}

/** Who wrote a page last: the run (its input entry id, as in traces) and the job run that asked for it. */
export interface PageOrigin {
  runId: number;
  jobRunId?: number;
}

interface FolderRow {
  id: string;
  title: string;
  parent: string | null;
  position: number;
  created_at: number;
  updated_at: number;
  by: "agent" | "user";
}


const folderOf = (r: FolderRow): Folder => ({
  id: r.id,
  title: r.title,
  parent: r.parent ?? null,
  position: r.position,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  by: r.by,
});

export class PageStore {
  private owner?: string;
  private readonly db: DatabaseSync;
  private readonly bus: Bus;
  /** What a run cost, set by the factory once traces and jobs exist: a job run's total, else the run's own cost. */
  costOf: (origin: PageOrigin) => number = () => 0;

  constructor(db: DatabaseSync, bus: Bus, owner?: string) {
    this.owner = owner;
    this.db = db;
    this.bus = bus;
  }

  private visible(folder: string | null) {
    return !this.owner || (folder === "learning-friction") === (this.owner === "analyst");
  }

  private meta(r: PageRow): PageMeta {
    const origin = r.origin_run === null ? undefined : { runId: r.origin_run, ...(r.origin_job_run !== null ? { jobRunId: r.origin_job_run } : {}) };
    return {
      id: r.id,
      title: r.title,
      folder: r.folder ?? null,
      position: r.position,
      version: r.version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      by: r.by,
      ...(r.tag ? { tag: r.tag } : {}),
      ...(r.headline ? { headline: r.headline } : {}),
      ...(origin ? { made: { ...origin, cost: this.costOf(origin) } } : {}),
    };
  }

  tree(): PageTree {
    return { folders: this.folders(), pages: this.pages() };
  }

  pages(): PageMeta[] {
    return (this.db.prepare("SELECT * FROM pages ORDER BY position, created_at").all() as unknown as PageRow[]).filter(r => this.visible(r.folder)).map((r) => this.meta(r));
  }

  folders(): Folder[] {
    return (this.db.prepare("SELECT * FROM folders ORDER BY position, created_at").all() as unknown as FolderRow[]).filter(r => this.visible(r.id)).map(folderOf);
  }

  get(id: string): Page | undefined {
    const row = this.db.prepare("SELECT * FROM pages WHERE id = ?").get(id) as PageRow | undefined;
    return row && this.visible(row.folder) ? { ...this.meta(row), html: row.html } : undefined;
  }

  folder(id: string): Folder | undefined {
    const row = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id) as FolderRow | undefined;
    return row && this.visible(row.id) ? folderOf(row) : undefined;
  }

  // ---------------------------------------------------------------- pages

  create(
    input: { id?: string; title: string; html: string; folder?: string | null; tag?: string; headline?: string; origin?: PageOrigin },
    by: Page["by"],
  ): Page {
    const title = input.title?.trim();
    if (!title) throw new PageError("A page needs a title.");
    const id = this.newId(input.id ?? title, !!input.id);
    if (this.pages().length >= MAX_PAGES) throw new PageError(`The factory holds at most ${MAX_PAGES} pages. Delete one first.`);
    this.checkHtml(input.html);
    const directory = this.parent(input.folder);
    const ts = Date.now();
    this.db
      .prepare(
        "INSERT INTO pages (id, title, html, folder, version, position, created_at, updated_at, by, tag, headline, origin_run, origin_job_run) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        title.slice(0, 60),
        input.html,
        directory,
        this.nextPosition("pages", "folder", directory),
        ts,
        ts,
        by,
        clean(input.tag, 16),
        clean(input.headline, 200),
        input.origin?.runId ?? null,
        input.origin?.jobRunId ?? null,
      );
    const page = this.get(id)!;
    this.bus.emit({ type: "page", page });
    this.bus.changed();
    return page;
  }

  update(
    id: string,
    change: {
      title?: string;
      html?: string;
      edits?: { find: string; replace: string }[];
      folder?: string | null;
      position?: number;
      tag?: string;
      headline?: string;
      origin?: PageOrigin;
    },
    by: Page["by"],
  ): Page {
    const page = this.get(id);
    if (!page) throw new PageError(`No page "${id}". Pages: ${this.pages().map((p) => p.id).join(", ") || "none"}.`);
    let html = change.html ?? page.html;
    for (const edit of change.edits ?? []) {
      const count = html.split(edit.find).length - 1;
      if (count !== 1)
        throw new PageError(`Edit text must match exactly once; "${edit.find.slice(0, 60)}" matches ${count} times. Read the page's html and use a longer, unique find.`);
      html = html.replace(edit.find, () => edit.replace);
    }
    this.checkHtml(html);
    const title = change.title?.trim() ? change.title.trim().slice(0, 60) : page.title;
    if (change.folder !== undefined || change.position !== undefined)
      this.place("pages", "folder", id, change.folder === undefined ? page.folder : this.parent(change.folder), change.position);
    const tag = change.tag === undefined ? (page.tag ?? null) : clean(change.tag, 16);
    const headline = change.headline === undefined ? (page.headline ?? null) : clean(change.headline, 200);
    if (html !== page.html || title !== page.title || tag !== (page.tag ?? null) || headline !== (page.headline ?? null)) {
      const origin = html !== page.html && change.origin ? change.origin : page.made;
      this.db
        .prepare("UPDATE pages SET title = ?, html = ?, tag = ?, headline = ?, origin_run = ?, origin_job_run = ?, version = version + 1, updated_at = ?, by = ? WHERE id = ?")
        .run(title, html, tag, headline, origin?.runId ?? null, origin?.jobRunId ?? null, Date.now(), by, id);
    }
    const next = this.get(id)!;
    if (next.version !== page.version) this.bus.emit({ type: "page", page: next });
    this.bus.changed();
    return next;
  }

  delete(id: string): void {
    if (!this.get(id)) throw new PageError(`No page "${id}".`);
    this.db.prepare("DELETE FROM pages WHERE id = ?").run(id);
    this.bus.emit({ type: "page.deleted", id });
    this.bus.changed();
  }

  // ---------------------------------------------------------------- folders

  createFolder(input: { id?: string; title: string; parent?: string | null }, by: Folder["by"]): Folder {
    const title = input.title?.trim();
    if (!title) throw new PageError("A folder needs a title.");
    // Two folders of one name confuse the tree: a taken folder id is always an error.
    const id = this.newId(input.id ?? title, true);
    if (this.folders().length >= MAX_FOLDERS) throw new PageError(`The factory holds at most ${MAX_FOLDERS} folders. Delete one first.`);
    const parent = this.parent(input.parent);
    const ts = Date.now();
    this.db
      .prepare("INSERT INTO folders (id, title, parent, position, created_at, updated_at, by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, title.slice(0, 60), parent, this.nextPosition("folders", "parent", parent), ts, ts, by);
    this.bus.changed();
    return this.folder(id)!;
  }

  updateFolder(id: string, change: { title?: string; parent?: string | null; position?: number }, by: Folder["by"]): Folder {
    const folder = this.folder(id);
    if (!folder) throw new PageError(`No folder "${id}". Folders: ${this.folders().map((f) => f.id).join(", ") || "none"}.`);
    if (change.parent !== undefined || change.position !== undefined) {
      const parent = change.parent === undefined ? folder.parent : this.parent(change.parent);
      if (parent && this.inside(id).folders.includes(parent)) throw new PageError(`A folder cannot move inside itself.`);
      this.place("folders", "parent", id, parent, change.position);
    }
    const title = change.title?.trim() ? change.title.trim().slice(0, 60) : folder.title;
    if (title !== folder.title) this.db.prepare("UPDATE folders SET title = ?, updated_at = ?, by = ? WHERE id = ?").run(title, Date.now(), by, id);
    this.bus.changed();
    return this.folder(id)!;
  }

  /** Deletes the folder and everything inside it. Returns what was removed. */
  deleteFolder(id: string): { folders: string[]; pages: string[] } {
    if (!this.folder(id)) throw new PageError(`No folder "${id}".`);
    const removed = this.inside(id);
    for (const page of removed.pages) {
      this.db.prepare("DELETE FROM pages WHERE id = ?").run(page);
      this.bus.emit({ type: "page.deleted", id: page });
    }
    for (const directory of removed.folders) this.db.prepare("DELETE FROM folders WHERE id = ?").run(directory);
    this.bus.changed();
    return removed;
  }

  // ---------------------------------------------------------------- helpers

  /** The folder and every folder and page inside it, at any depth. */
  private inside(id: string): { folders: string[]; pages: string[] } {
    const all = this.folders();
    const folders = [id];
    for (let i = 0; i < folders.length; i++) for (const f of all) if (f.parent === folders[i]) folders.push(f.id);
    const pages = this.pages().filter((p) => p.folder && folders.includes(p.folder)).map((p) => p.id);
    return { folders, pages };
  }

  /** A folder id from the caller: null or "" is the top of the list. */
  private parent(id: string | null | undefined): string | null {
    if (!id) return null;
    if (!this.folder(id)) throw new PageError(`No folder "${id}". Folders: ${this.folders().map((f) => f.id).join(", ") || "none"}.`);
    return id;
  }

  /** An id from a title gets a number when taken ("daily-report-2"), so a list can hold many pages of one title. An id
   * someone names is theirs to pick: taken is an error. */
  private newId(from: string, named = false): string {
    const id = slug(from);
    if (!id) throw new PageError("An id must contain letters or digits.");
    const taken = (x: string) => !!(this.get(x) || this.folder(x));
    if (!taken(id)) return id;
    if (named) throw new PageError(`"${id}" is already taken. Update it, or pick another id.`);
    for (let n = 2; ; n++) if (!taken(`${id}-${n}`)) return `${id}-${n}`;
  }

  private nextPosition(table: "pages" | "folders", column: "folder" | "parent", parent: string | null): number {
    const row = this.db.prepare(`SELECT MAX(position) p FROM ${table} WHERE ${column} IS ?`).get(parent) as { p: number | null };
    return (row.p ?? -1) + 1;
  }

  /** Put an item into a parent at a position (default: the end) and renumber its new siblings. */
  private place(table: "pages" | "folders", column: "folder" | "parent", id: string, parent: string | null, position?: number) {
    const rows = this.db.prepare(`SELECT id FROM ${table} WHERE ${column} IS ? AND id != ? ORDER BY position, created_at`).all(parent, id) as { id: string }[];
    const ids = rows.map((r) => r.id);
    ids.splice(Math.max(0, Math.min(position ?? ids.length, ids.length)), 0, id);
    this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(parent, id);
    const stmt = this.db.prepare(`UPDATE ${table} SET position = ? WHERE id = ?`);
    ids.forEach((v, i) => stmt.run(i, v));
  }

  private checkHtml(html: string) {
    if (typeof html !== "string" || !html.trim()) throw new PageError("A page needs html: the body of the panel.");
    if (html.length > MAX_HTML) throw new PageError(`Page html is ${html.length} characters; the limit is ${MAX_HTML}. Show less, or split it into two pages.`);
  }
}

const clean = (text: string | undefined, max: number): string | null => {
  const val = text?.replace(/\s+/g, " ").trim();
  return val ? val.slice(0, max) : null;
};

// ---------------------------------------------------------------- components

interface ComponentRow {
  name: string;
  description: string;
  html: string;
  by: string;
  created_at: number;
  updated_at: number;
}

const MAX_COMPONENTS = 60;

/**
 * The component stash: page-kit snippets the agent reuses, so a new page starts from proven parts instead of a blank
 * file. Built-in ones ship as files in harness_engineering/pages/components/ (the first line is an HTML comment with the
 * description); the agent stashes its own in tsf.sqlite, and a stashed one with a built-in's name takes its place.
 */
export class ComponentStore {
  private readonly db: DatabaseSync;
  private readonly dir: string;
  private readonly bus: Bus;

  constructor(db: DatabaseSync, dir: string, bus: Bus) {
    this.db = db;
    this.dir = dir;
    this.bus = bus;
  }

  private builtIns(): PageComponent[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".html"))
      .sort()
      .map((f) => {
        const text = readFileSync(join(this.dir, f), "utf8");
        const description = text.match(/^\s*<!--\s*([\s\S]*?)\s*-->/)?.[1] ?? "";
        return { name: basename(f, ".html"), description, html: text.replace(/^\s*<!--[\s\S]*?-->\s*/, ""), builtIn: true, updatedAt: 0 };
      });
  }

  list(): PageComponent[] {
    const stashed = (this.db.prepare("SELECT * FROM components ORDER BY name").all() as unknown as ComponentRow[]).map(
      (r): PageComponent => ({ name: r.name, description: r.description, html: r.html, builtIn: false, updatedAt: r.updated_at }),
    );
    const names = new Set(stashed.map((c) => c.name));
    return [...this.builtIns().filter((c) => !names.has(c.name)), ...stashed];
  }

  get(name: string): PageComponent | undefined {
    return this.list().find((c) => c.name === name);
  }

  save(input: { name: string; description: string; html: string }, by: "agent" | "user"): PageComponent {
    const name = slug(input.name ?? "");
    if (!name) throw new PageError("A component needs a name, in kebab-case.");
    const description = input.description?.replace(/\s+/g, " ").trim();
    if (!description) throw new PageError("A component needs a one-line description: what it shows and when to use it.");
    if (!input.html?.trim()) throw new PageError("A component needs html.");
    if (input.html.length > 40_000) throw new PageError("A component is a part of a page: keep it under 40,000 characters.");
    if (/\{\{/.test(input.html)) throw new PageError("Write slots as [[name]], not {{name}}: double braces are prompt variables.");
    const exists = this.db.prepare("SELECT 1 FROM components WHERE name = ?").get(name);
    if (!exists && (this.db.prepare("SELECT COUNT(*) n FROM components").get() as { n: number }).n >= MAX_COMPONENTS)
      throw new PageError(`The stash holds at most ${MAX_COMPONENTS} components. Delete one first.`);
    const ts = Date.now();
    this.db
      .prepare(
        "INSERT INTO components (name, description, html, by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET description = excluded.description, html = excluded.html, by = excluded.by, updated_at = excluded.updated_at",
      )
      .run(name, description.slice(0, 200), input.html, by, ts, ts);
    this.bus.changed();
    return this.get(name)!;
  }

  delete(name: string): void {
    const row = this.db.prepare("SELECT 1 FROM components WHERE name = ?").get(name);
    if (!row) {
      if (this.builtIns().some((c) => c.name === name)) throw new PageError(`"${name}" is built in; save one with the same name to replace it.`);
      throw new PageError(`No component "${name}".`);
    }
    this.db.prepare("DELETE FROM components WHERE name = ?").run(name);
    this.bus.changed();
  }
}
