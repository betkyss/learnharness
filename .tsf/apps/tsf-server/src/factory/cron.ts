// Cron: work on a schedule, in two kinds. A cron prompt is a schedule plus the user prompt the agent gets on every run:
// quick, free form agent work. A cron job is a schedule plus a durable job (apps/tsf-server/jobs/<id>.ts): code based
// work that calls the classifier, subagents or the agent only where it needs them. Entries live in settings.json; run
// history lives in tsf.sqlite. A job file that suggests a schedule shows as a cron job, off, until someone turns it on.
// A tick every 10 s fires whatever came due since the last tick, once: the run row is unique per (entry, scheduled
// time) and the send carries a request id built from the same pair, so a restart or a retry never runs anything twice.
// Runs missed while the server was down are skipped, not replayed.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Cron } from "croner";
import { LEARNING_BUDGET, type Settings, LEARNING_JOB, LEARNING_SCHEDULE, cronKind, describeCron, slug, type CronJob, type CronStatus, type JobInfo } from "@tsf/shared";
import type { LoggerLike } from "#durable";
import type { Bus } from "./bus.ts";
import { cronError, SettingsError, validateJob, type SettingsStore } from "./settings.ts";

export type CronSender = (job: CronJob, scheduledFor: number, requestId: string) => Promise<{ submissionId: number; queued: boolean }>;
/** Starts a cron job's durable job and returns its run id. */
export type CronJobRunner = (job: CronJob, requestId: string, scheduledFor: number) => { runId: number };
/** What the cron service knows about job files. */
export interface JobCatalog {
  list(): JobInfo[];
  get(id: string): JobInfo | undefined;
}

/** What a fire did: a cron prompt's submission, or a cron job's run. */
export type CronFired = { submissionId: number; queued: boolean; jobRunId?: number };

const TICK_MS = 10_000;

// Do not carry scheduled consent over to a different delivery route or budget.
// Store only a digest in the Analyst's personal database, outside the legacy schema.
const approvalKey = "learnharness.schedule.routing";
export function learningRoute(s: Settings) {
  return createHash("sha256").update(JSON.stringify([LEARNING_BUDGET, s.providers, s.models.stack])).digest("hex");
}

export class CronService {
  private readonly settings: SettingsStore;
  private readonly db: DatabaseSync;
  private readonly bus: Bus;
  private readonly log: LoggerLike;
  private send?: CronSender;
  private runJob?: CronJobRunner;
  private jobs: JobCatalog = { list: () => [], get: () => undefined };
  private timer?: ReturnType<typeof setTimeout>;
  private cursor = Date.now();

  private owner?: string;
  private approvals?: DatabaseSync;
  private importedRoute?: string;
  constructor(settings: SettingsStore, db: DatabaseSync, bus: Bus, log: LoggerLike, owner?: string, personal?: DatabaseSync, importedRoute?: string) {
    this.approvals = owner === "analyst" ? personal : undefined;
    this.importedRoute = importedRoute;
    this.owner = owner;
    this.settings = settings;
    this.db = db;
    this.bus = bus;
    this.log = log;
  }

  /** Where job files come from (the job service). */
  setJobs(jobs: JobCatalog): void {
    this.jobs = jobs;
  }

  /** Job files that suggest a schedule and have no cron entry yet: shown as cron jobs, off. */
  private suggested(): CronJob[] {
    const entries = this.settings.get().cron;
    return this.jobs
      .list()
      .filter((j) => j.schedule && !j.error && !entries.some((e) => e.job === j.id))
      .map((j) => ({ id: entries.some((e) => e.id === j.id) ? `${j.id}-job` : j.id, name: j.name, schedule: j.schedule!, prompt: "", job: j.id, enabled: false }));
  }

  list(): CronStatus[] {
    const suggested = new Set(this.suggested().map((j) => j.id));
    return [...this.settings.get().cron, ...this.suggested()].map((job) => {
      const kind = cronKind(job);
      const info = job.job ? this.jobs.get(job.job) : undefined;
      const error =
        cronError(job.schedule) ??
        (job.job && !info ? `No job "${job.job}" in jobs/. Jobs: ${this.jobs.list().map((j) => j.id).join(", ") || "none"}.` : info?.error ? `Job ${job.job} does not load: ${info.error}` : undefined);
      const last = this.db.prepare("SELECT at, status, error, job_run_id FROM cron_runs WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(job.id) as
        | { at: number; status: "sent" | "queued" | "failed"; error: string | null; job_run_id: number | null }
        | undefined;
      return {
        ...job,
        kind,
        description: describeCron(job.schedule),
        ...(info ? { jobInfo: { name: info.name, description: info.description } } : {}),
        ...(suggested.has(job.id) ? { suggested: true } : {}),
        ...(job.enabled && !error ? { nextRun: new Cron(job.schedule, { paused: true, ...(job.job === LEARNING_JOB ? { timezone: "Europe/Moscow" } : {}) }).nextRun()?.getTime() } : {}),
        ...(last ? { lastRun: { at: last.at, status: last.status, ...(last.error ? { error: last.error } : {}), ...(last.job_run_id ? { jobRunId: last.job_run_id } : {}) } } : {}),
        ...(this.skips.has(job.id) ? { skipped: { ...this.skips.get(job.id)! } } : {}),
        ...(error ? { error } : {}),
      };
    });
  }

  get(id: string): CronJob | undefined {
    return this.settings.get().cron.find((j) => j.id === id) ?? this.suggested().find((j) => j.id === id);
  }

  // Human permission belongs to this schedule only. Manual runs are authorized by the person starting them.
  private checkLearning(job: CronJob, consent: boolean, current?: CronJob) {
    if (this.owner === "analyst" && (job.job !== LEARNING_JOB || job.id !== LEARNING_JOB))
      throw new SettingsError("Analyst owns only the learning schedule.");
    if (this.owner === "developer" && (job.job === LEARNING_JOB || job.id === LEARNING_JOB))
      throw new SettingsError("Use Analyst for the learning schedule.");
    if (job.job !== LEARNING_JOB || !job.enabled) return;
    if (this.settings.get().cron.some(c => c.enabled && c.job === LEARNING_JOB && c.id !== job.id))
      throw new SettingsError("Ежедневный анализ уже включён в Cron.");
    if (job.schedule !== LEARNING_SCHEDULE) throw new SettingsError("Для отчётов LearnHarness выбери 08:00 ежедневно.");
    if (current?.enabled && current.job === job.job && current.schedule === job.schedule && this.learningAllowed(job)) return;
    if (!consent) throw new SettingsError("Включи анализ в настройках Cron и подтверди передачу диалогов и бюджет.");
  }

  learningAllowed(job: CronJob) {
    if (!this.db.prepare("SELECT 1 FROM learning_schedules WHERE id = ? AND schedule = ?").get(job.id, job.schedule)) return false;
    if (this.owner !== "analyst") return true;
    const saved = this.approvals?.prepare("SELECT value FROM meta WHERE key = ?").get(approvalKey)?.value;
    return (saved ?? this.importedRoute) === learningRoute(this.settings.get());
  }

  private saveLearning(job: CronJob) {
    if (job.job === LEARNING_JOB && job.enabled) {
      this.approvals?.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)").run(approvalKey, learningRoute(this.settings.get()));
      this.db.prepare("INSERT OR IGNORE INTO learning_schedules VALUES (?, ?, ?)").run(job.id, job.schedule, Date.now());
    } else this.db.prepare("DELETE FROM learning_schedules WHERE id = ?").run(job.id);
  }

  create(input: Omit<CronJob, "id" | "enabled" | "prompt"> & { id?: string; enabled?: boolean; prompt?: string }, consent = false): CronJob {
    const jobs = this.settings.get().cron;
    const id = slug(input.id || input.name || "");
    if (!id) throw new SettingsError("A cron entry needs a name.");
    if (jobs.some((j) => j.id === id)) throw new SettingsError(`A cron entry "${id}" already exists. Update it, or pick another name.`);
    if (input.job && !this.jobs.get(input.job))
      throw new SettingsError(`No job "${input.job}" in jobs/. Jobs: ${this.jobs.list().map((j) => j.id).join(", ") || "none"}.`);
    const job = validateJob({ ...input, prompt: input.prompt ?? "", id, enabled: input.enabled !== false });
    this.checkLearning(job, consent);
    this.settings.setCron([...jobs, job]);
    this.saveLearning(job);
    this.log.info("cron.created", { id, schedule: job.schedule, enabled: job.enabled });
    return job;
  }

  update(id: string, change: Partial<Omit<CronJob, "id">>, consent = false): CronJob {
    const jobs = this.settings.get().cron;
    const suggestion = this.suggested().find((j) => j.id === id);
    const current = jobs.find((j) => j.id === id) ?? suggestion;
    if (!current) throw new SettingsError(`No cron entry "${id}". Entries: ${this.list().map((j) => j.id).join(", ") || "none"}.`);
    const job = validateJob({ ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)), id });
    this.checkLearning(job, consent, current);
    // A job file's suggestion lands in settings.json the first time anyone changes it.
    this.settings.setCron(suggestion ? [...jobs, job] : jobs.map((j) => (j.id === id ? job : j)));
    this.saveLearning(job);
    this.log.info("cron.updated", { id, enabled: job.enabled, schedule: job.schedule });
    return job;
  }

  delete(id: string): void {
    const jobs = this.settings.get().cron;
    if (this.suggested().some((j) => j.id === id)) throw new SettingsError(`"${id}" is the schedule its job file suggests; it is off and nothing to delete. Remove schedule from the job file to hide it.`);
    if (!jobs.some((j) => j.id === id)) throw new SettingsError(`No cron entry "${id}".`);
    this.settings.setCron(jobs.filter((j) => j.id !== id));
    this.db.prepare("DELETE FROM learning_schedules WHERE id = ?").run(id);
    this.log.info("cron.deleted", { id });
  }

  /** Run an entry now, whatever its schedule says and even when it is off. */
  async run(id: string): Promise<CronFired> {
    const job = this.get(id);
    if (!job) throw new SettingsError(`No cron entry "${id}".`);
    const now = Date.now();
    return this.fire(job, now, `cron:${id}:manual:${now}`);
  }

  /** Asked before a scheduled job fires: a reason skips it (manual runs always go). A Running Factory uses it to fire
   * its work job only when there is work, and never on top of a run in progress (see cookbooks/init.md). */
  /** Scheduled runs the gate skipped since each job's last run that fired. In memory: a restart starts the count again. */
  private skips = new Map<string, { at: number; reason: string; count: number }>();

  private gate: (job: CronJob) => string | undefined = () => undefined;
  setGate(gate: (job: CronJob) => string | undefined): void {
    this.gate = gate;
  }

  start(send: CronSender, runJob?: CronJobRunner, automatic = true): void {
    this.send = send;
    this.runJob = runJob;
    if (!automatic) return;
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
      if (this.owner === "analyst" && (job.job !== LEARNING_JOB || job.id !== LEARNING_JOB)) continue;
      if (this.owner === "developer" && (job.job === LEARNING_JOB || job.id === LEARNING_JOB)) continue;
      const cron = new Cron(job.schedule, { paused: true, ...(job.job === LEARNING_JOB ? { timezone: "Europe/Moscow" } : {}) });
      let due: number | undefined;
      for (let at = cron.nextRun(new Date(since)), n = 0; at && at.getTime() <= now && n < 1000; at = cron.nextRun(at), n++) due = at.getTime();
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

  private async fire(job: CronJob, scheduledFor: number, requestId: string): Promise<CronFired> {
    if (!this.send) throw new Error("Cron is not started");
    const inserted = this.db
      .prepare("INSERT OR IGNORE INTO cron_runs (job_id, scheduled_for, at, status) VALUES (?, ?, ?, 'sent')")
      .run(job.id, scheduledFor, Date.now());
    if (!inserted.changes) {
      const row = this.db.prepare("SELECT submission_id, job_run_id FROM cron_runs WHERE job_id = ? AND scheduled_for = ?").get(job.id, scheduledFor) as {
        submission_id: number | null;
        job_run_id: number | null;
      };
      return { submissionId: row.submission_id ?? 0, queued: false, ...(row.job_run_id ? { jobRunId: row.job_run_id } : {}) };
    }
    try {
      if (job.job) {
        if (!this.runJob) throw new Error("Cron jobs need the job service");
        const { runId } = this.runJob(job, requestId, scheduledFor);
        this.skips.delete(job.id);
        this.db.prepare("UPDATE cron_runs SET status = 'sent', job_run_id = ? WHERE job_id = ? AND scheduled_for = ?").run(runId, job.id, scheduledFor);
        this.log.info("cron.fired", { id: job.id, job: job.job, runId, scheduledFor: new Date(scheduledFor).toISOString() });
        return { submissionId: 0, queued: false, jobRunId: runId };
      }
      const result = await this.send(job, scheduledFor, requestId);
      this.skips.delete(job.id);
      this.db
        .prepare("UPDATE cron_runs SET status = ?, submission_id = ? WHERE job_id = ? AND scheduled_for = ?")
        .run(result.queued ? "queued" : "sent", result.submissionId, job.id, scheduledFor);
      this.log.info("cron.fired", { id: job.id, scheduledFor: new Date(scheduledFor).toISOString(), queued: result.queued });
      return result;
    } catch (error) {
      this.db.prepare("UPDATE cron_runs SET status = 'failed', error = ? WHERE job_id = ? AND scheduled_for = ?").run(String(error), job.id, scheduledFor);
      this.log.error("cron.failed", { id: job.id, error: String(error) });
      throw error;
    } finally {
      this.bus.changed();
    }
  }
}
