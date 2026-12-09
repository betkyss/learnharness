// Traces, costs and tokens. A projector turns every committed agent entry into rows: one run per input (a chat message,
// a cron run, a page button, a subagent's task, a job step) and one step per model answer or tool result inside it.
// Model calls outside agent runs (the classifier model, tool summaries) are aux calls, counted in spend too. Queries
// feed Settings > Traces.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { CommitChange, EntryRecord, Harness } from "@earendil-works/pi-durable";
import {
  clip,
  inputSource,
  messageText,
  qualifiedModelId,
  type TraceDetail,
  type TraceRun,
  type TracesPage,
  type TracesQuery,
  type TraceSource,
  type TraceStatus,
  type TraceStep,
  type UsageToday,
  type WireEntry,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";

interface RunRow {
  id: number;
  conversation_id: number;
  source: TraceSource;
  label: string;
  prompt: string;
  started_at: number;
  ended_at: number;
  status: TraceStatus;
  turns: number;
  tool_calls: number;
  errors: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  models: string;
}

interface StepRow {
  id: number;
  run_id: number;
  kind: "model" | "tool";
  name: string;
  at: number;
  duration_ms: number | null;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cost: number;
  is_error: number;
  preview: string;
  args: string | null;
  thinking_chars: number | null;
  stop_reason: string | null;
}

const toRun = (r: RunRow): TraceRun => ({
  id: r.id,
  conversationId: r.conversation_id,
  source: r.source,
  label: r.label,
  prompt: r.prompt,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  status: r.status,
  turns: r.turns,
  toolCalls: r.tool_calls,
  errors: r.errors,
  tokens: { input: r.input, output: r.output, cacheRead: r.cache_read, cacheWrite: r.cache_write },
  cost: r.cost,
  models: JSON.parse(r.models) as string[],
});

const toStep = (s: StepRow): TraceStep => ({
  id: s.id,
  runId: s.run_id,
  kind: s.kind,
  name: s.name,
  at: s.at,
  ...(s.duration_ms === null ? {} : { durationMs: s.duration_ms }),
  ...(s.kind === "model"
    ? { tokens: { input: s.input ?? 0, output: s.output ?? 0, cacheRead: s.cache_read ?? 0, cacheWrite: s.cache_write ?? 0 } }
    : {}),
  cost: s.cost,
  isError: !!s.is_error,
  preview: s.preview,
  ...(s.args ? { args: s.args } : {}),
  ...(s.thinking_chars ? { thinkingChars: s.thinking_chars } : {}),
  ...(s.stop_reason ? { stopReason: s.stop_reason } : {}),
});

const STATUS_OF: Record<string, TraceStatus> = { stop: "done", length: "done", toolUse: "running", error: "error", aborted: "aborted" };

export class TraceStore {
  private readonly db: DatabaseSync;
  private readonly log: LoggerLike;
  /** Arguments of tool calls seen in answers, until their results arrive. */
  private args = new Map<string, string>();
  /** Every model answer that came back as an error passes its provider and message here; the factory flips a refused
   * provider to unauthorized. Set once the auth service exists. */
  onModelError?: (provider: string, message: string) => void;

  constructor(db: DatabaseSync, log: LoggerLike) {
    this.db = db;
    this.log = log;
  }

  /** Project committed entries from the harness. Returns a stop function. */
  start(harness: Harness, onChange: () => void): () => void {
    const queue: EntryRecord[] = [];
    let scheduled = false;
    const drain = () => {
      scheduled = false;
      let changed = false;
      while (queue.length) {
        try {
          changed = this.project(queue.shift()!) || changed;
        } catch (error) {
          this.log.error("traces.project_failed", { error: String(error) });
        }
      }
      if (changed) onChange();
    };
    const stop = harness.subscribeCommits((publication) => {
      const entries = publication.changes
        .filter((c: CommitChange): c is Extract<CommitChange, { type: "entry" }> => c.type === "entry")
        .map((c) => c.value)
        .sort((a, b) => (a.id as number) - (b.id as number));
      if (!entries.length) return;
      queue.push(...entries);
      if (!scheduled) {
        scheduled = true;
        setImmediate(drain);
      }
    });
    return () => {
      stop();
      drain();
    };
  }

  /** One entry; returns true when a run changed. */
  project(entry: EntryRecord): boolean {
    const id = entry.id as number;
    const conversationId = entry.conversationId as number;
    const wire = entry as unknown as WireEntry;
    const message = entry.model?.[0];
    if ((entry.kind === "pi.user" || entry.kind.startsWith("tsf.")) && message?.role === "user") {
      const source = inputSource(wire);
      const text = typeof (entry.data as { text?: unknown })?.text === "string" ? (entry.data as { text: string }).text : messageText(message as never);
      const at = (message as { timestamp?: number }).timestamp ?? Date.now();
      this.db
        .prepare(
          "INSERT OR IGNORE INTO runs (id, conversation_id, source, label, prompt, started_at, ended_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'running')",
        )
        .run(id, conversationId, source?.type ?? "chat", source?.label ?? "You", clip(text, 4000), at, at);
      return true;
    }
    const runId = (this.db.prepare("SELECT MAX(id) id FROM runs WHERE conversation_id = ? AND id < ?").get(conversationId, id) as { id: number | null }).id;
    if (runId === null) return false;
    if (entry.kind === "pi.assistant" && message?.role === "assistant") {
      const m = message as AssistantMessage;
      const u = m.usage;
      const model = qualifiedModelId(m.model, m.provider || undefined);
      if (m.errorMessage && m.provider) this.onModelError?.(m.provider, m.errorMessage);
      for (const block of m.content) if (block.type === "toolCall") this.args.set(block.id, clip(JSON.stringify(block.arguments ?? {}), 2000));
      const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
      const thinking = m.content.filter((b) => b.type === "thinking").reduce((n, b) => n + ((b as { thinking: string }).thinking?.length ?? 0), 0);
      const calls = m.content.filter((b) => b.type === "toolCall").map((b) => (b as { name: string }).name);
      const preview = text.trim() ? clip(text.trim(), 1200) : calls.length ? `Calls ${calls.join(", ")}` : (m.errorMessage ?? "");
      const at = m.timestamp ?? Date.now();
      const isError = m.stopReason === "error";
      this.db
        .prepare(
          `INSERT OR IGNORE INTO steps (id, run_id, kind, name, at, duration_ms, input, output, cache_read, cache_write, cost, is_error, preview, thinking_chars, stop_reason)
           VALUES (?, ?, 'model', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, runId, model, at, m.durationMs ?? null, u.input, u.output, u.cacheRead, u.cacheWrite, u.cost.total, isError ? 1 : 0, preview, thinking, m.stopReason);
      const run = this.db.prepare("SELECT models FROM runs WHERE id = ?").get(runId) as { models: string };
      const models = JSON.parse(run.models) as string[];
      if (!models.includes(model)) models.push(model);
      this.db
        .prepare(
          `UPDATE runs SET turns = turns + 1, input = input + ?, output = output + ?, cache_read = cache_read + ?, cache_write = cache_write + ?,
             cost = cost + ?, errors = errors + ?, models = ?, status = ?, ended_at = MAX(ended_at, ?) WHERE id = ?`,
        )
        .run(u.input, u.output, u.cacheRead, u.cacheWrite, u.cost.total, isError ? 1 : 0, JSON.stringify(models), STATUS_OF[m.stopReason] ?? "done", at + (m.durationMs ?? 0), runId);
      return true;
    }
    if (entry.kind === "pi.tool-result" && message?.role === "toolResult") {
      const m = message as ToolResultMessage;
      const at = m.timestamp ?? Date.now();
      const cost = m.usage?.cost.total ?? 0;
      this.db
        .prepare(
          `INSERT OR IGNORE INTO steps (id, run_id, kind, name, at, duration_ms, cost, is_error, preview, args) VALUES (?, ?, 'tool', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, runId, m.toolName, at, m.durationMs ?? null, cost, m.isError ? 1 : 0, clip(messageText(m as never), 1200), this.args.get(m.toolCallId) ?? null);
      this.args.delete(m.toolCallId);
      this.db
        .prepare("UPDATE runs SET tool_calls = tool_calls + 1, errors = errors + ?, cost = cost + ?, ended_at = MAX(ended_at, ?) WHERE id = ?")
        .run(m.isError ? 1 : 0, cost, at + (m.durationMs ?? 0), runId);
      return true;
    }
    return false;
  }

  /** Runs still marked running after a restart or an abort: the agent is idle, so they ended. */
  settle(conversationId: number): void {
    this.db.prepare("UPDATE runs SET status = 'aborted' WHERE conversation_id = ? AND status = 'running'").run(conversationId);
  }

  latest(conversationId: number): TraceRun | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE conversation_id = ? ORDER BY id DESC LIMIT 1").get(conversationId) as RunRow | undefined;
    return row ? toRun(row) : undefined;
  }

  /** Usage since midnight: runs, tool calls, tokens and the mean length of finished runs. */
  today(now = new Date()): UsageToday {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const r = this.db
      .prepare(
        `SELECT COUNT(*) runs, COALESCE(SUM(tool_calls), 0) tool_calls, COALESCE(SUM(input), 0) input, COALESCE(SUM(output), 0) output,
          COALESCE(SUM(cache_read), 0) cache_read, COALESCE(SUM(cache_write), 0) cache_write,
          COALESCE(AVG(CASE WHEN status != 'running' THEN ended_at - started_at END), 0) avg_ms
         FROM runs WHERE started_at >= ?`,
      )
      .get(midnight) as { runs: number; tool_calls: number; input: number; output: number; cache_read: number; cache_write: number; avg_ms: number };
    return {
      runs: r.runs,
      toolCalls: r.tool_calls,
      tokens: { input: r.input, output: r.output, cacheRead: r.cache_read, cacheWrite: r.cache_write },
      avgDurationMs: Math.round(r.avg_ms),
    };
  }

  spend(now = new Date()): { today: number; total: number } {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const sum = (sql: string, ...args: SQLInputValue[]) => (this.db.prepare(sql).get(...args) as { c: number }).c;
    const today = sum("SELECT COALESCE(SUM(cost), 0) c FROM runs WHERE started_at >= ?", midnight) + sum("SELECT COALESCE(SUM(cost), 0) c FROM aux_calls WHERE at >= ?", midnight);
    const total = sum("SELECT COALESCE(SUM(cost), 0) c FROM runs") + sum("SELECT COALESCE(SUM(cost), 0) c FROM aux_calls");
    return { today, total };
  }

  /** Dollars one run spent, by its input entry id. */
  runCost(id: number): number {
    return (this.db.prepare("SELECT cost FROM runs WHERE id = ?").get(id) as { cost: number } | undefined)?.cost ?? 0;
  }

  /** Dollars one conversation spent: a subagent's budget is checked against this. */
  spendOf(conversationId: number): number {
    return (this.db.prepare("SELECT COALESCE(SUM(cost), 0) c FROM runs WHERE conversation_id = ?").get(conversationId) as { c: number }).c;
  }

  /** A model call outside an agent run: the classifier model or a tool summary. */
  recordAux(call: { kind: "classifier" | "summary"; caller: string; model: string; cost: number; ms: number; detail?: string }): void {
    this.db
      .prepare("INSERT INTO aux_calls (kind, caller, model, at, ms, cost, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(call.kind, call.caller, call.model, Date.now(), Math.round(call.ms), call.cost, call.detail ?? "");
  }

  page(query: TracesQuery = {}): TracesPage {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (query.hours && query.hours > 0) {
      where.push("r.started_at >= ?");
      params.push(Date.now() - query.hours * 3600_000);
    }
    if (query.source) {
      where.push("r.source = ?");
      params.push(query.source);
    }
    if (query.status) {
      where.push("r.status = ?");
      params.push(query.status);
    }
    if (query.q?.trim()) {
      where.push("(r.prompt LIKE ? OR r.label LIKE ? OR r.id IN (SELECT run_id FROM steps WHERE name LIKE ? OR preview LIKE ?))");
      const like = `%${query.q.trim()}%`;
      params.push(like, like, like, like);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);
    const runs = (this.db.prepare(`SELECT * FROM runs r ${w} ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as unknown as RunRow[]).map(toRun);
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) runs, COALESCE(SUM(cost),0) cost, COALESCE(SUM(input),0) input, COALESCE(SUM(output),0) output,
           COALESCE(SUM(cache_read),0) cache_read, COALESCE(SUM(cache_write),0) cache_write, COALESCE(SUM(tool_calls),0) tool_calls,
           COALESCE(SUM(errors),0) errors, COALESCE(AVG(CASE WHEN status != 'running' THEN ended_at - started_at END),0) avg_ms
         FROM runs r ${w}`,
      )
      .get(...params) as Record<string, number>;
    const byModel = this.db
      .prepare(
        `SELECT s.name model, COUNT(DISTINCT s.run_id) runs, COALESCE(SUM(s.cost),0) cost,
           COALESCE(SUM(s.input + s.output + s.cache_read + s.cache_write),0) tokens
         FROM steps s JOIN runs r ON r.id = s.run_id ${w ? `${w} AND` : "WHERE"} s.kind = 'model' GROUP BY s.name ORDER BY cost DESC`,
      )
      .all(...params) as unknown as TracesPage["stats"]["byModel"];
    const byTool = (
      this.db
        .prepare(
          `SELECT s.name name, COUNT(*) calls, SUM(s.is_error) errors, COALESCE(AVG(s.duration_ms),0) avg_ms
           FROM steps s JOIN runs r ON r.id = s.run_id ${w ? `${w} AND` : "WHERE"} s.kind = 'tool' GROUP BY s.name ORDER BY calls DESC`,
        )
        .all(...params) as { name: string; calls: number; errors: number; avg_ms: number }[]
    ).map((t) => ({ name: t.name, calls: t.calls, errors: t.errors, avgMs: Math.round(t.avg_ms) }));
    const bySource = this.db
      .prepare(`SELECT source, COUNT(*) runs, COALESCE(SUM(cost),0) cost FROM runs r ${w} GROUP BY source ORDER BY runs DESC`)
      .all(...params) as unknown as TracesPage["stats"]["bySource"];
    const auxSince = query.hours && query.hours > 0 ? Date.now() - query.hours * 3600_000 : 0;
    const byKind = this.db
      .prepare("SELECT kind, COUNT(*) calls, COALESCE(SUM(cost),0) cost FROM aux_calls WHERE at >= ? GROUP BY kind ORDER BY calls DESC")
      .all(auxSince) as unknown as TracesPage["stats"]["aux"]["byKind"];
    return {
      stats: {
        runs: totals.runs,
        cost: totals.cost,
        tokens: { input: totals.input, output: totals.output, cacheRead: totals.cache_read, cacheWrite: totals.cache_write },
        toolCalls: totals.tool_calls,
        errors: totals.errors,
        avgDurationMs: Math.round(totals.avg_ms),
        byModel,
        byTool,
        bySource,
        aux: { calls: byKind.reduce((n, k) => n + k.calls, 0), cost: byKind.reduce((n, k) => n + k.cost, 0), byKind },
      },
      runs,
      total: totals.runs,
    };
  }

  detail(id: number): TraceDetail | undefined {
    const run = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | undefined;
    if (!run) return undefined;
    const steps = this.db.prepare("SELECT * FROM steps WHERE run_id = ? ORDER BY id").all(id) as unknown as StepRow[];
    return { run: toRun(run), steps: steps.map(toStep) };
  }
}
