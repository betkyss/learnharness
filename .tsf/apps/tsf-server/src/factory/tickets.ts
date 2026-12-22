// TicketStore: Kanban tickets in tsf.sqlite. Every change streams the full ticket as a `ticket` frame for whoever has
// it open and triggers a fresh state frame for the board.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  COMMAND_OUTCOMES,
  LEARNING_JOB,
  OPTION_ORIGINS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  UPSTREAM_TICKET_PREFIX,
  canCancelTicket,
  formatGateAnswers,
  formatGateQuestions,
  isActionableTicket,
  isTicketPriority,
  isTicketStatus,
  slug,
  type CommandOutcome,
  type GateDecision,
  type LocalCommitRequest,
  type OptionOrigin,
  type Ticket,
  type TicketCommand,
  type TicketGate,
  type TicketGateKind,
  type TicketMeta,
  type TicketNote,
  type TicketPriority,
  type TicketProof,
  type TicketQuestion,
  type TicketQuestionAnswer,
  type TicketQuestionOption,
  type TicketStatus,
  type TicketSubtask,
} from "@tsf/shared";
import { IMAGE_FILE } from "../images/index.ts";
import type { Bus } from "./bus.ts";

export class TicketError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TicketError";
  }
}

interface TicketRow {
  id: string;
  title: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  position: number;
  plan: string;
  notes: string;
  proofs: string;
  worktree: string | null;
  branch: string | null;
  gate: string | null;
  learning_run_id: number | null;
  episode_key: string | null;
  local_commit: string | null;
  merged_commit: string | null;
  deployed_commit: string | null;
  deploy_error: string | null;
  created_at: number;
  updated_at: number;
}

// Keep the full lesson snapshot out of board refreshes and ticket SSE frames.
const ticketFields = `id, title, description, status, priority, position, plan, notes, proofs,
  worktree, branch, gate, learning_run_id, episode_key, local_commit, merged_commit,
  deployed_commit, deploy_error, created_at, updated_at`;

const SHORT_ID = () => randomBytes(4).toString("hex");
const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

function assertEditable(ticket: Ticket) {
  if (ticket.learningRunId) throw new TicketError("Решение по анализу принимается в самом тикете.");
  if (ticket.gateKind === "command" && (ticket.gateStatus === "pending" || ticket.gateStatus === "running")) {
    throw new TicketError("Сначала отклоните запрос команды или дождитесь её завершения.");
  }
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toTicket(row: TicketRow): Ticket {
  const plan = parseJson<TicketSubtask[]>(row.plan, []);
  const notes = parseJson<TicketNote[]>(row.notes, []);
  const proofs = parseJson<TicketProof[]>(row.proofs, []);
  const gate = parseJson<TicketGate | undefined>(row.gate, undefined);
  const localCommit = parseJson<LocalCommitRequest | undefined>(row.local_commit, undefined);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    position: row.position,
    plan,
    notes,
    proofs,
    planDone: plan.filter((s) => s.done).length,
    planTotal: plan.length,
    proofCount: proofs.length,
    ...(row.worktree ? { worktree: row.worktree } : {}),
    ...(row.branch ? { branch: row.branch } : {}),
    ...(row.episode_key ? { episodeKey: row.episode_key } : {}),
    ...(row.learning_run_id ? { learningRunId: row.learning_run_id } : {}),
    ...(gate ? { gate, gateStatus: gate.status, gateKind: gate.kind ?? "approval" } : {}),
    ...(localCommit ? { localCommit, localCommitStatus: localCommit.status } : {}),
    ...(row.merged_commit ? { mergedCommit: row.merged_commit } : {}),
    ...(row.deployed_commit ? { deployedCommit: row.deployed_commit } : {}),
    ...(row.deploy_error ? { deployError: row.deploy_error, hasDeployError: true } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMeta(t: Ticket): TicketMeta {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    position: t.position,
    planDone: t.planDone,
    planTotal: t.planTotal,
    proofCount: t.proofCount,
    ...(t.branch ? { branch: t.branch } : {}),
    ...(t.episodeKey ? { episodeKey: t.episodeKey } : {}),
    ...(t.learningRunId ? { learningRunId: t.learningRunId } : {}),
    ...(t.gateStatus ? { gateStatus: t.gateStatus } : {}),
    ...(t.gateKind ? { gateKind: t.gateKind } : {}),
    ...(t.localCommitStatus ? { localCommitStatus: t.localCommitStatus } : {}),
    ...(t.mergedCommit ? { mergedCommit: t.mergedCommit } : {}),
    ...(t.deployedCommit ? { deployedCommit: t.deployedCommit } : {}),
    ...(t.hasDeployError ? { hasDeployError: true } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function sanitizePlan(raw: unknown): TicketSubtask[] {
  if (!Array.isArray(raw)) throw new TicketError("plan must be an array of { id?, text, done? }.");
  if (raw.length > 60) throw new TicketError("A ticket can have at most 60 subtasks.");
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!item || typeof item !== "object") throw new TicketError("Each subtask must be an object with text.");
    const rec = item as { id?: unknown; text?: unknown; done?: unknown };
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) throw new TicketError("Every subtask needs non-empty text.");
    let id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim().slice(0, 32) : SHORT_ID();
    while (seen.has(id)) id = SHORT_ID();
    seen.add(id);
    return { id, text: text.slice(0, 240), done: rec.done === true };
  });
}

function optionOrigin(value: unknown): OptionOrigin {
  const origin = OPTION_ORIGINS.find((item) => item === value);
  if (!origin) throw new TicketError("Option origin must be upstream or fork.");
  return origin;
}

function sanitizeQuestions(raw: unknown, upstreamSync: boolean): TicketQuestion[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new TicketError("questions must be a non-empty array.");
  if (raw.length > 12) throw new TicketError("At most 12 questions per request.");
  const seenQ = new Set<string>();
  return raw.map((item, qi) => {
    if (!item || typeof item !== "object") throw new TicketError(`Question ${qi + 1} must be an object.`);
    const rec = item as { id?: unknown; prompt?: unknown; options?: unknown; multiSelect?: unknown; multi_select?: unknown };
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim().slice(0, 500) : "";
    if (!prompt) throw new TicketError(`Question ${qi + 1} needs a non-empty prompt.`);
    let id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim().slice(0, 32) : `q${qi + 1}`;
    while (seenQ.has(id)) id = `q${qi + 1}-${SHORT_ID().slice(0, 4)}`;
    seenQ.add(id);

    if (!Array.isArray(rec.options) || rec.options.length < 2) {
      throw new TicketError(`Question "${prompt}" needs at least 2 options.`);
    }
    if (rec.options.length > 10) throw new TicketError(`Question "${prompt}" can have at most 10 options.`);
    const seenOpt = new Set<string>();
    const options: TicketQuestionOption[] = rec.options.map((rawOpt, oi) => {
      if (typeof rawOpt === "string") {
        const label = rawOpt.trim().slice(0, 160);
        if (!label) throw new TicketError(`Question "${prompt}" option ${oi + 1} cannot be empty.`);
        let optId = `o${oi + 1}`;
        while (seenOpt.has(optId)) optId = `o${oi + 1}-${SHORT_ID().slice(0, 4)}`;
        seenOpt.add(optId);
        return { id: optId, label };
      }
      if (!rawOpt || typeof rawOpt !== "object") throw new TicketError(`Question "${prompt}" option ${oi + 1} must be a string or object.`);
      const orec = rawOpt as { id?: unknown; label?: unknown; description?: unknown; origin?: unknown };
      const label = typeof orec.label === "string" ? orec.label.trim().slice(0, 160) : "";
      if (!label) throw new TicketError(`Question "${prompt}" option ${oi + 1} needs a non-empty label.`);
      let optId = typeof orec.id === "string" && orec.id.trim() ? orec.id.trim().slice(0, 32) : `o${oi + 1}`;
      while (seenOpt.has(optId)) optId = `o${oi + 1}-${SHORT_ID().slice(0, 4)}`;
      seenOpt.add(optId);
      const description = typeof orec.description === "string" && orec.description.trim() ? orec.description.trim().slice(0, 240) : undefined;
      const option: TicketQuestionOption = { id: optId, label, ...(description ? { description } : {}) };
      if (orec.origin !== undefined) {
        if (!upstreamSync) throw new TicketError("Option origins are only available on upstream-sync tickets.");
        option.origin = optionOrigin(orec.origin);
      }
      return option;
    });

    const multiSelect = rec.multiSelect === true || rec.multi_select === true;
    return { id, prompt, options, ...(multiSelect ? { multiSelect: true } : {}) };
  });
}

function sanitizeAnswers(questions: readonly TicketQuestion[], raw: unknown): TicketQuestionAnswer[] {
  if (!Array.isArray(raw)) throw new TicketError("answers must be an array.");
  const byId = new Map<string, { selected: string[]; custom?: string }>();
  for (const item of raw) {
    if (!item || typeof item !== "object") throw new TicketError("Each answer must be an object.");
    const rec = item as { questionId?: unknown; selected?: unknown; custom?: unknown };
    const questionId = typeof rec.questionId === "string" ? rec.questionId.trim() : "";
    if (!questionId) throw new TicketError("Each answer needs a questionId.");
    const selected = Array.isArray(rec.selected)
      ? [...new Set(rec.selected.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim()))]
      : [];
    const custom = typeof rec.custom === "string" && rec.custom.trim() ? rec.custom.trim().slice(0, 1500) : undefined;
    byId.set(questionId, { selected, ...(custom ? { custom } : {}) });
  }

  return questions.map((q, qi) => {
    const entry = byId.get(q.id);
    const validIds = new Set(q.options.map((o) => o.id));
    const selected = (entry?.selected ?? []).filter((optId) => {
      if (!validIds.has(optId)) throw new TicketError(`Unknown option "${optId}" for question ${qi + 1}.`);
      return true;
    });
    if (!q.multiSelect && selected.length > 1) {
      throw new TicketError(`Question ${qi + 1} allows only one option.`);
    }
    const custom = entry?.custom;
    if (selected.length === 0 && !custom) {
      throw new TicketError(`Please answer question ${qi + 1}: "${q.prompt}".`);
    }
    return { questionId: q.id, selected, ...(custom ? { custom } : {}) };
  });
}

export interface AskGateQuestionInput {
  id?: string;
  prompt: string;
  options: (string | { id?: string; label: string; description?: string; origin?: OptionOrigin })[];
  multiSelect?: boolean;
  multi_select?: boolean;
}

export interface CreateTicketInput {
  id?: string;
  title: string;
  description?: string;
  status?: TicketStatus;
  priority?: TicketPriority;
  plan?: { id?: string; text: string; done?: boolean }[];
}

export interface UpdateTicketInput {
  title?: string;
  description?: string;
  status?: TicketStatus;
  priority?: TicketPriority;
  position?: number;
  plan?: { id?: string; text: string; done?: boolean }[];
  worktree?: string | null;
  branch?: string | null;
  mergedCommit?: string | null;
  deployedCommit?: string | null;
  deployError?: string | null;
}

export class TicketStore {
  private readonly db: DatabaseSync;
  private readonly bus: Bus;
  private merging?: string;

  constructor(db: DatabaseSync, bus: Bus) {
    this.db = db;
    this.bus = bus;
  }

  list(): TicketMeta[] {
    const rows = this.db.prepare(`SELECT ${ticketFields} FROM tickets ORDER BY position ASC, created_at ASC`).all() as unknown as TicketRow[];
    return rows.map((r) => toMeta(toTicket(r)));
  }

  get(id: string): Ticket | undefined {
    const row = this.db.prepare(`SELECT ${ticketFields} FROM tickets WHERE id = ?`).get(id) as TicketRow | undefined;
    return row ? toTicket(row) : undefined;
  }

  actionable(): TicketMeta[] {
    return this.list().filter(isActionableTicket);
  }

  pendingDeploy(): TicketMeta[] {
    return this.list().filter((t) => t.status === "pending_deploy");
  }

  /** Reserve the ticket across asynchronous Git operations, before mergedCommit is known. */
  beginMerge(id: string): () => void {
    const ticket = this.get(id);
    if (!ticket || ticket.status === "cancelled") throw new TicketError("Тикет отменён или удалён.");
    if (this.merging) throw new TicketError("Слияние уже выполняется.");
    this.merging = id;
    return () => { this.merging = undefined; };
  }

  cancelLearning(runId: number) {
    const row = this.db.prepare("SELECT id FROM tickets WHERE learning_run_id = ? AND status = 'review'").get(runId);
    if (row) return this.finishLearning(String(row.id), runId, null);
  }

  /** Only the job can attach a run. Replaying a pending step reopens the same ticket. */
  requestLearning(runId: number, description: string): Ticket {
    const existing = this.db.prepare("SELECT id FROM tickets WHERE learning_run_id = ?").get(runId);
    if (existing) return this.get(String(existing.id))!;
    return this.insert({ title: "Разрешить анализ уроков LearnHarness №" + runId + "?", description, status: "review" }, runId);
  }

  /** Record the answer and close the card together, without invoking the code review workflow. */
  finishLearning(id: string, runId: number, approved: boolean | null): Ticket | undefined {
    const ticket = this.get(id);
    if (!ticket || ticket.learningRunId !== runId || ticket.status !== "review") return;
    const at = Date.now();
    const text = approved === null ? "Запуск остановлен." : approved ? "Анализ разрешён." : "Анализ отклонён. Диалоги не переданы.";
    ticket.notes.push({ id: SHORT_ID(), at, by: approved === null ? "system" : "user", text });
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare(`UPDATE learning_consents SET approved = ? WHERE run_id = ? AND approved IS NULL
        AND EXISTS (SELECT 1 FROM job_runs WHERE id = ? AND job_id = ? AND status = 'running')`)
        .run(Number(approved), runId, runId, LEARNING_JOB);
      if (!result.changes) {
        this.db.exec("ROLLBACK");
        return;
      }
      const title = "Анализ уроков №" + runId + (approved === null ? " остановлен" : approved ? " разрешён" : " отклонён");
      this.db.prepare("UPDATE tickets SET status = 'done', title = ?, notes = ?, updated_at = ? WHERE id = ?")
        .run(title, JSON.stringify(ticket.notes.slice(-100)), at, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.changed(id);
  }

  create(input: CreateTicketInput): Ticket {
    return this.insert(input);
  }

  deletedEpisodes() {
    return this.db.prepare("SELECT episode_key FROM deleted_episodes").all().map(row => String(row.episode_key));
  }

  episode(key: string) {
    const row = this.db.prepare("SELECT id FROM tickets WHERE episode_key = ?").get(key);
    return row ? this.get(String(row.id)) : undefined;
  }

  createReportTicket(key: string, title: string, description: string, context: string) {
    const existing = this.episode(key);
    if (existing) return existing;
    if (this.db.prepare("SELECT 1 FROM deleted_episodes WHERE episode_key = ?").get(key))
      throw new TicketError("Тикет удалён.");
    return this.insert({ title, description, id: "episode-" + key.replace(":", "-"), status: "queue" },
      undefined, { key, context });
  }

  reportContext(id: string) {
    const row = this.db.prepare("SELECT report_context FROM tickets WHERE id = ?").get(id);
    return typeof row?.report_context === "string" ? row.report_context : undefined;
  }

  private insert(input: CreateTicketInput, learningRunId?: number, link?: { key: string; context: string }): Ticket {
    const title = input.title?.trim();
    if (!title) throw new TicketError("A ticket needs a title.");
    const status = input.status ?? "queue";
    if (status === "cancelled") throw new TicketError("Отменить можно только существующий тикет.");
    if (!isTicketStatus(status)) throw new TicketError(`status must be one of: ${TICKET_STATUSES.join(", ")}.`);
    const priority = input.priority ?? "normal";
    if (!isTicketPriority(priority)) throw new TicketError(`priority must be one of: ${TICKET_PRIORITIES.join(", ")}.`);
    const base = slug(learningRunId ? "learning-review-" + learningRunId : input.id?.trim() || title).slice(0, 48);
    if (!base) throw new TicketError("Pick a title with letters or digits.");
    let id = base;
    if (input.id?.trim()) {
      if (this.get(id)) throw new TicketError(`Ticket "${id}" already exists.`);
    } else {
      let n = 2;
      while (this.get(id)) {
        id = `${base.slice(0, 42)}-${n}`;
        n++;
      }
    }
    const plan = input.plan ? sanitizePlan(input.plan) : [];
    const now = Date.now();
    const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE status = ?").get(status) as { n: number };
    this.db
      .prepare(
        `INSERT INTO tickets (id, title, description, status, priority, position, plan, notes, proofs, created_at, updated_at, learning_run_id, episode_key, report_context)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, ?)`,
      )
      .run(id, title.slice(0, 120), (input.description ?? "").trim().slice(0, 40_000), status, priority, n, JSON.stringify(plan), now, now, learningRunId ?? null, link?.key ?? null, link?.context ?? null);
    return this.changed(id);
  }

  update(id: string, patch: UpdateTicketInput): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (cur.learningRunId) assertEditable(cur);
    if (patch.status && patch.status !== cur.status && (patch.status === "cancelled" || cur.status === "cancelled")) {
      if (Object.entries(patch).some(([field, value]) => field !== "status" && value !== undefined)) {
        throw new TicketError("Меняйте статус отмены отдельно от других полей.");
      }
      if (this.merging === id) throw new TicketError("Слияние уже выполняется.");
      const cancel = patch.status === "cancelled";
      if (cancel && !canCancelTicket(cur)) throw new TicketError("Этот тикет сейчас нельзя отменить.");
      if (!cancel && patch.status !== "queue") throw new TicketError("Сначала верните отменённый тикет в очередь.");
      const at = Date.now();
      const text = cancel ? "Тикет отменён." : "Тикет возвращён в очередь.";
      cur.notes.push({ id: SHORT_ID(), at, by: "system", text });
      // Withdraw every outstanding decision and any previous approval in the same write.
      this.db.prepare("UPDATE tickets SET status = ?, gate = NULL, local_commit = NULL, notes = ?, updated_at = ? WHERE id = ?")
        .run(patch.status, JSON.stringify(cur.notes.slice(-100)), at, id);
      return this.changed(id);
    }
    const title = patch.title !== undefined ? patch.title.trim().slice(0, 120) : cur.title;
    if (!title) throw new TicketError("A ticket needs a title.");
    const description = patch.description !== undefined ? patch.description.slice(0, 40_000) : cur.description;
    const status = patch.status !== undefined ? patch.status : cur.status;
    if (!isTicketStatus(status)) throw new TicketError(`status must be one of: ${TICKET_STATUSES.join(", ")}.`);
    const priority = patch.priority !== undefined ? patch.priority : cur.priority;
    if (!isTicketPriority(priority)) throw new TicketError(`priority must be one of: ${TICKET_PRIORITIES.join(", ")}.`);
    const position = patch.position !== undefined ? Math.max(0, Math.floor(patch.position)) : cur.position;
    const plan = patch.plan !== undefined ? sanitizePlan(patch.plan) : cur.plan;
    const worktree = patch.worktree === null ? null : (patch.worktree ?? cur.worktree ?? null);
    const branch = patch.branch === null ? null : (patch.branch ?? cur.branch ?? null);
    const mergedCommit = patch.mergedCommit === null ? null : (patch.mergedCommit ?? cur.mergedCommit ?? null);
    const deployedCommit = patch.deployedCommit === null ? null : (patch.deployedCommit ?? cur.deployedCommit ?? null);
    const deployError = patch.deployError === null ? null : (patch.deployError ?? cur.deployError ?? null);
    if (status !== cur.status || branch !== (cur.branch ?? null) || worktree !== (cur.worktree ?? null) ||
        mergedCommit !== (cur.mergedCommit ?? null) || title !== cur.title || description !== cur.description) {
      assertEditable(cur);
    }
    const keepRequest = status === "review" && !mergedCommit && branch === (cur.branch ?? null) && worktree === (cur.worktree ?? null);
    this.db
      .prepare(
        `UPDATE tickets
         SET title = ?, description = ?, status = ?, priority = ?, position = ?, plan = ?,
             worktree = ?, branch = ?, merged_commit = ?, deployed_commit = ?, deploy_error = ?, updated_at = ?,
             local_commit = CASE WHEN ? THEN local_commit ELSE NULL END
         WHERE id = ?`,
      )
      .run(title, description, status, priority, position, JSON.stringify(plan), worktree, branch, mergedCommit, deployedCommit, deployError,
        Date.now(), Number(keepRequest), id);
    return this.changed(id);
  }

  setLocalCommit(id: string, request: LocalCommitRequest, note?: string): Ticket {
    const ticket = this.get(id);
    if (!ticket || ticket.status === "cancelled" || ticket.mergedCommit || ticket.gate?.status === "pending") throw new TicketError("The ticket is no longer ready for merge.");
    assertEditable(ticket);
    if (note) ticket.notes.push({ id: SHORT_ID(), at: Date.now(), by: "system", text: note });
    this.db.prepare("UPDATE tickets SET status = 'review', local_commit = ?, notes = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(request), JSON.stringify(ticket.notes.slice(-100)), Date.now(), id);
    return this.changed(id);
  }

  completeResearch(id: string, checkedAt: number, note: string): Ticket {
    // Re-read after the asynchronous Git checks and save the result and status together.
    const cur = this.get(id);
    if (!cur || cur.updatedAt !== checkedAt) throw new TicketError("Ticket changed during verification. Read it again.");
    if (cur.status !== "in_progress" || id.startsWith("upstream-sync-") || cur.localCommit ||
        cur.mergedCommit || cur.deployedCommit || cur.deployError || (cur.gate && cur.gateStatus !== "answered")) {
      throw new TicketError("Only active research without an unresolved decision, approval or deployment can be completed.");
    }
    if (!cur.planTotal || cur.planDone !== cur.planTotal || !note.trim()) {
      throw new TicketError("Finish every research subtask and provide a final note.");
    }
    const now = Date.now();
    const notes = [...cur.notes, { id: SHORT_ID(), at: now, by: "agent", text: note.trim().slice(0, 8000) }].slice(-100);
    this.db.prepare("UPDATE tickets SET status = 'done', notes = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(notes), now, id);
    return this.changed(id);
  }

  addNote(id: string, text: string, by: TicketNote["by"]): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    const clean = text?.trim();
    if (!clean) throw new TicketError("A note needs text.");
    const notes = [...cur.notes, { id: SHORT_ID(), at: Date.now(), by, text: clean.slice(0, 8000) }].slice(-100);
    this.db.prepare("UPDATE tickets SET notes = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(notes), Date.now(), id);
    return this.changed(id);
  }

  addProof(id: string, input: { file: string; caption?: string }, by: TicketProof["by"]): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (!IMAGE_FILE.test(input.file)) throw new TicketError(`Invalid image file "${input.file}".`);
    const proof: TicketProof = {
      id: SHORT_ID(),
      at: Date.now(),
      by,
      file: input.file,
      url: `/images/${input.file}`,
      caption: (input.caption ?? "").trim().slice(0, 240),
    };
    const proofs = [...cur.proofs, proof].slice(-24);
    this.db.prepare("UPDATE tickets SET proofs = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(proofs), Date.now(), id);
    return this.changed(id);
  }

  deleteProof(id: string, proofId: string): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    const proofs = cur.proofs.filter((p) => p.id !== proofId);
    if (proofs.length === cur.proofs.length) throw new TicketError(`No proof "${proofId}" on ticket "${id}".`);
    this.db.prepare("UPDATE tickets SET proofs = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(proofs), Date.now(), id);
    return this.changed(id);
  }

  /** A command request may never replace another outstanding human decision. */
  askGate(id: string, input: { question?: string; questions?: AskGateQuestionInput[]; commit: string; kind?: "approval" | "question"; command?: TicketCommand }): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (cur.status === "cancelled") throw new TicketError("Тикет отменён. Сначала верните его в очередь.");
    assertEditable(cur);
    if (input.command && (cur.gateStatus === "pending" || cur.localCommit || cur.mergedCommit || cur.status === "done" || cur.status === "pending_deploy")) {
      throw new TicketError("Запрос команды доступен только для открытого тикета без другого ожидающего решения.");
    }
    if (cur.localCommit && cur.localCommit.status !== "failed") {
      throw new TicketError("Local changes are waiting for the engineer. Keep the existing approval and worktree.");
    }
    const kind: TicketGateKind = input.command ? "command" : input.kind === "question" ? "question" : "approval";
    const question = (input.question ?? "").trim();
    const questions = input.questions?.length ? sanitizeQuestions(input.questions, id.startsWith(UPSTREAM_TICKET_PREFIX)) : undefined;
    if (kind === "approval" && !question) throw new TicketError("An approval request needs a summary question.");
    if (kind === "question" && !question && !questions?.length) {
      throw new TicketError("A question gate needs structured questions or question text.");
    }
    const commit = input.commit?.trim();
    if (!commit || !COMMIT_SHA.test(commit)) throw new TicketError(`Invalid commit SHA "${input.commit ?? ""}".`);
    const gate: TicketGate = {
      kind,
      status: "pending",
      question: question.slice(0, 3500),
      ...(input.command ? { command: input.command } : {}),
      ...(questions ? { questions } : {}),
      commit,
      askedAt: Date.now(),
    };
    const notePrefix = input.command ? "Requested a one-time command" : kind === "question" ? "Asked developer questions" : "Requested approval";
    const bodyText = kind === "question" ? formatGateQuestions(gate) : gate.question;
    const notes: TicketNote[] = [
      ...cur.notes,
      { id: SHORT_ID(), at: Date.now(), by: "agent" as const, text: `${notePrefix} on commit ${commit.slice(0, 9)}:\n${bodyText}` },
    ].slice(-100);
    this.db
      .prepare("UPDATE tickets SET status = 'review', gate = ?, local_commit = NULL, notes = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(gate), JSON.stringify(notes), Date.now(), id);
    return this.changed(id);
  }

  /** Annotate an existing request without asking again, changing its options or answering it. */
  setOptionOrigins(id: string, askedAt: number, origins: unknown): Ticket {
    const ticket = this.get(id);
    const gate = ticket?.gate;
    if (!id.startsWith(UPSTREAM_TICKET_PREFIX) || ticket?.status !== "review" || gate?.kind !== "question" ||
        gate.status !== "pending" || gate.askedAt !== askedAt || !gate.questions?.length) {
      throw new TicketError("Expected the current pending upstream-sync questions.");
    }
    if (!Array.isArray(origins) || !origins.length) throw new TicketError("Provide option origins to update.");
    const previous = JSON.stringify(gate);
    const seen = new Set<TicketQuestionOption>();
    for (const entry of origins) {
      const question = gate.questions.find((q) => q.id === entry?.questionId);
      const option = question?.options.find((o) => o.id === entry.optionId);
      if (!option || seen.has(option)) throw new TicketError("Unknown or duplicate question option.");
      seen.add(option);
      if (entry.origin === null) delete option.origin;
      else option.origin = optionOrigin(entry.origin);
    }
    const result = this.db.prepare("UPDATE tickets SET gate = ?, updated_at = ? WHERE id = ? AND status = 'review' AND gate = ?")
      .run(JSON.stringify(gate), Date.now(), id, previous);
    if (!result.changes) throw new TicketError("The question request has changed.");
    return this.changed(id);
  }

  /** Consume the key synchronously before any asynchronous check or process launch. */
  decideCommand(id: string, key: string, run: boolean): Ticket {
    const ticket = this.get(id);
    const gate = ticket?.gate;
    if (!ticket || ticket.status !== "review" || gate?.kind !== "command" || !gate.command ||
        gate.status !== "pending" || gate.command.key !== key) throw new TicketError("Запрос команды уже закрыт или обновлён.");
    gate.answeredAt = Date.now();
    gate.status = run ? "running" : "answered";
    if (!run) gate.command.outcome = "declined";
    return this.saveCommand(ticket, "user", run ? "Разрешён однократный запуск команды." : COMMAND_OUTCOMES.declined);
  }

  finishCommand(id: string, key: string, outcome: Exclude<CommandOutcome, "declined">, detail: string): Ticket {
    const ticket = this.get(id);
    const gate = ticket?.gate;
    if (!ticket || gate?.status !== "running" || !gate.command || gate.command.key !== key) {
      throw new TicketError("Запуск команды уже закрыт.");
    }
    gate.status = "answered";
    gate.command.outcome = outcome;
    gate.note = detail;
    return this.saveCommand(ticket, "system", [COMMAND_OUTCOMES[outcome], detail].filter(Boolean).join("\n"));
  }

  private saveCommand(ticket: Ticket, by: TicketNote["by"], text: string): Ticket {
    const gate = ticket.gate!;
    const at = Date.now();
    ticket.notes.push({ id: SHORT_ID(), at, by, text });
    const result = this.db.prepare(
      `UPDATE tickets SET status = ?, gate = ?, notes = ?, updated_at = ?
       WHERE id = ? AND json_extract(gate, '$.command.key') = ? AND json_extract(gate, '$.status') = ?`,
    ).run(gate.status === "running" ? "review" : "queue", JSON.stringify(gate), JSON.stringify(ticket.notes.slice(-100)),
      at, ticket.id, gate.command!.key, by === "user" ? "pending" : "running");
    if (!result.changes) throw new TicketError("Запрос команды уже закрыт или обновлён.");
    return this.changed(ticket.id);
  }

  /** Human-only decision on a pending approval or question gate. */
  answerGate(id: string, decision: GateDecision, note?: string, answers?: TicketQuestionAnswer[]): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (!cur.gate || cur.gate.status !== "pending") throw new TicketError(`Ticket "${id}" has no pending gate request.`);
    assertEditable(cur);
    const kind: TicketGateKind = cur.gate.kind === "question" ? "question" : "approval";
    if (kind === "question" && decision === "approved") {
      throw new TicketError(`Ticket "${id}" is waiting for developer answers, not merge approval. Send your answers instead.`);
    }
    if (kind === "approval" && decision === "answered") {
      throw new TicketError(`Ticket "${id}" is waiting for merge approval ("approved" or "needs_work").`);
    }
    // A Telegram text message can contain 4096 characters, each using up to two UTF-16 code units.
    const cleanNote = note?.trim().slice(0, 8192) || undefined;
    let cleanAnswers: TicketQuestionAnswer[] | undefined;
    if (kind === "question") {
      if (cur.gate.questions?.length && answers !== undefined) {
        cleanAnswers = sanitizeAnswers(cur.gate.questions, answers);
      } else if (!cleanNote) {
        throw new TicketError(`Please include your answers for ticket "${id}".`);
      }
    }
    const savedStatus: GateDecision = kind === "question" ? "answered" : decision;
    const gate: TicketGate = {
      ...cur.gate,
      kind,
      status: savedStatus,
      answeredAt: Date.now(),
      ...(cleanAnswers ? { answers: cleanAnswers } : {}),
      ...(cleanNote ? { note: cleanNote } : {}),
    };
    // Answered questions and Needs work return the card to Queue while waking the agent immediately.
    const nextStatus: TicketStatus = savedStatus === "approved" ? cur.status : "queue";
    const formattedAnswers = kind === "question" ? formatGateAnswers(cur.gate.questions, cleanAnswers, cleanNote) : cleanNote;
    const summary =
      kind === "question"
        ? `Developer answered questions on commit ${gate.commit.slice(0, 9)}:\n${formattedAnswers}`
        : savedStatus === "approved"
          ? `Approved merge & deploy for commit ${gate.commit.slice(0, 9)}${cleanNote ? `: ${cleanNote}` : ""}`
          : `Needs work on commit ${gate.commit.slice(0, 9)}${cleanNote ? `: ${cleanNote}` : ""}`;
    const notes: TicketNote[] = [...cur.notes, { id: SHORT_ID(), at: Date.now(), by: "user" as const, text: summary }].slice(-100);
    this.db
      .prepare("UPDATE tickets SET status = ?, gate = ?, notes = ?, updated_at = ? WHERE id = ?")
      .run(nextStatus, JSON.stringify(gate), JSON.stringify(notes), Date.now(), id);
    return this.changed(id);
  }

  markMergedPendingDeploy(id: string, mergedCommit: string, reason: string): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (cur.status === "cancelled") throw new TicketError("Тикет отменён.");
    const notes: TicketNote[] = [
      ...cur.notes,
      { id: SHORT_ID(), at: Date.now(), by: "system" as const, text: `Merged ${mergedCommit.slice(0, 9)} to base branch. Waiting to deploy: ${reason}` },
    ].slice(-100);
    this.db
      .prepare(
        `UPDATE tickets
         SET status = 'pending_deploy', worktree = NULL, branch = NULL, merged_commit = ?, deploy_error = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(mergedCommit, reason.slice(0, 1000), JSON.stringify(notes), Date.now(), id);
    return this.changed(id);
  }

  markDeployed(ids: string[], deployedCommit: string, summary?: string): Ticket[] {
    const unique = [...new Set(ids)];
    const updated: Ticket[] = [];
    for (const id of unique) {
      const cur = this.get(id);
      if (!cur || cur.status === "cancelled") continue;
      const notes: TicketNote[] = [
        ...cur.notes,
        { id: SHORT_ID(), at: Date.now(), by: "system" as const, text: summary ?? `Deployed commit ${deployedCommit.slice(0, 9)} to MacBook.` },
      ].slice(-100);
      this.db
        .prepare(
          `UPDATE tickets
           SET status = 'done', worktree = NULL, branch = NULL, merged_commit = COALESCE(merged_commit, ?),
               deployed_commit = ?, deploy_error = NULL, notes = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(deployedCommit, deployedCommit, JSON.stringify(notes), Date.now(), id);
      updated.push(this.changed(id));
    }
    return updated;
  }

  delete(id: string): void {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (!cur.learningRunId || cur.status !== "done") assertEditable(cur);
    this.db.prepare("DELETE FROM tickets WHERE id = ?").run(id);
    this.bus.emit({ type: "ticket.deleted", id });
    this.bus.changed();
  }

  private changed(id: string): Ticket {
    const ticket = this.get(id)!;
    this.bus.emit({ type: "ticket", ticket });
    this.bus.changed();
    return ticket;
  }
}
