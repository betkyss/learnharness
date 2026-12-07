// One factory process owns the data directory. Serialize all read-modify-writes
// to the same file, including calls through separate store instances.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const writes = new Map<string, Promise<unknown>>();
type Options = { signal?: AbortSignal };

export class ProviderStore<T> {
  readonly file: string;
  constructor(file: string) {
    this.file = resolve(file);
  }

  protected entries(options?: Options): Record<string, T> {
    options?.signal?.throwIfAborted();
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    const entries = JSON.parse(raw);
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error(`Invalid provider store: ${this.file}`);
    return entries;
  }

  async read(id: string, options?: Options): Promise<T | undefined> {
    return this.entries(options)[id];
  }

  protected async update(id: string, fn: (current?: T) => Promise<T | null | undefined>, options?: Options): Promise<T | undefined> {
    const previous = writes.get(this.file);
    const task = (async () => {
      await previous?.catch(() => {});
      const entries = this.entries(options);
      const current = entries[id];
      const next = await fn(current);
      options?.signal?.throwIfAborted();
      if (next === undefined) return current;
      if (next === null && current === undefined) return;
      if (next === null) delete entries[id];
      else entries[id] = next;
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(entries, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        renameSync(tmp, this.file);
      } finally {
        rmSync(tmp, { force: true });
      }
      return next ?? undefined;
    })();
    writes.set(this.file, task);
    try {
      return await task;
    } finally {
      if (writes.get(this.file) === task) writes.delete(this.file);
    }
  }

  async delete(id: string, options?: Options): Promise<void> {
    await this.update(id, async () => null, options);
  }
}
