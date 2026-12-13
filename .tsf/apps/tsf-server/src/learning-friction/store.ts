import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { LEARNING_FOLDER, LEARNING_SUMMARY, rangeTitle, type JobTrigger, type LearningWindow } from "@tsf/shared";
import type { JobContext } from "#jobs";
import { JobStopped } from "../factory/jobs.ts";
import type { PageStore } from "../factory/pages.ts";
import { DAY, JOB, VERSION } from "./config.ts";
import { compare, type RecordSummary } from "./periods.ts";
import { renderIndex, renderSummary, type ReportItem } from "./report.ts";

const keep = 30;
const summaryTitle = "Сводка за 7 и 30 дней";
const reportId = (id: number) => "learning-friction-" + id;

export class LearningStore {
  private db: DatabaseSync;
  private pages: PageStore;
  constructor(db: DatabaseSync, pages: PageStore) {
    this.db = db;
    this.pages = pages;
  }

  async confirm(job: JobContext, description: string) {
    const created = this.db.prepare("INSERT OR IGNORE INTO learning_consents (run_id, description) VALUES (?, ?)").run(job.runId, description);
    const query = this.db.prepare("SELECT approved FROM learning_consents WHERE run_id = ?");
    const decision = () => query.get(job.runId)?.approved;
    if (decision() === null) {
      const ticket = job.factory.tickets.requestLearning(job.runId, description);
      job.note("Жду решения в колонке «Запрос к человеку». Тикет " + ticket.id);
      if (created.changes) await job.factory.telegram.requestLearningApproval(ticket.id, description);
    }
    for (;;) {
      job.signal.throwIfAborted();
      const approved = decision();
      if (approved === 1) return true;
      if (approved === 0) {
        const note = "Анализ отклонён. Диалоги не переданы.";
        job.note(note);
        throw new JobStopped(note);
      }
      await delay(500, undefined, { signal: job.signal });
    }
  }

  // Only successful, verified work belonging to this job can cross a continuation boundary.
  previous<T>(id: number | undefined, key: string): T | undefined {
    if (id === undefined) return;
    const step = this.db.prepare(`SELECT s.value FROM job_steps s JOIN job_runs j ON j.id = s.run_id
      WHERE j.id = ? AND j.job_id = ? AND s.key = ? AND s.status = 'done'`).get(id, JOB, key);
    return typeof step?.value === "string" ? JSON.parse(step.value) : undefined;
  }

  continuation(id: unknown, run: number) {
    if (!Number.isSafeInteger(id) || typeof id !== "number") throw new Error("Укажи номер частичного запуска.");
    const report = this.db.prepare(`SELECT r.id, r.trigger FROM learning_reports r JOIN job_runs j ON j.id = r.run_id
      WHERE r.run_id = ? AND r.remaining AND j.status = 'done'`).get(id);
    if (!report) throw new Error("Запуск уже завершён или продолжен. Открой последний частичный отчёт.");
    const active = this.db.prepare(`SELECT id FROM job_runs WHERE job_id = ? AND status = 'running'
      AND id < ? AND json_extract(input, '$.resumeRunId') = ?`).get(JOB, run, id);
    if (active) throw new Error("Уже продолжаю в запуске №" + active.id);
    return { previous: id, root: Number(report.id), trigger: report.trigger as JobTrigger };
  }

  records(from: number, omit = 0): RecordSummary[] {
    const rows = this.db.prepare("SELECT id, record FROM learning_reports WHERE end > ? AND id != ? ORDER BY run_id").all(from, omit);
    return rows.map(r => ({ ...JSON.parse(String(r.record)) as RecordSummary, reportId: Number(r.id) })).filter(r => r.version === VERSION);
  }

  private items(offset: number) {
    return this.db.prepare(`SELECT id, run_id AS runId, title, source, trigger, html IS NULL AS empty,
      json_extract(record, '$.partial') AS partial, json_array_length(record, '$.episodes') AS episodes
      FROM learning_reports ORDER BY end DESC, id DESC LIMIT ? OFFSET ?`).all(keep + 1, offset) as unknown as ReportItem[];
  }

  get(id: string) {
    const archive = /^learning-friction-archive-(\d+)$/.exec(id);
    if (archive) {
      const offset = Number(archive[1]);
      if (!Number.isSafeInteger(offset)) return;
      const items = this.items(offset);
      return { id, title: "Архив отчётов", html: renderIndex(items.slice(0, keep), offset, items.length > keep) };
    }
    const match = /^learning-friction-(\d+)$/.exec(id);
    if (!match) return;
    const r = this.db.prepare("SELECT title, html FROM learning_reports WHERE id = ?").get(Number(match[1]));
    if (r?.html) return { id, title: String(r.title), html: String(r.html) };
  }

  // Called on startup as well so a missed 08:00 tick is visible even before the next report.
  refresh(now = Date.now()) {
    const items = this.items(0);
    const missed: string[] = [];
    const today = Math.floor((now - 5 * 3600000) / DAY) * DAY + 5 * 3600000; // 08:00 MSK
    const fired = this.db.prepare("SELECT 1 FROM cron_runs WHERE job_id = ? AND scheduled_for = ? AND status = 'sent'");
    for (const schedule of this.db.prepare("SELECT id, since FROM learning_schedules").all()) {
      for (let at = today; at > Number(schedule.since) && at > now - 30 * DAY; at -= DAY)
        if (!fired.get(schedule.id, at)) missed.push(rangeTitle(at - DAY, at));
    }
    if (!items.length && !missed.length) return;
    const records = this.records(now - 60 * DAY);
    const html = renderSummary([7, 30].map(days => compare(records, now, days)), missed,
      renderIndex(items.slice(0, keep), 0, items.length > keep));
    const pages = this.pages;
    if (!pages.folder(LEARNING_FOLDER)) pages.createFolder({ id: LEARNING_FOLDER, title: "Отчёты LearnHarness" }, "agent");
    const page = pages.get(LEARNING_SUMMARY);
    if (!page) pages.create({ id: LEARNING_SUMMARY, title: summaryTitle, folder: LEARNING_FOLDER, html }, "agent");
    else if (page.folder !== LEARNING_FOLDER || !page.html.includes('data-learning-summary')) throw new Error("Название страницы сводки уже занято.");
    else pages.update(LEARNING_SUMMARY, { html, position: 0 }, "agent");
  }

  publish(input: {
    root: number; run: number; entry?: number; trigger: JobTrigger; window: LearningWindow;
    record: RecordSummary; remaining: boolean; html?: string; full?: string; headline: string;
  }) {
    const { root, run, entry, trigger, window, record, remaining, html, full, headline } = input;
    const pages = this.pages;
    const id = reportId(root);
    const previous = this.db.prepare("SELECT run_id FROM learning_reports WHERE id = ?").get(root);
    const existing = pages.get(id);
    if (existing && (!previous || existing.made?.jobRunId !== previous.run_id))
      throw new Error("Идентификатор отчёта занят другой страницей.");
    this.db.prepare(`INSERT INTO learning_reports VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id, html=excluded.html, record=excluded.record, remaining=excluded.remaining`)
      .run(root, run, window.title, window.source, trigger, window.end, full ?? html ?? null, JSON.stringify(record), Number(remaining));
    // Archive only pages owned by this job, after the complete body has been saved.
    const archived = this.db.prepare(`SELECT r.id, r.run_id FROM learning_reports r
      WHERE r.html IS NOT NULL AND r.id NOT IN (SELECT id FROM learning_reports WHERE html IS NOT NULL ORDER BY id DESC LIMIT ?)
      AND (r.id = ? OR EXISTS (SELECT 1 FROM pages p WHERE p.id = 'learning-friction-' || r.id))`).all(keep, root);
    for (const old of archived) {
      const key = reportId(Number(old.id));
      const page = pages.get(key);
      if (page && page.folder === LEARNING_FOLDER && page.by === "agent" && page.made?.jobRunId === old.run_id) pages.delete(key);
    }
    this.refresh();
    if (!html) return LEARNING_SUMMARY;
    const fields = { html, headline, tag: { agent: "Из чата", user: "Вручную", cron: "По расписанию" }[trigger],
      origin: { runId: entry ?? 0, jobRunId: run } };
    if (existing && pages.get(id)) pages.update(id, fields, "agent");
    else if (!archived.some(r => r.id === root) && pages.pages().length < 200) {
      pages.create({ id, title: window.title, folder: LEARNING_FOLDER, ...fields }, "agent");
      pages.update(id, { position: 1 }, "agent");
    }
    return id;
  }
}
