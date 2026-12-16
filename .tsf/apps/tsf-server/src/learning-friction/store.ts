import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { LEARNING_FOLDER, LEARNING_SUMMARY, rangeTitle, type JobTrigger, type LearningWindow } from "@tsf/shared";
import type { JobContext } from "#jobs";
import { JobStopped } from "../factory/jobs.ts";
import type { PageStore } from "../factory/pages.ts";
import { DAY, JOB, VERSION } from "./config.ts";
import { type RecordSummary } from "./periods.ts";
import { details, type EpisodeDetail } from "./cards.ts";
import { bind, groupKey, type Catalogue } from "./catalogue.ts";
import { hash, type Snapshot } from "./history.ts";
import { type Finding, type Problem, summarize } from "./analysis.ts";
import type { Decision } from "./current.ts";
import type { ReportData } from "./run.ts";
import { TicketError } from "../factory/tickets.ts";
import { prepare, renderView, renderEpisode, renderIndex, type ReportItem } from "./report.ts";

const keep = 30;
const allTitle = "Разбор уроков за всё время";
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
      AND id < ? AND (json_extract(input, '$.resumeRunId') = ? OR json_extract(input, '$.reportId') = ?)`).get(JOB, run, id, report.id);
    if (active) throw new Error("Уже продолжаю в запуске №" + active.id);
    return { previous: id, root: Number(report.id), trigger: report.trigger as JobTrigger };
  }

  records(from: number, omit = 0): RecordSummary[] {
    const rows = this.db.prepare("SELECT id, record FROM learning_reports WHERE end > ? AND id != ? ORDER BY run_id").all(from, omit);
    return rows.map(r => ({ ...JSON.parse(String(r.record)) as RecordSummary, reportId: Number(r.id) })).filter(r => r.version === VERSION);
  }

  private items(offset: number) {
    return this.db.prepare(`SELECT id, run_id AS runId, title, source, trigger, html IS NULL AS empty,
      json_extract(record, '$.partial') AS partial,
      CASE WHEN c.report IS NULL THEN json_array_length(record, '$.episodes') ELSE
        (SELECT COALESCE(SUM(json_array_length(g.value,'$.episodes')),0) FROM json_each(c.view,'$.groups') g
         WHERE NOT COALESCE(json_extract(g.value,'$.archived'),0) AND json_extract(g.value,'$.excluded') IS NULL)
      END AS episodes
      FROM learning_reports LEFT JOIN learning_catalogues c ON c.report=learning_reports.id ORDER BY end DESC, id DESC LIMIT ? OFFSET ?`).all(keep + 1, offset) as unknown as ReportItem[];
  }

  allTime(root: number) {
    return this.db.prepare("SELECT title FROM learning_reports WHERE id=?").get(root)?.title === allTitle;
  }

  periods() {
    return this.db.prepare("SELECT r.id, r.source, r.run_id, c.legacy_metrics, json_extract(r.record,'$.start') AS start, r.end FROM learning_reports r LEFT JOIN learning_catalogues c ON c.report=r.id").all()
      .map(row => ({ id: Number(row.id), run: Number(row.run_id),
        legacyMetrics: row.legacy_metrics ? JSON.parse(String(row.legacy_metrics)) as Record<string,number> : undefined, source: String(row.source), start: Number(row.start), end: Number(row.end) }));
  }

  episode(report: number, episode: string): EpisodeDetail | undefined {
    const row = this.db.prepare("SELECT detail FROM learning_episodes WHERE report=? AND episode=?").get(report, episode);
    if (row) return JSON.parse(String(row.detail));
  }

  view(root: number): Catalogue | undefined {
    const row = this.db.prepare("SELECT view FROM learning_catalogues WHERE report=?").get(root);
    if (row) return JSON.parse(String(row.view));
  }

  savedReport(root: number, job: number) {
    const row = this.db.prepare("SELECT record,run_id FROM learning_reports WHERE id=? AND html IS NOT NULL").get(root);
    const view = this.view(root);
    if (!row || !view || row.run_id !== view.run) throw new Error("Нет сохранённого отчёта с группами.");
    const other = this.db.prepare(`SELECT id FROM job_runs WHERE job_id=? AND status='running' AND id < ? AND
      (json_extract(input,'$.reportId')=? OR json_extract(input,'$.resumeRunId')=?)`).get(JOB, job, root, view.run!);
    if (other) throw new Error("Этот отчёт уже обновляется.");
    return { view, record: JSON.parse(String(row.record)) as RecordSummary };
  }

  // Use only the evidence that was selected for the published episodes. Do not
  // regenerate the groups or ask the investigator to interpret the lessons again.
  savedProblems(view: Catalogue, record: RecordSummary) {
    const rows = this.db.prepare(`SELECT key,value FROM job_steps WHERE run_id=? AND status='done'
      AND (key LIKE 'checked-%' OR key LIKE 'corrected-%' OR key LIKE 'verify-%')`).all(view.run!);
    const refs = new Map(record.episodes.map(e => [e.id, JSON.stringify(e.refs)]));
    const findings = new Map<string,Finding>();
    for (const step of rows) {
      const result = JSON.parse(String(step.value));
      for (const f of (result.checked ?? result).findings as Finding[]) {
        if (refs.get(f.id) === JSON.stringify(f.evidence.map(e => e.ref))) findings.set(f.id,f);
      }
    }
    const kinds = new Map(record.activity.map(l => [l.chat,l.kind]));
    const lessons = new Map<string,"teach" | "practice">();
    const groups = view.groups.filter(g => !g.archived);
    const problems: Problem[] = groups.map(g => ({
      title:g.title, behavior:g.behavior, effect:g.effect,
      episodes:g.episodes.map(e => {
        const f = findings.get(e.id);
        const kind = f && kinds.get(hash(f.chat));
        if (!f || !kind) throw new Error("Сохранённые доказательства эпизода не совпадают с отчётом.");
        lessons.set(f.chat,kind);
        return f;
      }),
    }));
    const last = this.db.prepare(`SELECT id FROM job_runs WHERE job_id=? AND status='done'
      AND json_extract(input,'$.mode')='verify' AND json_extract(input,'$.reportId')=? ORDER BY id DESC LIMIT 1`).get(JOB,view.root!);
    return { problems, ids:groups.map(g => g.id), lessons:Array.from(lessons, ([id,kind]) => ({id,kind})),
      previous:last ? Number(last.id) : undefined };
  }

  saveVerification(root: number, run: number, checks: Map<string, Decision>) {
    // Read again inside publication so ratings, archive choices and ticket links made during the run survive.
    const current = this.view(root);
    if (!current || current.run !== run) throw new Error("Отчёт изменился во время проверки.");
    for (const g of current.groups) {
      if (g.archived) continue;
      const decision = checks.get(g.id);
      if (!decision) throw new Error("Состав групп изменился во время проверки.");
      if (decision.status === "present") delete g.excluded;
      else g.excluded = decision.status;
      if (decision.status !== "uncertain") g.proof = decision.proof;
      else delete g.proof;
    }
    this.refresh(current);
  }

  saveSeverity(graded: Catalogue) {
    const current = this.view(graded.root!);
    if (!current || current.run !== graded.run) throw new Error("Отчёт изменился во время оценки.");
    // A ticket may have been linked or unlinked while the classifier was running.
    const byId = new Map(current.groups.map(g => [g.id, g]));
    current.groups = graded.groups.map(g => ({ ...byId.get(g.id)!, severity: g.severity }));
    this.refresh(current);
  }

  owner(root: number, episode: string) {
    return this.view(root)?.groups.find(g => g.episodes.some(e => e.id === episode));
  }

  prepare(data: ReportData) {
    const prefix = groupKey(data.root!, "");
    const keys = this.db.prepare(`SELECT episode_key FROM tickets WHERE episode_key LIKE ?
      UNION SELECT episode_key FROM deleted_episodes WHERE episode_key LIKE ?`).all(prefix+"%", prefix+"%");
    return prepare(data, this.view(data.root!), new Set(keys.map(r => String(r.episode_key).slice(prefix.length))));
  }

  setGroupArchived(root: number, run: number, group: string, archived: boolean) {
    const view = this.view(root);
    const item = view?.groups.find(g => g.id === group);
    if (!view || view.run !== run || !item || item.excluded) throw new TicketError("Открой обновлённый отчёт.");
    if (!!item.archived !== archived) {
      if (archived) item.archived = true;
      else delete item.archived;
      this.refresh(view);
    }
    return { group, archived };
  }

  bind(root: number, run: number, group: string, choice: string) {
    const view = this.view(root);
    if (!view || view.run !== run) throw new TicketError("Открой обновлённый отчёт.");
    if (choice !== "new" && !this.db.prepare("SELECT 1 FROM tickets WHERE episode_key=?").get(groupKey(root,choice)))
      throw new TicketError("Тикет удалён.");
    try { bind(view, group, choice); }
    catch { throw new TicketError("Связь уже изменилась. Открой обновлённый отчёт."); }
    this.refresh(view);
    return { ok: true };
  }

  private refresh(view: Catalogue, legacy?: Record<string,number>, episodes?: ReturnType<typeof details>) {
    const root = view.root!, page = this.pages.get(reportId(root));
    const html = renderView(view);
    const full = html.includes("Открыть все эпизоды") ? renderView(view, Infinity) : html;
    if (page && (page.made?.jobRunId !== view.run || page.by !== "agent" || page.folder !== LEARNING_FOLDER))
      throw new TicketError("Страница отчёта изменилась.");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db.prepare("UPDATE learning_reports SET html=? WHERE id=? AND run_id=?").run(full,root,view.run!);
      if (!updated.changes) throw new TicketError("Запуск уже изменился.");
      this.db.prepare(`INSERT INTO learning_catalogues(report,view,legacy_metrics) VALUES(?,?,?)
        ON CONFLICT(report) DO UPDATE SET view=excluded.view`).run(root, JSON.stringify(view), legacy ? JSON.stringify(legacy) : null);
      if (episodes) {
        const save = this.db.prepare("UPDATE learning_episodes SET detail=? WHERE report=? AND episode=?");
        for (const e of episodes) {
          if (!save.run(JSON.stringify(e.detail),root,e.id).changes) throw new TicketError("Нет исходного эпизода.");
        }
      }
      if (page) {
        const count = view.groups.reduce((n,g) => n + (g.excluded || g.archived ? 0 : g.episodes.length),0);
        const headline = page.headline?.replace(/эпизодов — \d+/, "эпизодов — " + count);
        this.pages.update(page.id, { html, headline }, "agent");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // Rebuild the old presentation entirely from persisted steps. Never run a
  // model, edit the original result, or infer membership from similar titles.
  upgrade(root: number, run: number, preview: boolean) {
    // A published catalogue already contains the authoritative grouping and grades.
    // Re-render both copies of the page without touching any analysis steps.
    const saved = this.view(root);
    if (saved) {
      if (saved.run !== run || saved.root !== root) throw new TicketError("Открой обновлённый отчёт.");
      const groups = saved.groups.length;
      const episodes = saved.groups.reduce((n, g) => n + g.episodes.length, 0);
      if (!preview) this.refresh(saved);
      return { preview, groups, episodes, length: renderView(saved, Infinity).length };
    }
    const row = this.db.prepare(`SELECT j.result,r.record FROM learning_reports r JOIN job_runs j ON j.id=r.run_id
      WHERE r.id=? AND r.run_id=? AND j.job_id=? AND j.status='done' AND r.remaining=0`).get(root,run,JOB);
    if (!row) throw new TicketError("Нет подходящего старого отчёта.");
    if (this.db.prepare("SELECT 1 FROM tickets WHERE json_extract(discussion,'$.report')=?").get(root))
      throw new TicketError("У отчёта есть тикеты отдельных эпизодов.");
    const result = JSON.parse(String(row.result));
    const record = JSON.parse(String(row.record)) as RecordSummary;
    const snapshot = this.previous<Snapshot>(run,"collect")!;
    const steps = this.db.prepare(`SELECT key,value FROM job_steps WHERE run_id=? AND status='done'
      AND (key LIKE 'verify-%' OR key LIKE 'aggregate-synthesis-%') ORDER BY started_at,key`).all(run);
    const checked: Finding[] = [];
    let rejected = 0;
    for (const s of steps.filter(s => String(s.key).startsWith("verify-"))) {
      const v = JSON.parse(String(s.value));
      if (!v.issues.every((x:string) => x.includes("отклонена находка"))) throw new TicketError("Не все части были проверены.");
      rejected += v.issues.length;
      checked.push(...v.findings);
    }
    const selected = record.episodes.map(e => checked.find(f => f.id === e.id &&
      JSON.stringify(f.evidence.map(q => q.ref)) === JSON.stringify(e.refs)));
    if (!selected.every((f): f is Finding => !!f)) throw new TicketError("Не совпадают доказательства.");
    const groups: ReportData["groups"] = [];
    const issues: string[] = [];
    let offset = 0;
    for (const step of steps.filter(s => String(s.key).startsWith("aggregate-"))) {
      const text = JSON.parse(String(step.value)).text;
      const n = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"")).groups
        .reduce((n:number,p:{ids:string[]}) => n+p.ids.length,0);
      const slice = selected.slice(offset,offset+n);
      if (step.key !== "aggregate-synthesis-" + hash(slice.map(f => f.id))) throw new TicketError("Изменился состав группы.");
      groups.push(...summarize(slice,text,issues).groups);
      offset += n;
    }
    if (issues.length || !offset || offset !== selected.length || groups.length !== result.metrics.problems ||
      new Set(selected.map(f => f.id)).size !== offset) throw new TicketError("Не удалось восстановить все группы.");
    const data: ReportData = { ...result, root, run, cfg: record.cfg, snapshot, groups, preliminary: true, benchmark: false };
    const view = prepare(data);
    const metrics = { raw: checked.length+rejected, repaired: 0, rejected, duplicates: checked.length-offset,
      investigated: result.metrics.selected, unprocessed: 0, skippedFields: snapshot.errors.filter(e => e.includes("поле с возможным секретом")).length };
    const html = renderView(view);
    const invalid = selected.some(f => !html.includes("id=\"e-"+f.id+"\"") || !this.episode(root,f.id));
    if (invalid) throw new TicketError("На странице нет всех эпизодов.");
    if (!preview) this.refresh(view,metrics,details(data));
    return { preview, groups: groups.length, episodes: offset, ...metrics, length: html.length };
  }

  removeReport(id: number, run: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const page = this.pages.get(reportId(id));
      if (page && (page.made?.jobRunId !== run || page.folder !== LEARNING_FOLDER || page.by !== "agent"))
        throw new Error("Страница отчёта изменилась.");
      if (this.db.prepare("SELECT 1 FROM job_runs WHERE job_id=? AND status='running'").get(JOB))
        throw new Error("Анализ ещё идёт.");
      if (this.db.prepare("SELECT 1 FROM tickets WHERE json_extract(discussion,'$.report')=? OR episode_key LIKE ?").get(id, groupKey(id,"")+"%"))
        throw new Error("У отчёта есть связанные тикеты.");
      // The report owns its catalogue and episode details via ON DELETE CASCADE.
      const deleted = this.db.prepare("DELETE FROM learning_reports WHERE id=? AND run_id=?").run(id, run);
      if (!deleted.changes) throw new Error("Отчёт не найден или уже изменился.");
      if (page) this.pages.delete(page.id);
      this.db.exec("COMMIT");
      return { removed: id };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  clear(expected: number[]) {
    const reports = this.db.prepare("SELECT id,run_id FROM learning_reports ORDER BY id").all();
    if (JSON.stringify(reports.map(r => r.id)) !== JSON.stringify(expected) ||
        this.db.prepare("SELECT 1 FROM job_runs WHERE job_id=? AND status='running'").get(JOB))
      throw new Error("Список отчётов изменился или анализ ещё идёт.");
    const pages = reports.map(r => this.pages.get(reportId(Number(r.id))));
    if (pages.some((p, i) => p && p.made?.jobRunId !== reports[i].run_id))
      throw new Error("Обнаружена посторонняя страница.");
    const summary = this.pages.get(LEARNING_SUMMARY);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM learning_catalogues; DELETE FROM learning_episodes; DELETE FROM learning_reports");
      for (const p of pages) if (p) this.pages.delete(p.id);
      if (summary?.folder === LEARNING_FOLDER && summary.html.includes("data-learning-summary")) this.pages.delete(summary.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { removed: reports.length };
  }

  get(id: string) {
    const archived = /^learning-friction-(\d+)-archived$/.exec(id);
    if (archived) {
      const view = this.view(Number(archived[1]));
      if (view) return { id, title: "Архив групп", html: renderView(view, Infinity, "archived") };
      return;
    }
    const focus = /^learning-friction-(\d+)-g-([a-f0-9]{20})$/.exec(id);
    if (focus) {
      const view = this.view(Number(focus[1]));
      const g = view && (view.groups.find(p => p.id === focus[2] || p.binding === focus[2]) ??
        view.groups.find(p => p.history.includes(focus[2])));
      if (view && g) return { id, title: g.title, html: renderView(view, Infinity, g.id) };
      return;
    }
    const target = /^learning-friction-(\d+)-e-([a-f0-9]{20})$/.exec(id);
    if (target) {
      const root = Number(target[1]), detail = this.episode(root, target[2]);
      if (detail) return { id, title: "Контекст и цитаты", html: renderEpisode(root, target[2], detail, this.owner(root, target[2])) };
      return;
    }
    const archive = /^learning-friction-archive-(\d+)$/.exec(id);
    if (archive) {
      const offset = Number(archive[1]);
      if (!Number.isSafeInteger(offset)) return;
      const items = this.items(offset);
      return { id, title: "Архив отчётов", html: this.missed() + renderIndex(items.slice(0, keep), offset, items.length > keep) };
    }
    const match = /^learning-friction-(\d+)$/.exec(id);
    if (!match) return;
    const r = this.db.prepare("SELECT title, html FROM learning_reports WHERE id = ?").get(Number(match[1]));
    if (r?.html) return { id, title: String(r.title), html: String(r.html) };
  }

  private missed(now = Date.now()) {
    const missed: string[] = [];
    const today = Math.floor((now - 5 * 3600000) / DAY) * DAY + 5 * 3600000; // 08:00 MSK
    const fired = this.db.prepare("SELECT 1 FROM cron_runs WHERE job_id = ? AND scheduled_for = ? AND status = 'sent'");
    for (const schedule of this.db.prepare("SELECT id, since FROM learning_schedules").all()) {
      for (let at = today; at > Number(schedule.since) && at > now - 30 * DAY; at -= DAY)
        if (!fired.get(schedule.id, at)) missed.push(rangeTitle(at - DAY, at));
    }
    return missed.length ? `<details><summary>Пропущено запусков — ${missed.length}</summary>${missed.join("<br>")}</details>` : "";
  }

  publish(input: {
    root: number; run: number; entry?: number; trigger: JobTrigger; window: LearningWindow;
    view: Catalogue;
    episodes: { id: string; detail: EpisodeDetail }[]; allTime: boolean;
    record: RecordSummary; remaining: boolean; html?: string; full?: string; headline: string;
  }) {
    const { root, run, entry, trigger, window, record, remaining, html, full, headline } = input;
    const pages = this.pages;
    const id = reportId(root);
    const previous = this.db.prepare("SELECT run_id FROM learning_reports WHERE id = ?").get(root);
    const existing = pages.get(id);
    if (existing && (!previous || existing.made?.jobRunId !== previous.run_id))
      throw new Error("Идентификатор отчёта занят другой страницей.");
    const title = input.allTime ? allTitle : window.title;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO learning_reports VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id, html=excluded.html, record=excluded.record, remaining=excluded.remaining`)
      .run(root, run, title, window.source, trigger, window.end, full ?? html ?? null, JSON.stringify(record), Number(remaining));
      this.db.prepare("INSERT OR REPLACE INTO learning_catalogues(report,view) VALUES (?,?)").run(root, JSON.stringify(input.view));
      const save = this.db.prepare("INSERT OR REPLACE INTO learning_episodes VALUES (?,?,?)");
      for (const e of input.episodes) save.run(root, e.id, JSON.stringify(e.detail));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    // Archive only pages owned by this job, after the complete body has been saved.
    const archived = this.db.prepare(`SELECT r.id, r.run_id FROM learning_reports r
      WHERE r.html IS NOT NULL AND r.id NOT IN (SELECT id FROM learning_reports WHERE html IS NOT NULL ORDER BY id DESC LIMIT ?)
      AND (r.id = ? OR EXISTS (SELECT 1 FROM pages p WHERE p.id = 'learning-friction-' || r.id))`).all(keep, root);
    for (const old of archived) {
      const key = reportId(Number(old.id));
      const page = pages.get(key);
      if (page && page.folder === LEARNING_FOLDER && page.by === "agent" && page.made?.jobRunId === old.run_id) pages.delete(key);
    }
    if (!html) return "learning-friction-archive-0";
    if (!pages.folder(LEARNING_FOLDER)) pages.createFolder({ id: LEARNING_FOLDER, title: "Отчёты LearnHarness" }, "agent");
    const fields = { html, headline, tag: { agent: "Из чата", user: "Вручную", cron: "По расписанию" }[trigger],
      origin: { runId: entry ?? 0, jobRunId: run } };
    if (existing && pages.get(id)) pages.update(id, fields, "agent");
    else if (!archived.some(r => r.id === root) && pages.pages().length < 200) {
      pages.create({ id, title, folder: LEARNING_FOLDER, ...fields }, "agent");
      pages.update(id, { position: 0 }, "agent");
    }
    return id;
  }
}
