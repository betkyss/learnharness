// TicketStore: Kanban tickets in tsf.sqlite. Every change streams the full ticket as a `ticket` frame for whoever has
// it open and triggers a fresh state frame for the board.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  isActionableTicket,
  isTicketPriority,
  isTicketStatus,
  slug,
  type GateDecision,
  type Ticket,
  type TicketGate,
  type TicketGateKind,
  type TicketMeta,
  type TicketNote,
  type TicketPriority,
  type TicketProof,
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
  merged_commit: string | null;
  deployed_commit: string | null;
  deploy_error: string | null;
  created_at: number;
  updated_at: number;
}

const SHORT_ID = () => randomBytes(4).toString("hex");
const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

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
    ...(gate ? { gate, gateStatus: gate.status, gateKind: gate.kind ?? "approval" } : {}),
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
    ...(t.gateStatus ? { gateStatus: t.gateStatus } : {}),
    ...(t.gateKind ? { gateKind: t.gateKind } : {}),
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

  constructor(db: DatabaseSync, bus: Bus) {
    this.db = db;
    this.bus = bus;
  }

  list(): TicketMeta[] {
    const rows = this.db.prepare("SELECT * FROM tickets ORDER BY position ASC, created_at ASC").all() as unknown as TicketRow[];
    return rows.map((r) => toMeta(toTicket(r)));
  }

  get(id: string): Ticket | undefined {
    const row = this.db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as TicketRow | undefined;
    return row ? toTicket(row) : undefined;
  }

  actionable(): TicketMeta[] {
    return this.list().filter(isActionableTicket);
  }

  pendingDeploy(): TicketMeta[] {
    return this.list().filter((t) => t.status === "pending_deploy");
  }

  create(input: CreateTicketInput): Ticket {
    const title = input.title?.trim();
    if (!title) throw new TicketError("A ticket needs a title.");
    const status = input.status ?? "queue";
    if (!isTicketStatus(status)) throw new TicketError(`status must be one of: ${TICKET_STATUSES.join(", ")}.`);
    const priority = input.priority ?? "normal";
    if (!isTicketPriority(priority)) throw new TicketError(`priority must be one of: ${TICKET_PRIORITIES.join(", ")}.`);
    const base = slug(input.id?.trim() || title).slice(0, 48);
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
        `INSERT INTO tickets (id, title, description, status, priority, position, plan, notes, proofs, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)`,
      )
      .run(id, title.slice(0, 120), (input.description ?? "").trim().slice(0, 40_000), status, priority, n, JSON.stringify(plan), now, now);
    return this.changed(id);
  }

  update(id: string, patch: UpdateTicketInput): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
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
    this.db
      .prepare(
        `UPDATE tickets
         SET title = ?, description = ?, status = ?, priority = ?, position = ?, plan = ?,
             worktree = ?, branch = ?, merged_commit = ?, deployed_commit = ?, deploy_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(title, description, status, priority, position, JSON.stringify(plan), worktree, branch, mergedCommit, deployedCommit, deployError, Date.now(), id);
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

  /** Record a non-blocking approval or question gate pinned to a commit SHA and move the ticket to Review. */
  askGate(id: string, input: { question: string; commit: string; kind?: TicketGateKind }): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    const question = input.question?.trim();
    if (!question) throw new TicketError("A gate request needs a question.");
    const commit = input.commit?.trim();
    if (!commit || !COMMIT_SHA.test(commit)) throw new TicketError(`Invalid commit SHA "${input.commit ?? ""}".`);
    const kind: TicketGateKind = input.kind === "question" ? "question" : "approval";
    const gate: TicketGate = { kind, status: "pending", question: question.slice(0, 3500), commit, askedAt: Date.now() };
    const notePrefix = kind === "question" ? "Asked developer questions" : "Requested approval";
    const notes: TicketNote[] = [
      ...cur.notes,
      { id: SHORT_ID(), at: Date.now(), by: "agent" as const, text: `${notePrefix} on commit ${commit.slice(0, 9)}: ${gate.question}` },
    ].slice(-100);
    this.db
      .prepare("UPDATE tickets SET status = 'review', gate = ?, notes = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(gate), JSON.stringify(notes), Date.now(), id);
    return this.changed(id);
  }

  /** Human-only decision on a pending approval or question gate. */
  answerGate(id: string, decision: GateDecision, note?: string): Ticket {
    const cur = this.get(id);
    if (!cur) throw new TicketError(`No ticket "${id}".`);
    if (!cur.gate || cur.gate.status !== "pending") throw new TicketError(`Ticket "${id}" has no pending gate request.`);
    const kind: TicketGateKind = cur.gate.kind === "question" ? "question" : "approval";
    if (kind === "question" && decision === "approved") {
      throw new TicketError(`Ticket "${id}" is waiting for developer answers, not merge approval. Send your answers instead.`);
    }
    const cleanNote = note?.trim().slice(0, 4000);
    if (kind === "question" && !cleanNote) {
      throw new TicketError(`Please include your answers for ticket "${id}".`);
    }
    const gate: TicketGate = {
      ...cur.gate,
      kind,
      status: decision,
      answeredAt: Date.now(),
      ...(cleanNote ? { note: cleanNote } : {}),
    };
    const nextStatus: TicketStatus = decision === "needs_work" ? "in_progress" : cur.status;
    const summary =
      kind === "question"
        ? `Developer answered questions on commit ${gate.commit.slice(0, 9)}: ${cleanNote}`
        : decision === "approved"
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
      if (!cur) continue;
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
