// Cron: scheduled prompts. Each job is a schedule plus the user prompt the agent gets on every run. Jobs live in
// settings.json; run history lives in tsf.sqlite. A tick every 10 s sends whatever came due since the last tick, once:
// the run row is unique per (job, scheduled time) and the send carries a request id built from the same pair, so a
// restart or a retry never runs a job twice. Runs missed while the server was down are skipped, not replayed.
import type { DatabaseSync } from "node:sqlite";
import { Cron } from "croner";
import { describeCron, slug, type CronJob, type CronStatus } from "@tsf/shared";
import type { LoggerLike } from "#durable";
import type { Bus } from "./bus.ts";
import { cronError, SettingsError, validateJob, type SettingsStore } from "./settings.ts";

export type CronSender = (job: CronJob, scheduledFor: number, requestId: string) => Promise<{ submissionId: number; queued: boolean }>;

const TICK_MS = 10_000;

export class CronService {
  private readonly settings: SettingsStore;
  private readonly db: DatabaseSync;
  private readonly bus: Bus;
  private readonly log: LoggerLike;
  private send?: CronSender;
  private timer?: ReturnType<typeof setTimeout>;
  private cursor = Date.now();

  constructor(settings: SettingsStore, db: DatabaseSync, bus: Bus, log: LoggerLike) {
    this.settings = settings;
    this.db = db;
    this.bus = bus;
    this.log = log;
  }

  list(): CronStatus[] {
    return this.settings.get().cron.map((job) => {
      const error = cronError(job.schedule);
      const last = this.db.prepare("SELECT at, status, error FROM cron_runs WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(job.id) as
        | { at: number; status: "sent" | "queued" | "failed"; error: string | null }
        | undefined;
      return {
        ...job,
        description: describeCron(job.schedule),
        ...(job.enabled && !error ? { nextRun: new Cron(job.schedule, { paused: true }).nextRun()?.getTime() } : {}),
        ...(last ? { lastRun: { at: last.at, status: last.status, ...(last.error ? { error: last.error } : {}) } } : {}),
        ...(this.skips.has(job.id) ? { skipped: { ...this.skips.get(job.id)! } } : {}),
        ...(error ? { error } : {}),
      };
    });
  }

  get(id: string): CronJob | undefined {
    return this.settings.get().cron.find((j) => j.id === id);
  }

  create(input: Omit<CronJob, "id" | "enabled"> & { id?: string; enabled?: boolean }): CronJob {
    const jobs = this.settings.get().cron;
    const id = slug(input.id || input.name || "");
    if (!id) throw new SettingsError("A cron job needs a name.");
    if (jobs.some((j) => j.id === id)) throw new SettingsError(`A cron job "${id}" already exists. Update it, or pick another name.`);
    const job = validateJob({ ...input, id, enabled: input.enabled !== false });
    this.settings.setCron([...jobs, job]);
    this.log.info("cron.created", { id, schedule: job.schedule, enabled: job.enabled });
    return job;
  }

  update(id: string, change: Partial<Omit<CronJob, "id">>): CronJob {
    const jobs = this.settings.get().cron;
    const current = jobs.find((j) => j.id === id);
    if (!current) throw new SettingsError(`No cron job "${id}". Jobs: ${jobs.map((j) => j.id).join(", ") || "none"}.`);
    const job = validateJob({ ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)), id });
    this.settings.setCron(jobs.map((j) => (j.id === id ? job : j)));
    this.log.info("cron.updated", { id, enabled: job.enabled, schedule: job.schedule });
    return job;
  }

  delete(id: string): void {
    const jobs = this.settings.get().cron;
    if (!jobs.some((j) => j.id === id)) throw new SettingsError(`No cron job "${id}".`);
    this.settings.setCron(jobs.filter((j) => j.id !== id));
    this.log.info("cron.deleted", { id });
  }

  /** Run a job now, whatever its schedule says and even when it is off. */
  async run(id: string): Promise<{ submissionId: number; queued: boolean }> {
    const job = this.get(id);
    if (!job) throw new SettingsError(`No cron job "${id}".`);
    const ts = Date.now();
    return this.fire(job, ts, `cron:${id}:manual:${ts}`);
  }

  /** Asked before a scheduled job fires: a reason skips it (manual runs always go). A Running Factory uses it to fire
   * its work job only when there is work, and never on top of a run in progress (see cookbooks/init.md). */
  /** Scheduled runs the gate skipped since each job's last run that fired. In memory: a restart starts the count again. */
  private skips = new Map<string, { at: number; reason: string; count: number }>();

  private gate: (job: CronJob) => string | undefined = () => undefined;
  setGate(gate: (job: CronJob) => string | undefined): void {
    this.gate = gate;
  }

  start(send: CronSender): void {
    this.send = send;
    this.cursor = Date.now();
    const loop = () => {
      this.timer = setTimeout(() => {
        void this.tick().finally(loop);
      }, TICK_MS - (Date.now() % TICK_MS) + 50);
    };
    loop();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Fire every enabled job that came due after the last tick (the latest due time only). */
  async tick(now = Date.now()): Promise<void> {
    const since = this.cursor;
    this.cursor = now;
    for (const job of this.settings.get().cron) {
      if (!job.enabled || cronError(job.schedule)) continue;
      const cron = new Cron(job.schedule, { paused: true });
      let due: number | undefined;
      for (let at = cron.nextRun(new Date(since)), num = 0; at && at.getTime() <= now && num < 1000; at = cron.nextRun(at), num++) due = at.getTime();
      if (due === undefined) continue;
      const skip = this.gate(job);
      if (skip) {
        this.log.info("cron.skipped", { id: job.id, reason: skip });
        this.skips.set(job.id, { at: now, reason: skip, count: (this.skips.get(job.id)?.count ?? 0) + 1 });
        this.bus.changed();
        continue;
      }
      await this.fire(job, due, `cron:${job.id}:${due}`).catch(() => {});
    }
  }

  private async fire(job: CronJob, scheduledFor: number, requestId: string): Promise<{ submissionId: number; queued: boolean }> {
    if (!this.send) throw new Error("Cron is not started");
    const inserted = this.db
      .prepare("INSERT OR IGNORE INTO cron_runs (job_id, scheduled_for, at, status) VALUES (?, ?, ?, 'sent')")
      .run(job.id, scheduledFor, Date.now());
    if (!inserted.changes) {
      const row = this.db.prepare("SELECT submission_id FROM cron_runs WHERE job_id = ? AND scheduled_for = ?").get(job.id, scheduledFor) as { submission_id: number | null };
      return { submissionId: row.submission_id ?? 0, queued: false };
    }
    try {
      const res = await this.send(job, scheduledFor, requestId);
      this.skips.delete(job.id);
      this.db
        .prepare("UPDATE cron_runs SET status = ?, submission_id = ? WHERE job_id = ? AND scheduled_for = ?")
        .run(res.queued ? "queued" : "sent", res.submissionId, job.id, scheduledFor);
      this.log.info("cron.fired", { id: job.id, scheduledFor: new Date(scheduledFor).toISOString(), queued: res.queued });
      return res;
    } catch (err) {
      this.db.prepare("UPDATE cron_runs SET status = 'failed', error = ? WHERE job_id = ? AND scheduled_for = ?").run(String(err), job.id, scheduledFor);
      this.log.error("cron.failed", { id: job.id, error: String(err) });
      throw err;
    } finally {
      this.bus.changed();
    }
  }
}
