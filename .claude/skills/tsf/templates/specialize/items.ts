// tsf-server/src/factory/items.ts: the factory's list, stored in tsf.sqlite. Every change goes out on the stream: the
// whole item as an `item` frame for whoever has it open, and a fresh state frame for the list.
//
// Its table is a new entry at the END of MIGRATIONS in src/factory/db.ts. Never edit an entry that has shipped: a
// factory that already ran it will not run it again.
//
//   `CREATE TABLE items (
//      id TEXT PRIMARY KEY,
//      title TEXT NOT NULL,
//      notes TEXT NOT NULL DEFAULT '',
//      status TEXT NOT NULL,
//      position INTEGER NOT NULL,
//      created_at INTEGER NOT NULL,
//      updated_at INTEGER NOT NULL
//    );`,
import type { DatabaseSync } from "node:sqlite";
import { ITEM_STATUSES, slug, type Item, type ItemMeta, type ItemStatus } from "@tsf/shared";
import type { Bus } from "./bus.ts";

/** A mistake the caller can fix. Its name goes in CALLER_ERRORS (src/http/errors.ts), or the API answers 500. */
export class ItemError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ItemError";
  }
}

interface ItemRow {
  id: string;
  title: string;
  notes: string;
  status: ItemStatus;
  position: number;
  created_at: number;
  updated_at: number;
}

const metaOf = (r: ItemRow): ItemMeta => ({ id: r.id, title: r.title, status: r.status, position: r.position, createdAt: r.created_at, updatedAt: r.updated_at });

export class ItemStore {
  // Plain fields set in the constructor: erasableSyntaxOnly rules out parameter properties and enums.
  private readonly db: DatabaseSync;
  private readonly bus: Bus;

  constructor(db: DatabaseSync, bus: Bus) {
    this.db = db;
    this.bus = bus;
  }

  list(): ItemMeta[] {
    return (this.db.prepare("SELECT * FROM items ORDER BY position, created_at").all() as unknown as ItemRow[]).map(metaOf);
  }

  get(id: string): Item | undefined {
    const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id) as ItemRow | undefined;
    return row && { ...metaOf(row), notes: row.notes };
  }

  create(input: { title: string; notes?: string }): Item {
    const title = input.title?.trim();
    if (!title) throw new ItemError("An item needs a title.");
    const id = slug(title);
    if (!id || this.get(id)) throw new ItemError(`Pick another title: "${id}" is taken.`);
    const now = Date.now();
    const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number };
    this.db
      .prepare("INSERT INTO items (id, title, notes, status, position, created_at, updated_at) VALUES (?, ?, ?, 'new', ?, ?, ?)")
      .run(id, title.slice(0, 80), input.notes ?? "", n, now, now);
    return this.changed(id);
  }

  move(id: string, status: string): Item {
    if (!this.get(id)) throw new ItemError(`No item ${id}.`);
    if (!(ITEM_STATUSES as readonly string[]).includes(status)) throw new ItemError(`status must be one of ${ITEM_STATUSES.join(", ")}.`);
    this.db.prepare("UPDATE items SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), id);
    return this.changed(id);
  }

  /** Work for the agent: what a cron gate checks before it wakes the agent. */
  actionable(): ItemMeta[] {
    return this.list().filter((i) => i.status !== "done");
  }

  private changed(id: string): Item {
    const item = this.get(id)!;
    this.bus.emit({ type: "item", item });
    this.bus.changed();
    return item;
  }
}
