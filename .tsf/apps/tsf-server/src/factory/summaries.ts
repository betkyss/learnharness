// Tool Summary: while the extension is on, a cheap fast model (settings.json toolSummary.model, Lightweight C+ by default)
// sums up the factory agent's tool calls in one line, every N calls (toolSummary.every), and the agent panel shows that
// line instead of the raw calls. A run's last calls are summed up when it answers. Summaries are stored, so a reload
// never pays for one twice, and their cost counts in spend as aux calls.
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { CommitChange, Harness } from "@earendil-works/pi-durable";
import { clip, messageText, providerOf, qualifiedModelId, type ToolSummary, type ToolSummaryTotal } from "@tsf/shared";
import { loadPrompt } from "#durable";
import { clampThinking } from "./agent.ts";
import type { FactoryDeps } from "./deps.ts";

export const TOOL_SUMMARY = "tool-summary";

interface Call {
  callId: string;
  name: string;
  args: string;
  result: string;
  isError: boolean;
}

interface Row {
  id: number;
  conversation_id: number;
  call_ids: string;
  text: string;
  model: string;
  cost: number;
  at: number;
}

const toSummary = (r: Row): ToolSummary => ({
  id: r.id,
  conversationId: r.conversation_id,
  callIds: JSON.parse(r.call_ids) as string[],
  text: r.text,
  model: r.model,
  cost: r.cost,
  at: r.at,
});

/** Without a model (the faux provider): name what ran. */
function plainSummary(calls: Call[]): string {
  const names = [...new Set(calls.map((c) => c.name))];
  const failed = calls.filter((c) => c.isError).length;
  return `Ran ${names.join(", ")}${calls.length > names.length ? ` (${calls.length} calls)` : ""}${failed ? `, ${failed} failed` : ""}.`;
}

export class ToolSummaryService {
  private readonly deps: () => FactoryDeps;
  private readonly db: DatabaseSync;
  private args = new Map<string, { name: string; args: string }>();
  private pending: Call[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(deps: () => FactoryDeps, db: DatabaseSync) {
    this.deps = deps;
    this.db = db;
  }

  /** The summarizer's system prompt as shipped: the default prompt, run unless settings turn the custom one on. */
  shippedPrompt(): string {
    return loadPrompt(join(this.deps().config.promptsDir, "agents"), "tool-summary", "SYSTEM_PROMPT.md", {});
  }

  enabled(): boolean {
    return !this.deps().settings.get().agent.disabledExtensions.includes(TOOL_SUMMARY);
  }

  list(conversationId: number, limit = 400): ToolSummary[] {
    return (this.db.prepare("SELECT * FROM tool_summaries WHERE conversation_id = ? ORDER BY id DESC LIMIT ?").all(conversationId, limit) as unknown as Row[])
      .map(toSummary)
      .reverse();
  }

  /** What every summary so far has cost, across conversations. */
  total(): ToolSummaryTotal {
    const row = this.db.prepare("SELECT COALESCE(SUM(cost), 0) AS cost, COUNT(*) AS count FROM tool_summaries").get() as { cost: number; count: number };
    return { cost: row.cost, count: row.count };
  }

  /** Follow the factory agent's commits: tool results queue up, every N make a summary, an answer flushes the rest. */
  start(harness: Harness, conversationId: number): () => void {
    return harness.subscribeCommits((publication) => {
      for (const change of publication.changes as CommitChange[]) {
        if (change.type !== "entry" || (change.value.conversationId as number) !== conversationId) continue;
        const entry = change.value;
        const message = entry.model?.[0];
        if (entry.kind === "pi.assistant" && message?.role === "assistant") {
          const m = message as AssistantMessage;
          const calls = m.content.filter((b) => b.type === "toolCall");
          for (const b of calls) this.args.set(b.id, { name: b.name, args: clip(JSON.stringify(b.arguments ?? {}), 600) });
          if (!calls.length) this.flush(conversationId, true);
        } else if (entry.kind === "pi.tool-result" && message?.role === "toolResult") {
          const m = message as ToolResultMessage;
          const call = this.args.get(m.toolCallId);
          this.args.delete(m.toolCallId);
          if (!this.enabled()) continue;
          this.pending.push({ callId: m.toolCallId, name: m.toolName, args: call?.args ?? "{}", result: clip(messageText(m as never), 900), isError: m.isError });
          this.flush(conversationId, false);
        } else if (entry.kind === "pi.reset") this.pending = [];
      }
    });
  }

  private flush(conversationId: number, all: boolean): void {
    const every = this.deps().settings.get().toolSummary.every;
    while (this.pending.length >= every || (all && this.pending.length)) {
      const chunk = this.pending.splice(0, all ? Math.min(every, this.pending.length) : every);
      this.queue = this.queue.then(() => this.summarize(conversationId, chunk)).catch((error) => this.deps().log.warn("tool_summary.failed", { error: String(error) }));
    }
  }

  private async summarize(conversationId: number, calls: Call[]): Promise<void> {
    const deps = this.deps();
    if (this.db.prepare("SELECT 1 FROM tool_summaries WHERE first_call = ?").get(calls[0].callId)) return;
    const started = performance.now();
    let text = plainSummary(calls);
    let model = "none";
    let cost = 0;
    const settings = deps.settings.get();
    const row = settings.models.stack.find((r) => r.grade === settings.toolSummary.model) ?? settings.models.stack.at(-1)!;
    const provider = providerOf(row);
    const piModel =
      deps.config.provider === "faux" || !deps.auth.isConfigured(provider) ? undefined : deps.catalog.model(row.model, provider);
    if (piModel) {
      const agents = join(deps.config.promptsDir, "agents");
      const custom = settings.toolSummary.custom ? settings.toolSummary.prompt.trim() : "";
      const systemPrompt = custom || this.shippedPrompt();
      const content = loadPrompt(agents, "tool-summary", "USER_PROMPT_summarize.md", {
        count: String(calls.length),
        calls: calls.map((c, i) => `${i + 1}. ${c.name}${c.isError ? " (failed)" : ""}\n   arguments: ${c.args}\n   result: ${c.result.replace(/\n/g, "\n   ")}`).join("\n"),
      });
      const info = deps.catalog.info(row.model, provider);
      const ask = () =>
        deps.catalog.models.completeSimple(
          piModel,
          { systemPrompt, messages: [{ role: "user", content, timestamp: Date.now() }] },
          { maxTokens: 1200, reasoning: clampThinking(settings.toolSummary.thinking, info?.thinkingLevels ?? []) as never },
        );
      const lineOf = (r: Awaited<ReturnType<typeof ask>>) =>
        r.content
          .filter((b) => b.type === "text")
          .map((b) => (b as { text: string }).text)
          .join("")
          .trim()
          .split("\n")
          .find((l) => l.trim());
      // A provider hiccup or an answer spent on thinking gets one retry before the plain fallback line.
      let reply = await ask();
      if (!lineOf(reply) || reply.stopReason === "error") {
        const errMsg = (reply as { errorMessage?: string }).errorMessage;
        if (reply.stopReason === "error" && errMsg) deps.auth.providerError(provider, errMsg);
        deps.log.warn("tool_summary.retry", { stopReason: reply.stopReason, error: errMsg });
        reply = await ask();
        const retryErr = (reply as { errorMessage?: string }).errorMessage;
        if (reply.stopReason === "error" && retryErr) deps.auth.providerError(provider, retryErr);
      }
      const said = lineOf(reply);
      if (said && reply.stopReason !== "error") text = clip(said.replace(/^[-*\s"]+|["\s]+$/g, ""), 200);
      model = qualifiedModelId(reply.model || row.model, provider);
      cost = reply.usage?.cost?.total ?? 0;
      deps.traces.recordAux({ kind: "summary", caller: "tool summary", model, cost, ms: performance.now() - started, detail: calls.map((c) => c.name).join(", ") });
    }
    const { lastInsertRowid } = this.db
      .prepare("INSERT OR IGNORE INTO tool_summaries (conversation_id, call_ids, first_call, text, model, cost, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(conversationId, JSON.stringify(calls.map((c) => c.callId)), calls[0].callId, text, model, cost, Date.now());
    const saved = this.db.prepare("SELECT * FROM tool_summaries WHERE id = ?").get(lastInsertRowid) as Row | undefined;
    if (saved) deps.bus.emit({ type: "toolSummary", summary: toSummary(saved) });
  }

  /** Let summaries still being written finish. */
  async settle(): Promise<void> {
    await this.queue;
  }
}
