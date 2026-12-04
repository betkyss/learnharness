// Pages and folders: the list on the left of the factory. The agent writes pages (HTML panels) with the pages tools and
// sorts them into folders; people can rename, move and delete both. Stored in tsf.sqlite; a page's version bumps when its
// title or html changes, and every change goes out on the stream.
import type { DatabaseSync } from "node:sqlite";
import { slug, type Folder, type Page, type PageMeta, type PageTree } from "@tsf/shared";
import type { Bus } from "./bus.ts";

export class PageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageError";
  }
}

const MAX_HTML = 400_000;
const MAX_PAGES = 24;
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

const pageMeta = (r: PageRow): PageMeta => ({
  id: r.id,
  title: r.title,
  folder: r.folder ?? null,
  position: r.position,
  version: r.version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  by: r.by,
});
const fullPage = (r: PageRow): Page => ({ ...pageMeta(r), html: r.html });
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
  private readonly db: DatabaseSync;
  private readonly bus: Bus;

  constructor(db: DatabaseSync, bus: Bus) {
    this.db = db;
    this.bus = bus;
  }

  tree(): PageTree {
    return { folders: this.folders(), pages: this.pages() };
  }

  pages(): PageMeta[] {
    return (this.db.prepare("SELECT * FROM pages ORDER BY position, created_at").all() as unknown as PageRow[]).map(pageMeta);
  }

  folders(): Folder[] {
    return (this.db.prepare("SELECT * FROM folders ORDER BY position, created_at").all() as unknown as FolderRow[]).map(folderOf);
  }

  get(id: string): Page | undefined {
    const row = this.db.prepare("SELECT * FROM pages WHERE id = ?").get(id) as PageRow | undefined;
    return row ? fullPage(row) : undefined;
  }

  folder(id: string): Folder | undefined {
    const row = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(id) as FolderRow | undefined;
    return row ? folderOf(row) : undefined;
  }

  // ---------------------------------------------------------------- pages

  create(input: { id?: string; title: string; html: string; folder?: string | null }, by: Page["by"]): Page {
    const title = input.title?.trim();
    if (!title) throw new PageError("A page needs a title.");
    const id = this.newId(input.id ?? title);
    if (this.pages().length >= MAX_PAGES) throw new PageError(`The factory holds at most ${MAX_PAGES} pages. Delete one first.`);
    this.checkHtml(input.html);
    const directory = this.parent(input.folder);
    const ts = Date.now();
    this.db
      .prepare("INSERT INTO pages (id, title, html, folder, version, position, created_at, updated_at, by) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)")
      .run(id, title.slice(0, 60), input.html, directory, this.nextPosition("pages", "folder", directory), ts, ts, by);
    const page = this.get(id)!;
    this.bus.emit({ type: "page", page });
    this.bus.changed();
    return page;
  }

  update(
    id: string,
    change: { title?: string; html?: string; edits?: { find: string; replace: string }[]; folder?: string | null; position?: number },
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
    if (html !== page.html || title !== page.title)
      this.db
        .prepare("UPDATE pages SET title = ?, html = ?, version = version + 1, updated_at = ?, by = ? WHERE id = ?")
        .run(title, html, Date.now(), by, id);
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
    const id = this.newId(input.id ?? title);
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

  private newId(from: string): string {
    const id = slug(from);
    if (!id) throw new PageError("An id must contain letters or digits.");
    if (this.get(id) || this.folder(id)) throw new PageError(`"${id}" is already taken. Update it, or pick another id.`);
    return id;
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
