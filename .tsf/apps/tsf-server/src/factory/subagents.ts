// Specialized subagents: one-off durable agents for one task. Each gets its own pi-durable conversation with its own
// tier, specialization (system prompt), extensions and tools, and a budget of dollars and minutes. Code owns the budget:
// the subagent sees what it has spent and how long it has run (check_spend, check_time, and a budget line in its prompt
// that turns into "wrap up now" at 80%), and the service stops it at 100%. When it answers, the answer is stored and,
// when asked, posted to the factory agent as a message. A restart picks every running subagent up where it was.
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { AssistantEntry, type Conversation, type EntryId, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  DEFAULT_SUBAGENTS,
  SUBAGENT_BLOCKED_EXTENSIONS,
  clip,
  duration,
  isGrade,
  isThinking,
  lastAssistantText,
  messageText,
  providerLabel,
  providerOf,
  tierLabel,
  toTranscript,
  usd,
  type Grade,
  type SubagentInfo,
  type SubagentParent,
  type SubagentSpec,
  type SubagentStatus,
  type SubagentStopReason,
  type Thinking,
  type TranscriptItem,
  type WireEntry,
  type WireMessage,
} from "@tsf/shared";
import { loadPrompt, type DurableHarness, type LoggerLike, type ModelCatalog } from "#durable";
import type { Config } from "../config.ts";
import { clampThinking } from "./agent.ts";
import type { AuthService } from "./auth.ts";
import type { Bus } from "./bus.ts";
import type { ExtensionEntry } from "./deps.ts";
import type { SettingsStore } from "./settings.ts";
import type { TraceStore } from "./traces.ts";

/** Time to wrap up: 60% of the time (a slow call can take a fifth of it) or 80% of the money. */
export const wrapUp = (b: Budget): boolean => b.elapsedMs / b.maxMs >= 0.6 || b.spend / b.maxSpend >= 0.8;

export class SubagentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubagentError";
  }
}

/** The extension every subagent runs with first: its basics, its budget, check_spend and check_time. */
export const SUBAGENT_BASE = "subagent";
/** pi-durable's read, write, edit and bash: what a subagent runs when nothing else is asked for. */
export const CODING = "coding-tools";

interface Spec {
  isolated?: boolean;
  prompt: string;
  systemPrompt?: string;
  model: Grade;
  thinking: Thinking;
  extensions: string[];
  tools: string[];
  maxSpend: number;
  maxMs: number;
  notify: boolean;
}

interface Row {
  n: number;
  id: string;
  request: string;
  name: string;
  conversation_id: number;
  submission_id: number | null;
  status: SubagentStatus;
  stop_reason: SubagentStopReason | null;
  spec: string;
  parent: string;
  started_at: number;
  ended_at: number | null;
  result: string | null;
  warned: number;
}

/** How far through its budget a subagent is: the larger of spend and time, from 0. */
export interface Budget {
  spend: number;
  maxSpend: number;
  elapsedMs: number;
  maxMs: number;
  /** 0 to 1 (or more): the larger of spend and time used. */
  used: number;
}

export interface SubagentDeps {
  config: Config;
  log: LoggerLike;
  bus: Bus;
  catalog: ModelCatalog;
  auth: AuthService;
  settings: SettingsStore;
  traces: TraceStore;
}

/** The text of a settled submission's answer. */
export async function answerOf(durable: DurableHarness, answer: unknown): Promise<string> {
  const entry = await durable.harness.commit((tx) => tx.entry(AssistantEntry, answer as EntryId), durable.ctx);
  return (entry?.model ?? []).map((m) => messageText(m as WireMessage)).join("").trim();
}

export class SubagentService {
  private readonly deps: SubagentDeps;
  private readonly db: DatabaseSync;
  private durable?: DurableHarness;
  private entries: readonly ExtensionEntry[] = [];
  private report?: (info: SubagentInfo) => Promise<void>;
  /** Running subagents by id: their TTL timers and the callbacks waiting for them. */
  private live = new Map<string, { timer?: ReturnType<typeof setTimeout>; waiters: (() => void)[] }>();
  /** Subagents in their last turn after the time limit, by conversation: their tools are blocked until they answer. */
  private lastTurns = new Set<number>();
  private byConversationId = new Map<number, string>();
  private stopping = false;

  constructor(deps: SubagentDeps, db: DatabaseSync) {
    this.deps = deps;
    this.db = db;
  }

  /** Wire in the harness once it is open, then pick up every subagent that was running before a restart. */
  attach(durable: DurableHarness, entries: readonly ExtensionEntry[], report: (info: SubagentInfo) => Promise<void>): void {
    this.durable = durable;
    this.entries = entries;
    this.report = report;
    for (const line of this.db.prepare("SELECT * FROM subagents").all() as unknown as Row[]) this.byConversationId.set(line.conversation_id, line.id);
    for (const row of this.db.prepare("SELECT * FROM subagents WHERE status = 'running'").all() as unknown as Row[]) this.follow(row.id);
  }

  // ---------------------------------------------------------------- reading

  private row(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM subagents WHERE id = ?").get(id) as Row | undefined;
  }

  private info(row: Row): SubagentInfo & { isolated?: boolean } {
    const spec = JSON.parse(row.spec) as Spec;
    return {
      ...(spec.isolated ? { isolated: true } : {}),
      id: row.id,
      name: row.name,
      conversationId: row.conversation_id,
      status: row.status,
      ...(row.stop_reason ? { stopReason: row.stop_reason } : {}),
      model: spec.model,
      thinking: spec.thinking,
      extensions: spec.extensions,
      tools: spec.tools,
      maxSpend: spec.maxSpend,
      maxMs: spec.maxMs,
      spend: this.deps.traces.spendOf(row.conversation_id),
      startedAt: row.started_at,
      ...(row.ended_at ? { endedAt: row.ended_at } : {}),
      prompt: spec.prompt,
      ...(spec.systemPrompt ? { systemPrompt: spec.systemPrompt } : {}),
      ...(row.result ? { result: row.result } : {}),
      parent: JSON.parse(row.parent) as SubagentParent,
      notify: spec.notify,
      warned: !!row.warned,
    };
  }

  list(limit = 30): SubagentInfo[] {
    return (this.db.prepare("SELECT * FROM subagents ORDER BY n DESC LIMIT ?").all(limit) as unknown as Row[]).map((r) => this.info(r));
  }

  /** The agent's other subagents still at work, the ones whose answers come back as messages too. */
  reporting(except: string): SubagentInfo[] {
    return (this.db.prepare("SELECT * FROM subagents WHERE status = 'running' ORDER BY n").all() as unknown as Row[])
      .map((r) => this.info(r))
      .filter((i) => i.notify && i.id !== except);
  }

  byRequest(request: string) {
    const row = this.db.prepare("SELECT id FROM subagents WHERE request = ?").get(request);
    return row && this.get(String(row.id));
  }

  get(id: string): SubagentInfo | undefined {
    const row = this.row(id);
    return row ? this.info(row) : undefined;
  }

  /** The subagent a conversation belongs to: how check_spend, check_time and the budget line find their own. */
  byConversation(conversationId: number) {
    const id = this.byConversationId.get(conversationId);
    const row = id ? this.row(id) : undefined;
    return row ? this.info(row) : undefined;
  }

  budget(info: SubagentInfo): Budget {
    const elapsedMs = (info.endedAt ?? Date.now()) - info.startedAt;
    return { spend: info.spend, maxSpend: info.maxSpend, elapsedMs, maxMs: info.maxMs, used: Math.max(info.spend / info.maxSpend, elapsedMs / info.maxMs) };
  }

  /** "$0.04 of $0.25 (16%), 1m 10s of 10m (12%)": the budget as the subagent and people read it. */
  budgetLine(info: SubagentInfo): string {
    const b = this.budget(info);
    const pct = (n: number) => `${Math.round(n * 100)}%`;
    return `${usd(b.spend)} of ${usd(b.maxSpend)} spent (${pct(b.spend / b.maxSpend)}), ${duration(b.elapsedMs) || "0s"} of ${duration(b.maxMs)} used (${pct(b.elapsedMs / b.maxMs)})`;
  }

  async transcript(id: string): Promise<TranscriptItem[]> {
    const row = this.row(id);
    if (!row || !this.durable) return [];
    const conversation = await this.durable.harness.conversation(row.conversation_id as never, this.durable.ctx);
    if (!conversation) return [];
    const view = await conversation.viewState(this.durable.ctx);
    try {
      return toTranscript(JSON.parse(JSON.stringify(view.value.entries)) as WireEntry[]);
    } finally {
      view.dispose();
    }
  }

  // ---------------------------------------------------------------- starting

  /** The extensions a subagent may pick: on for the factory agent, and not blocked. */
  allowedExtensions(): ExtensionEntry[] {
    const off = new Set(this.deps.settings.get().agent.disabledExtensions);
    return this.entries.filter(
      (e) => !e.subagentOnly && !(SUBAGENT_BLOCKED_EXTENSIONS as readonly string[]).includes(e.extension.name) && (e.locked || !off.has(e.extension.name)),
    );
  }

  /** Start one. `request` makes it idempotent: the same request returns the same subagent. */
  async run(input: SubagentSpec, parent: SubagentParent, request: string, isolated = false): Promise<SubagentInfo> {
    if (!this.durable) throw new SubagentError("Subagents start once the factory is open.");
    const existing = this.db.prepare("SELECT * FROM subagents WHERE request = ?").get(request) as Row | undefined;
    if (existing) return this.info(existing);
    const conf = this.deps.settings.get();
    const defaults = { ...DEFAULT_SUBAGENTS, ...conf.subagents };
    const name = input.name?.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) throw new SubagentError("A subagent needs a name: two to four words that say what it specializes in.");
    if (!input.prompt?.trim()) throw new SubagentError("A subagent needs a prompt: the one task it does, with what done looks like.");
    const running = (this.db.prepare("SELECT COUNT(*) n FROM subagents WHERE status = 'running'").get() as { n: number }).n;
    if (running >= defaults.maxRunning)
      throw new SubagentError(`${running} subagents are running and the limit is ${defaults.maxRunning}. Wait for one with subagent_read, or raise subagents.maxRunning.`);

    const model = input.model ?? defaults.model;
    if (!isGrade(model)) throw new SubagentError(`model is a grade: S+, S, S-, A+, A, A-, B+, B, B-, C+ or C.`);
    const line = conf.models.stack.find((r) => r.grade === model);
    if (!line) throw new SubagentError(`The model stack has no ${model} row. Pick one of: ${conf.models.stack.map((r) => r.grade).join(", ")}.`);
    const provider = providerOf(line);
    if (this.deps.config.provider !== "faux" && !this.deps.auth.isConfigured(provider)) {
      const known = this.deps.auth.providers().find((p) => p.id === provider);
      const hint =
        provider === "openrouter"
          ? "Add OPENROUTER_API_KEY to the codebase root .env and restart, or pick a subagent grade on a connected subscription."
          : known?.keyEnv
            ? `Add ${known.keyEnv} to the codebase root .env and restart, or pick a subagent grade on a connected provider.`
            : `Sign in under Settings > Model, run: tsf auth login ${provider}, or pick a subagent grade on a connected provider.`;
      throw new SubagentError(`${tierLabel(model)} uses ${providerLabel(provider, known?.name)}, which is not connected. ${hint}`);
    }
    const thinkingAsked = input.thinking ?? defaults.thinking;
    if (!isThinking(thinkingAsked)) throw new SubagentError("thinking must be off, minimal, low, medium, high, xhigh or max.");
    const info = this.deps.catalog.info(line.model, provider);
    if (this.deps.config.provider !== "faux" && !info) {
      throw new SubagentError(`${tierLabel(model)} is unavailable on ${providerLabel(provider)}. Pick another model in Settings > Model or choose another subagent grade.`);
    }
    const thinking = clampThinking(thinkingAsked, info?.thinkingLevels ?? []);

    const allowed = this.allowedExtensions();
    // "coding" reads naturally; the extension pi-durable ships is named coding-tools.
    const picked = isolated ? [] : [...new Set((input.extensions?.length ? input.extensions : [CODING]).map((n) => (n === "coding" ? CODING : n)))];
    for (const ext of picked)
      if (!allowed.some((e) => e.extension.name === ext))
        throw new SubagentError(`A subagent cannot run the "${ext}" extension. It may pick from: ${allowed.map((e) => e.extension.name).join(", ")}.`);
    const base = this.entries.find((e) => e.extension.name === SUBAGENT_BASE);
    if (!base) throw new SubagentError("The subagent base extension is not installed.");
    const extensions = [base, ...picked.map((n) => allowed.find((e) => e.extension.name === n)!)];

    // Tools: a subset of what the factory agent may call, plus the subagent's own budget tools.
    const offTools = new Set(conf.agent.disabledTools);
    const available = extensions.flatMap((e) => (e.extension.tools ?? []) as ToolRegistration[]).filter((t) => !offTools.has(t.name));
    const baseTools = (base.extension.tools ?? []) as ToolRegistration[];
    let tools: ToolRegistration[] | undefined;
    if (input.tools?.length) {
      const unknown = input.tools.filter((t) => !available.some((a) => a.name === t));
      if (unknown.length) throw new SubagentError(`Not available to this subagent: ${unknown.join(", ")}. Its extensions offer: ${available.map((t) => t.name).join(", ")}.`);
      tools = [...new Map([...baseTools, ...available.filter((t) => input.tools!.includes(t.name))].map((t) => [t.name, t])).values()];
    } else if (available.length !== extensions.flatMap((e) => e.extension.tools ?? []).length) tools = available;

    const maxSpend = input.maxSpend ?? defaults.maxSpend;
    if (!(typeof maxSpend === "number" && maxSpend > 0 && maxSpend <= 25)) throw new SubagentError("max_spend is dollars, more than 0 and at most 25.");
    const maxMinutes = input.maxMinutes ?? defaults.maxMinutes;
    if (!(typeof maxMinutes === "number" && maxMinutes > 0 && maxMinutes <= 240)) throw new SubagentError("max_minutes is more than 0 and at most 240.");
    const spec: Spec = {
      ...(isolated ? { isolated } : {}),
      prompt: input.prompt.trim(),
      ...(input.systemPrompt?.trim() ? { systemPrompt: input.systemPrompt.trim() } : {}),
      model,
      thinking,
      extensions: extensions.map((e) => e.extension.name),
      tools: input.tools?.length ? (tools ?? []).map((t) => t.name) : [],
      maxSpend,
      maxMs: Math.round(maxMinutes * 60_000),
      notify: !isolated && (input.notify ?? parent.kind === "agent"),
    };

    const { harness, ctx } = this.durable;
    const cwd = conf.workspace === "root" ? this.deps.config.paths.rootDir : this.deps.config.paths.tsfDir;
    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: {
          model: this.deps.catalog.ref(line.model, provider),
          thinkingLevel: thinking,
          extensions: extensions.map((e) => e.extension),
          tools: tools ?? null,
          instructions: spec.systemPrompt ?? null,
          cwd,
        },
      },
      ctx,
    );
    const conversationId = conversation.id as number;
    const startedAt = Date.now();
    const { lastInsertRowid } = this.db
      .prepare(
        "INSERT INTO subagents (id, request, name, conversation_id, status, spec, parent, started_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)",
      )
      .run(`new-${crypto.randomUUID()}`, request, name, conversationId, JSON.stringify(spec), JSON.stringify(parent), startedAt);
    const id = `sa-${lastInsertRowid}`;
    this.db.prepare("UPDATE subagents SET id = ? WHERE n = ?").run(id, lastInsertRowid);
    this.byConversationId.set(conversationId, id);

    const content = isolated ? spec.prompt : loadPrompt(join(this.deps.config.promptsDir, "agents"), "subagent", "USER_PROMPT_task.md", {
      name,
      task: spec.prompt,
      max_spend: usd(spec.maxSpend),
      max_time: duration(spec.maxMs),
    });
    const submission = await conversation.submit(
      { type: "input", content, whenBusy: "followUp", requestId: `subagent:${id}`, entry: { kind: "tsf.subagent", data: { subagentId: id, name, text: spec.prompt } } },
      ctx,
    );
    this.db.prepare("UPDATE subagents SET submission_id = ? WHERE id = ?").run(submission.id as number, id);
    this.deps.log.info("subagent.started", { id, name, model, conversationId, maxSpend, maxMs: spec.maxMs, parent: parent.kind });
    this.follow(id);
    this.deps.bus.changed();
    return this.get(id)!;
  }

  // ---------------------------------------------------------------- running

  /** Watch one running subagent until it settles: its answer, its time limit and its spend. */
  private follow(id: string): void {
    const row = this.row(id);
    if (!row || row.status !== "running" || !this.durable || this.live.has(id)) return;
    const spec = JSON.parse(row.spec) as Spec;
    const left = Math.max(0, row.started_at + spec.maxMs - Date.now());
    const entry: { timer?: ReturnType<typeof setTimeout>; waiters: (() => void)[] } = { waiters: [] };
    entry.timer = setTimeout(() => void this.lastTurn(id), left);
    this.live.set(id, entry);
    void (async () => {
      const { harness, ctx } = this.durable!;
      if (row.submission_id === null) {
        // Created but never submitted: the process stopped in between.
        return this.finish(id, "failed", "The subagent was created but its task was never sent.", "restart");
      }
      const submission = await harness.submission(row.submission_id as never, ctx);
      if (!submission) return this.finish(id, "failed", "Its task is gone from the agent database.");
      const record = await submission.wait(ctx);
      // In its last turn the first run was ended on purpose: the last turn's own submission carries the answer.
      if (this.row(id)?.status !== "running" || this.lastTurns.has(row.conversation_id)) return;
      if (record.status === "done" && record.answer !== undefined)
        return this.finish(id, "done", await answerOf(this.durable!, record.answer), this.lastTurns.has(row.conversation_id) ? "time" : undefined);
      return this.finish(id, "failed", `Unanswered: ${(record as { reason?: string }).reason ?? record.status}`);
    })().catch((error) => {
      if (this.stopping) return;
      this.deps.log.error("subagent.follow_failed", { id, error: String(error) });
      void this.finish(id, "failed", String(error));
    });
  }

  /** True while a subagent's conversation is in its last turn: the subagent base extension blocks its tools. */
  inLastTurn(conversationId: number): boolean {
    return this.lastTurns.has(conversationId);
  }

  /**
   * At the time limit: one last turn to answer with what it has, its tools blocked, then a hard stop. The running
   * request is ended first, so a request that hangs (or a long tool) cannot eat the turn; the answer comes from a fresh
   * request over everything it found. Spend has no last turn: code owns the money.
   */
  private async lastTurn(id: string): Promise<void> {
    const row = this.row(id);
    const live = this.live.get(id);
    if (!row || row.status !== "running" || !this.durable || !live) return;
    if (this.lastTurns.has(row.conversation_id)) return void this.stop(id, "time");
    const spec = JSON.parse(row.spec) as Spec;
    if (spec.isolated) return void this.stop(id, "time");
    const graceMs = Math.round(Math.min(60_000, Math.max(5_000, spec.maxMs * 0.25)));
    this.lastTurns.add(row.conversation_id);
    live.timer = setTimeout(() => void this.stop(id, "time"), graceMs);
    this.deps.log.info("subagent.last_turn", { id, graceMs });
    try {
      const { ctx } = this.durable;
      const conversation = await this.conversation(row.conversation_id);
      if (!conversation) return void this.stop(id, "time");
      await conversation.abort(ctx).catch((error: unknown) => this.deps.log.warn("subagent.abort_failed", { id, error: String(error) }));
      const last = await conversation.submit(
        {
          type: "input",
          content: loadPrompt(join(this.deps.config.promptsDir, "agents"), "subagent", "USER_PROMPT_last_turn.md", {}),
          whenBusy: "followUp",
          requestId: `subagent-last-turn:${id}`,
          entry: { kind: "tsf.subagent-last-turn", data: { subagentId: id, text: "Time is up: answer now." } },
        },
        ctx,
      );
      const record = await last.wait(ctx);
      if (this.row(id)?.status !== "running") return;
      if (record.status === "done" && record.answer !== undefined) return this.finish(id, "done", await answerOf(this.durable, record.answer), "time");
    } catch (error) {
      this.deps.log.warn("subagent.last_turn_failed", { id, error: String(error) });
      void this.stop(id, "time");
    }
  }

  /** Called on every factory change: stop a running subagent whose spend reached its budget, and flag the wrap-up. */
  check(): void {
    for (const id of this.live.keys()) {
      const info = this.get(id);
      if (!info || info.status !== "running") continue;
      if (info.spend >= info.maxSpend) void this.stop(id, "budget");
      else if (!info.warned && wrapUp(this.budget(info))) {
        this.db.prepare("UPDATE subagents SET warned = 1 WHERE id = ?").run(id);
        this.deps.log.info("subagent.wrap_up", { id, budget: this.budgetLine(info) });
      }
    }
  }

  /** Stop a running subagent: its partial answer is kept. */
  async stop(id: string, reason: SubagentStopReason): Promise<SubagentInfo> {
    const line = this.row(id);
    if (!line) throw new SubagentError(`No subagent "${id}".`);
    if (line.status !== "running" || !this.durable) return this.info(line);
    // Mark it first, before any await: the abort settles its submission, and that path must not count as an answer,
    // and a second stop while this one runs must find it stopped.
    this.db.prepare("UPDATE subagents SET status = 'stopped', stop_reason = ? WHERE id = ?").run(reason, id);
    const conversation = await this.conversation(line.conversation_id);
    try {
      await conversation?.abort(this.durable.ctx);
    } catch (err) {
      this.deps.log.warn("subagent.abort_failed", { id, error: String(err) });
    }
    const said = await this.lastText(line.conversation_id);
    const why = { budget: "it reached its spend limit", time: "it reached its time limit", engineer: "the engineer stopped it", agent: "the agent stopped it", restart: "a restart cut it off" }[reason];
    await this.finish(id, "stopped", `Stopped because ${why}.${said ? ` Last it said: ${said}` : ""}`, reason, true);
    return this.get(id)!;
  }

  private async conversation(id: number): Promise<Conversation | undefined> {
    return this.durable?.harness.conversation(id as never, this.durable.ctx);
  }

  private async lastText(conversationId: number): Promise<string | undefined> {
    const conversation = await this.conversation(conversationId);
    if (!conversation || !this.durable) return undefined;
    const view = await conversation.viewState(this.durable.ctx);
    try {
      const text = lastAssistantText(JSON.parse(JSON.stringify(view.value.entries)) as WireEntry[]);
      return text ? clip(text, 2000) : undefined;
    } finally {
      view.dispose();
    }
  }

  private async finish(id: string, status: SubagentStatus, result: string, reason?: SubagentStopReason, force = false): Promise<void> {
    const row = this.row(id);
    if (!row || (row.status !== "running" && !force)) return;
    this.db
      .prepare("UPDATE subagents SET status = ?, stop_reason = COALESCE(?, stop_reason), result = ?, ended_at = ? WHERE id = ?")
      .run(status, reason ?? null, (JSON.parse(row.spec) as Spec).isolated ? result : clip(result, 20_000), Date.now(), id);
    // Traces take in the last commits on the next tick: let them land so the spend read below is final.
    for (let i = 0; i < 2; i++) await new Promise((r) => setImmediate(r));
    const live = this.live.get(id);
    clearTimeout(live?.timer);
    this.live.delete(id);
    this.lastTurns.delete(row.conversation_id);
    for (const fn of live?.waiters ?? []) fn();
    const info = this.get(id)!;
    this.deps.log.info("subagent.finished", { id, status, reason, spend: info.spend, ms: (info.endedAt ?? Date.now()) - info.startedAt });
    this.deps.bus.changed();
    if (info.notify && this.report && !this.stopping)
      await this.report(info).catch((error) => this.deps.log.error("subagent.report_failed", { id, error: String(error) }));
  }

  /** Wait until a subagent settles, or up to `ms`. */
  async wait(id: string, ms: number): Promise<SubagentInfo> {
    const info = this.get(id);
    if (!info) throw new SubagentError(`No subagent "${id}".`);
    if (info.status !== "running" || ms <= 0) return info;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      const live = this.live.get(id);
      if (!live) return resolve();
      live.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return this.get(id)!;
  }

  close(): void {
    this.stopping = true;
    for (const { timer } of this.live.values()) clearTimeout(timer);
    this.live.clear();
  }
}
