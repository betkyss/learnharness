// The job service: finds job files in apps/tsf-server/jobs/, runs them, and keeps every run and step in tsf.sqlite.
// A run starts at once and returns its id; the agent, the CLI and the UI read its status and result any time after.
// Each step's result is saved as it finishes, so a run the server was in the middle of continues after a restart, and
// a finished step is never paid for twice. Files reload when they change, so the in-loop agent can write a new job and
// it shows up without a restart.
import { execSync } from "node:child_process";
import { existsSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { LEARNING_JOB, clip, plainText, type JobInfo, type JobRunInfo, type JobRunStatus, type JobStep, type JobStepKind, type JobTrigger, type SubagentInfo } from "@tsf/shared";
import { loadPrompt, nestHeadings } from "#durable";
import type { ClassifierQuestion, ClassifierResult } from "#classifier";
import { isJobDefinition, type JobContext, type JobDefinition, type JobResult } from "#jobs";
import { cronError } from "./settings.ts";
import type { FactoryDeps } from "./deps.ts";

export class JobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobError";
  }
}

export class JobStopped extends Error {
  constructor(message = "Stopped.") {
    super(message);
    this.name = "JobStopped";
  }
}

interface RunRow {
  id: number;
  job_id: string;
  job_name: string;
  trigger: JobTrigger;
  request: string | null;
  status: JobRunStatus;
  started_at: number;
  ended_at: number | null;
  input: string | null;
  result: string | null;
  summary: string | null;
  error: string | null;
  notify: number;
}

interface StepRow {
  run_id: number;
  key: string;
  kind: JobStepKind;
  status: "running" | "done" | "failed";
  started_at: number;
  ended_at: number | null;
  note: string | null;
  cost: number;
  value: string | null;
  subagent_id: string | null;
}

const KEY = /^[a-z0-9][a-z0-9:._-]{0,79}$/i;
const parse = (text: string | null) => (text === null ? undefined : (JSON.parse(text) as unknown));

/** The default directory: apps/tsf-server/jobs/. */
export const jobsDir = (appDir: string) => join(appDir, "jobs");

export class JobService {
  private readonly deps: () => FactoryDeps;
  private readonly db: DatabaseSync;
  private readonly dir: string;
  private jobs = new Map<string, { info: JobInfo; definition?: JobDefinition }>();
  private running = new Map<number, AbortController>();
  private waiters = new Map<number, (() => void)[]>();
  private watcher?: FSWatcher;
  private report?: (run: JobRunInfo) => Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(deps: () => FactoryDeps, db: DatabaseSync, dir: string) {
    this.deps = deps;
    this.db = db;
    this.dir = dir;
  }

  private owns(job: string) {
    const member = this.deps().member.id;
    if (member === "analyst") return job === LEARNING_JOB;
    if (member === "developer") return job !== LEARNING_JOB;
    return true;
  }

  private scope() {
    const member = this.deps().member.id;
    if (member === "analyst") return `job_id = '${LEARNING_JOB}'`;
    if (member === "developer") return `job_id <> '${LEARNING_JOB}'`;
    return "1";
  }

  /** How a finished run that asked to notify reaches the factory agent. */
  onReport(report: (run: JobRunInfo) => Promise<void>): void {
    this.report = report;
  }

  // ---------------------------------------------------------------- the job files

  /** Load every job file. A file that fails to load is listed with its error. */
  async discover(): Promise<void> {
    const next = new Map<string, { info: JobInfo; definition?: JobDefinition }>();
    const files = existsSync(this.dir) ? readdirSync(this.dir).filter((f) => f.endsWith(".ts") && !f.startsWith("_") && !f.endsWith(".test.ts")).sort() : [];
    const tsfDir = this.deps().config.paths.tsfDir;
    for (const file of files) {
      const filePath = join(this.dir, file);
      const id = basename(file, ".ts");
      if (!this.owns(id)) continue;
      const base = { id, name: id, description: "", file: relative(tsfDir, filePath) };
      try {
        if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw new Error("A job file name must be kebab-case: lowercase letters, digits and dashes.");
        const mod = (await import(`${pathToFileURL(filePath).href}?v=${statSync(filePath).mtimeMs}`)) as { default?: unknown };
        if (!isJobDefinition(mod.default)) throw new Error("The file must default-export defineJob({ name, description, run }) from #jobs.");
        const def = mod.default;
        const problem = def.schedule ? cronError(def.schedule) : undefined;
        next.set(id, {
          info: { ...base, name: def.name?.trim() || id, description: def.description?.trim() ?? "", ...(def.schedule && !problem ? { schedule: def.schedule.trim() } : {}), ...(problem ? { error: problem } : {}) },
          definition: def,
        });
      } catch (e) {
        next.set(id, { info: { ...base, error: (e as Error).message } });
        this.deps().log.warn("job.load_failed", { file, error: String(e) });
      }
    }
    this.jobs = next;
    this.deps().bus.changed();
  }

  /** Reload the job files when one is added, changed or removed. */
  watch(): void {
    if (!existsSync(this.dir)) return;
    this.watcher = watch(this.dir, () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.discover(), 300);
    });
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map((j) => j.info);
  }

  get(id: string): JobInfo | undefined {
    return this.jobs.get(id)?.info;
  }

  // ---------------------------------------------------------------- runs

  private runInfo(row: RunRow): JobRunInfo {
    const steps = (this.db.prepare("SELECT key, kind, status, started_at, ended_at, note, cost, subagent_id FROM job_steps WHERE run_id = ? ORDER BY started_at, key").all(row.id) as unknown as StepRow[]).map(
      (s): JobStep => ({
        key: s.key,
        kind: s.kind,
        status: s.status,
        startedAt: s.started_at,
        ...(s.ended_at ? { endedAt: s.ended_at } : {}),
        ...(s.note ? { note: s.note } : {}),
        cost: s.cost,
        ...(s.subagent_id ? { subagentId: s.subagent_id } : {}),
      }),
    );
    return {
      id: row.id,
      traceMember: this.deps().member.id === "analyst" && row.id <= (this.deps().config.lastLegacyRun ?? 0) ? "developer" : this.deps().member.id,
      jobId: row.job_id,
      jobName: row.job_name,
      trigger: row.trigger,
      status: row.status,
      startedAt: row.started_at,
      ...(row.ended_at ? { endedAt: row.ended_at } : {}),
      ...(row.input ? { input: parse(row.input) } : {}),
      ...(row.result ? { result: parse(row.result) } : {}),
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.error ? { error: row.error } : {}),
      cost: steps.reduce((n, s) => n + s.cost, 0),
      steps,
    };
  }

  runs(limit = 20, jobId?: string): JobRunInfo[] {
    if (jobId && !this.owns(jobId)) return [];
    const items = (
      jobId
        ? this.db.prepare("SELECT * FROM job_runs WHERE job_id = ? ORDER BY id DESC LIMIT ?").all(jobId, limit)
        : this.db.prepare(`SELECT * FROM job_runs WHERE ${this.scope()} ORDER BY id DESC LIMIT ?`).all(limit)
    ) as unknown as RunRow[];
    return items.map((r) => this.runInfo(r));
  }

  /** Keep pending human decisions and offline runs visible even after other cron jobs finish. */
  visibleRuns(): JobRunInfo[] {
    const latest = this.runs();
    const pending = this.db.prepare("SELECT * FROM job_runs WHERE status = 'running' AND id < ? ORDER BY id DESC")
      .all(latest.at(-1)?.id ?? 0) as unknown as RunRow[];
    return [...pending.filter(r => this.owns(r.job_id)).map(row => this.runInfo(row)), ...latest];
  }

  /** Read just the structured results, without loading every run's step list. */
  resultsSince(jobId: string, since: number): unknown[] {
    if (!this.owns(jobId)) return [];
    const rows = this.db.prepare("SELECT result FROM job_runs WHERE job_id = ? AND status = 'done' AND started_at >= ? ORDER BY id")
      .all(jobId, since) as { result: string | null }[];
    return rows.map(r => parse(r.result));
  }

  getRun(id: number): JobRunInfo | undefined {
    const line = this.db.prepare("SELECT * FROM job_runs WHERE id = ?").get(id) as RunRow | undefined;
    return line && this.owns(line.job_id) ? this.runInfo(line) : undefined;
  }

  /** Start a run and return it at once, running. `request` makes it idempotent: a cron tick never runs a job twice. */
  run(jobId: string, options: { trigger: JobTrigger; input?: unknown; request?: string; notify?: boolean }): JobRunInfo {
    const job = this.jobs.get(jobId);
    if (!job) throw new JobError(`No job "${jobId}". Jobs: ${this.list().map((j) => j.id).join(", ") || "none"}. A job is a file in ${relative(this.deps().config.paths.tsfDir, this.dir)}/.`);
    if (!job.definition) throw new JobError(`Job "${jobId}" does not load: ${job.info.error}`);
    if (options.request && this.deps().member.id === "analyst" && /^(learning:chat:|agent:)/.test(options.request)) {
      options = { ...options, request: options.request + ":analyst" };
    }
    if (options.request) {
      const existing = this.db.prepare("SELECT * FROM job_runs WHERE request = ?").get(options.request) as RunRow | undefined;
      if (existing && existing.job_id !== jobId) throw new JobError("Request already belongs to a different job.");
      if (existing) return this.runInfo(existing);
    }
    const input = options.input && typeof options.input === "object" ? options.input : {};
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO job_runs (job_id, job_name, trigger, request, status, started_at, input, notify) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)")
      .run(jobId, job.info.name, options.trigger, options.request ?? null, Date.now(), JSON.stringify(input), options.notify ? 1 : 0);
    const runId = Number(lastInsertRowid);
    this.deps().log.info("job.started", { runId, jobId, trigger: options.trigger });
    this.execute(runId);
    this.deps().bus.changed();
    return this.getRun(runId)!;
  }

  /** Runs the server was in the middle of when it stopped: continue each from its saved steps. */
  resumeOne(id: number): void {
    const run = this.getRun(id);
    if (run?.status === "running" && !this.running.has(id)) this.execute(id);
  }

  resume(): void {
    for (const row of this.db.prepare("SELECT id FROM job_runs WHERE status = 'running'").all() as { id: number }[]) this.resumeOne(row.id);
  }

  async stop(runId: number): Promise<JobRunInfo> {
    const run = this.getRun(runId);
    if (!run) throw new JobError(`No job run ${runId}.`);
    if (run.status !== "running") return run;
    this.running.get(runId)?.abort();
    for (const step of run.steps)
      if (step.kind === "subagent" && step.status === "running" && step.subagentId) await this.deps().subagents.stop(step.subagentId, "engineer").catch(() => {});
    if (!this.running.has(runId)) this.end(runId, "stopped", { error: "Stopped." });
    return (await this.wait(runId, 5000)) ?? this.getRun(runId)!;
  }

  /** Wait until a run ends, or up to `ms`. With `untilAgent`, also stop waiting when the run reaches an agent step: the
   * factory agent must not wait on a run that's waiting on the factory agent. */
  async wait(runId: number, ms: number, options: { untilAgent?: boolean } = {}): Promise<JobRunInfo | undefined> {
    const atAgent = (r: JobRunInfo) => !!options.untilAgent && r.steps.some((s) => s.kind === "agent" && s.status === "running");
    let run = this.getRun(runId);
    const end = Date.now() + ms;
    while (run && run.status === "running" && !atAgent(run) && Date.now() < end) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(500, Math.max(0, end - Date.now())));
        const list = this.waiters.get(runId) ?? [];
        list.push(() => {
          clearTimeout(timer);
          resolve();
        });
        this.waiters.set(runId, list);
      });
      run = this.getRun(runId);
    }
    return run;
  }

  private end(runId: number, status: JobRunStatus, fields: { result?: unknown; summary?: string; error?: string }): void {
    if (status !== "done" && this.deps().tickets.cancelLearning(runId)) fields.summary = "Анализ остановлен. Диалоги не переданы.";
    this.db
      .prepare("UPDATE job_runs SET status = ?, ended_at = ?, result = ?, summary = COALESCE(?, summary), error = ? WHERE id = ? AND status = 'running'")
      .run(status, Date.now(), fields.result === undefined ? null : JSON.stringify(fields.result), fields.summary ?? null, fields.error ?? null, runId);
    for (const func of this.waiters.get(runId) ?? []) func();
    this.waiters.delete(runId);
    this.deps().log.info("job.ended", { runId, status, error: fields.error });
    this.deps().bus.changed();
    const line = this.db.prepare("SELECT notify FROM job_runs WHERE id = ?").get(runId) as { notify: number } | undefined;
    if (line?.notify && this.report && !this.closed)
      void this.report(this.getRun(runId)!).catch((error) => this.deps().log.error("job.report_failed", { runId, error: String(error) }));
  }

  private execute(runId: number): void {
    if (this.running.has(runId)) return;
    const row = this.db.prepare("SELECT * FROM job_runs WHERE id = ?").get(runId) as RunRow | undefined;
    if (!row) return;
    const job = this.jobs.get(row.job_id);
    if (!job?.definition) return this.end(runId, "failed", { error: `Job "${row.job_id}" ${job ? `does not load: ${job.info.error}` : "is gone"}.` });
    const controller = new AbortController();
    this.running.set(runId, controller);
    const context = this.context(row, controller.signal);
    void (async () => {
      try {
        const output = ((await job.definition!.run(context)) ?? {}) as JobResult;
        if (controller.signal.aborted) throw new JobStopped();
        const { summary, ...result } = output;
        this.end(runId, "done", { result: JSON.parse(JSON.stringify(result)), summary: typeof summary === "string" ? clip(plainText(summary), 400) : undefined });
      } catch (e) {
        if (this.closed) return;
        if (e instanceof JobStopped || controller.signal.aborted) this.end(runId, "stopped", { error: e instanceof JobStopped ? e.message : "Stopped." });
        else this.end(runId, "failed", { error: clip((e as Error)?.message ?? String(e), 2000) });
      } finally {
        this.running.delete(runId);
      }
    })();
  }

  /** The JobContext a run's code sees. Every step goes through `memo`: a finished step returns its saved value. */
  private context(row: RunRow, signal: AbortSignal): JobContext {
    const deps = this.deps();
    const runId = row.id;
    const rootDir = deps.config.paths.rootDir;
    const keys = new Set<string>();
    const memo = async <T>(key: string, kind: JobStepKind, fn: (save: (fields: { note?: string; cost?: number; subagentId?: string }) => void) => Promise<T>, note?: (value: T) => string): Promise<T> => {
      if (signal.aborted) throw new JobStopped();
      if (!KEY.test(key)) throw new JobError(`Step key "${key}" must be 1 to 80 letters, digits, dots, colons, dashes or underscores.`);
      if (keys.has(key)) throw new JobError(`Step key "${key}" is used twice in one run. Each step needs its own key.`);
      keys.add(key);
      const saved = this.db.prepare("SELECT * FROM job_steps WHERE run_id = ? AND key = ?").get(runId, key) as StepRow | undefined;
      if (saved?.status === "done") return parse(saved.value) as T;
      const timestamp = Date.now();
      if (saved) this.db.prepare("UPDATE job_steps SET status = 'running', started_at = ?, ended_at = NULL WHERE run_id = ? AND key = ?").run(timestamp, runId, key);
      else this.db.prepare("INSERT INTO job_steps (run_id, key, kind, status, started_at) VALUES (?, ?, ?, 'running', ?)").run(runId, key, kind, timestamp);
      deps.bus.changed();
      const save = (fields: { note?: string; cost?: number; subagentId?: string }) => {
        this.db
          .prepare("UPDATE job_steps SET note = COALESCE(?, note), cost = COALESCE(?, cost), subagent_id = COALESCE(?, subagent_id) WHERE run_id = ? AND key = ?")
          .run(fields.note ? clip(fields.note, 400) : null, fields.cost ?? null, fields.subagentId ?? null, runId, key);
        deps.bus.changed();
      };
      try {
        const value = await fn(save);
        if (signal.aborted) throw new JobStopped();
        const json = value === undefined ? null : JSON.stringify(value);
        this.db
          .prepare("UPDATE job_steps SET status = 'done', ended_at = ?, value = ?, note = COALESCE(?, note) WHERE run_id = ? AND key = ?")
          .run(Date.now(), json, note ? clip(note(value), 400) : null, runId, key);
        deps.bus.changed();
        return (json === null ? undefined : JSON.parse(json)) as T;
      } catch (error) {
        this.db
          .prepare("UPDATE job_steps SET status = 'failed', ended_at = ?, note = ? WHERE run_id = ? AND key = ?")
          .run(Date.now(), clip(error instanceof JobStopped ? "Stopped." : ((error as Error)?.message ?? String(error)), 400), runId, key);
        deps.bus.changed();
        throw error;
      }
    };
    const lastDone = this.db.prepare("SELECT MAX(ended_at) at FROM job_runs WHERE job_id = ? AND status = 'done' AND id != ?").get(row.job_id, runId) as { at: number | null };
    const promptsDir = join(deps.config.promptsDir, "agents");

    return {
      runId,
      jobId: row.job_id,
      trigger: row.trigger,
      request: row.request ?? undefined,
      input: (parse(row.input) ?? {}) as Record<string, unknown>,
      rootDir,
      tsfDir: deps.config.paths.tsfDir,
      timeZone: deps.config.timeZone,
      signal,
      lastDoneAt: lastDone.at ?? undefined,
      step: (key, fn, options) => memo(key, "code", async () => fn(), options?.note as ((v: unknown) => string) | undefined) as never,
      exec: (key, command, options) =>
        memo(
          key,
          "code",
          async () =>
            execSync(command, { cwd: options?.cwd ?? rootDir, encoding: "utf8", timeout: options?.timeoutMs ?? 120_000, maxBuffer: 20 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }),
          (out) => `${out.split("\n").filter(Boolean).length} lines of output`,
        ),
      classify: (key: string, state: unknown, questions: Record<string, ClassifierQuestion>) =>
        memo<ClassifierResult>(key, "classify", async (save) => {
          const result = await deps.classifier.ask(state, questions, { signal, caller: `job ${row.job_id}` });
          save({ cost: result.cost });
          return result;
        }, (r) => Object.entries(r.answers).map(([id, a]) => (a.type === "noul" ? `${id} ${a.noul.toFixed(2)}` : a.type === "choice" ? `${id} ${a.choice}` : `${id} ${a.score.toFixed(1)}`)).join(", ")),
      subagent: (key, spec, options) =>
        memo<SubagentInfo>(key, "subagent", async (save) => {
          const started = await deps.subagents.run({ notify: false, ...spec }, { kind: "job", id: String(runId) }, `job:${runId}:${key}`, options?.isolated);
          save({ subagentId: started.id, note: `${started.name} started` });
          let info = started;
          while (info.status === "running") {
            if (signal.aborted) {
              await deps.subagents.stop(info.id, "engineer");
              throw new JobStopped();
            }
            info = await deps.subagents.wait(info.id, 2000);
            save({ cost: info.spend });
          }
          save({ cost: info.spend });
          return info;
        }, (info) => `${info.name}: ${info.status}${info.stopReason ? ` (${info.stopReason})` : ""}, ${info.result ? clip(info.result.replace(/\s+/g, " "), 160) : "no answer"}`),
      agent: (key, prompt, options) =>
        memo(key, "agent", async (save) => {
          const agent = deps.agent();
          const instructions = options?.isolatedInstructions;
          const isolatedId = instructions === undefined ? undefined :
            await memo(key + ".context", "code", () => agent.isolatedJobContext(instructions));
          const content = isolatedId !== undefined ? prompt : loadPrompt(promptsDir, "factory", "USER_PROMPT_job.md", { name: row.job_name, run_id: String(runId), step: key, prompt: nestHeadings(prompt) });
          const submissionId = await agent.sendJob({ runId, jobId: row.job_id, name: row.job_name, step: key, content, text: prompt }, isolatedId);
          const result = await agent.settled(submissionId, options?.timeoutMs ?? 600_000, signal);
          if (isolatedId !== undefined && result.status !== "done" && result.status !== "unanswered" && !this.closed)
            await agent.stopIsolatedJob(isolatedId);
          const entry = await agent.inputEntry(submissionId);
          // Traces take in the last commits on the next tick: let them land so the cost is final.
          for (let i = 0; i < 2; i++) await new Promise((r) => setImmediate(r));
          const cost = entry !== undefined ? deps.traces.runCost(entry) : 0;
          save({ cost });
          return { text: result.answer?.text ?? result.reason ?? "", status: result.status === "done" || result.status === "unanswered" ? result.status : ("pending" as const), cost, ...(isolatedId !== undefined ? { entry } : {}) };
        }, (r) => clip(r.text.replace(/\s+/g, " "), 200)),
      note: (text) => {
        this.db.prepare("UPDATE job_runs SET summary = ? WHERE id = ?").run(clip(plainText(text), 400), runId);
        deps.bus.changed();
      },
      preferences: () => deps.preferences.list(),
      factory: deps,
    };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.watcher?.close();
    for (const c of this.running.values()) c.abort();
  }
}
