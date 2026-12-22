// Normalize pi-durable entries plus live generation state into renderable transcript items. The browser, the CLI and
// GET /v1/agent/transcript all use this, so every client stitches tool calls and results the same way.
import type {
  WireAssistantMessage,
  WireEntry,
  WireMessage,
  WireToolResultMessage,
  WireUsage,
  WireUsageState,
} from "./wire.ts";

export type ToolStatus = "pending" | "running" | "done" | "error";

export interface ToolCallView {
  callId: string;
  name: string;
  args: unknown;
  status: ToolStatus;
  /** Live output while running. */
  output?: string;
  /** Result text once the result entry exists. */
  result?: string;
  details?: unknown;
  durationMs?: number;
}

export type AssistantBlockView =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; call: ToolCallView };

/** Where a user turn came from when it was not typed in the chat. */
export interface InputSource {
  /** cron: a cron prompt. page: a page button. subagent: a subagent's task, or its answer coming back. job: a job step
   * handing work to the agent. team: a team message from another member, or the engineer, in a conversation. */
  type: "cron" | "page" | "subagent" | "job" | "answer" | "team";
  /** The cron job's name, the page's title, the subagent's name, the job's name, or "Lead in C-3". */
  label: string;
  id: string;
  /** team: who sent it, a member id or "engineer". */
  from?: string;
}

/** The label a source shows with: "Cron Morning pulse", "Subagent Funnel analyst". */
export const sourceLabel = (source: InputSource): string =>
  `${{ cron: "Cron", page: "Page", subagent: "Subagent", job: "Job", answer: "Answer", team: "From" }[source.type]} ${source.label}`;

export type TranscriptItem =
  | { kind: "user"; id: number; text: string; source?: InputSource; images?: string[] }
  | {
      kind: "assistant";
      id: number | "live";
      streaming: boolean;
      blocks: AssistantBlockView[];
      error?: string;
      model?: string;
      usage?: WireUsage;
    }
  | { kind: "tool"; id: string; call: ToolCallView }
  | { kind: "event"; id: number; entryKind: string; text: string; note?: string };

export interface LiveTool {
  name: string;
  status: "pending" | "running" | "done";
  output: string;
  args?: unknown;
}

const isAssistant = (m: WireMessage): m is WireAssistantMessage => m.role === "assistant";
const isToolResult = (m: WireMessage): m is WireToolResultMessage => m.role === "toolResult";

export function messageText(message: WireMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : "")).join("");
}

export function assistantError(message: WireAssistantMessage): string | undefined {
  if (message.errorMessage) return message.errorMessage;
  if (message.stopReason === "aborted") return "Stopped. The partial answer is kept.";
  if (message.stopReason === "error") return "The provider request failed.";
  return undefined;
}

/** Input entries TSF writes with their own kind: a cron run, a button in a page, a subagent's task or report, a job step. */
export function inputSource(entry: WireEntry): InputSource | undefined {
  const data = (entry.data ?? {}) as {
    ticketId?: string;
    jobId?: string;
    name?: string;
    pageId?: string;
    title?: string;
    subagentId?: string;
    runId?: number;
    conversationId?: string;
    role?: string;
    from?: string;
  };
  if (entry.kind === "tsf.team")
    return { type: "team", label: `${data.role ?? data.from ?? "team"} in ${data.conversationId ?? "a conversation"}`, id: data.conversationId ?? "", ...(data.from ? { from: data.from } : {}) };
  if (entry.kind === "tsf.cron") return { type: "cron", label: data.name ?? data.jobId ?? "cron", id: data.jobId ?? "" };
  if (entry.kind === "tsf.page") return { type: "page", label: data.title ?? data.pageId ?? "page", id: data.pageId ?? "" };
  if (entry.kind === "tsf.answer") return { type: "answer", label: data.title ?? data.ticketId ?? "answer", id: data.ticketId ?? "" };
  if (entry.kind === "tsf.subagent" || entry.kind === "tsf.subagent-report")
    return { type: "subagent", label: data.name ?? data.subagentId ?? "subagent", id: data.subagentId ?? "" };
  if (entry.kind === "tsf.subagent-last-turn") return { type: "subagent", label: "Time is up", id: data.subagentId ?? "" };
  if (entry.kind === "tsf.job" || entry.kind === "tsf.job-report") return { type: "job", label: data.name ?? data.jobId ?? "job", id: String(data.runId ?? data.jobId ?? "") };
  return undefined;
}

/** Images attached to a chat message, as the URLs the UI shows: /images/<file>. */
function inputImages(entry: WireEntry): string[] | undefined {
  const files = (entry.data as { images?: unknown } | undefined)?.images;
  return Array.isArray(files) && files.length ? files.filter((f): f is string => typeof f === "string").map((f) => `/images/${f}`) : undefined;
}

/** The text a person typed or the cron prompt, without the wrapper the model sees. */
function inputText(entry: WireEntry): string {
  const data = entry.data as { text?: unknown } | undefined;
  if (typeof data?.text === "string") return data.text;
  return (entry.model ?? []).map(messageText).join("\n");
}

const isInput = (entry: WireEntry) =>
  entry.kind === "pi.user" || (entry.kind.startsWith("tsf.") && (entry.model ?? []).some((m) => m.role === "user"));

function eventText(entry: WireEntry): string {
  const data = entry.data as { text?: unknown } | undefined;
  if (typeof data?.text === "string") return data.text;
  if (entry.kind === "pi.reset") return "New context. Earlier messages stay stored.";
  if (entry.kind === "pi.compaction") return "Context compacted. Earlier messages stay stored.";
  return entry.kind;
}

export function toTranscript(
  entries: readonly WireEntry[],
  live?: WireAssistantMessage,
  tools: ReadonlyMap<string, LiveTool> = new Map(),
): TranscriptItem[] {
  const results = new Map<string, WireToolResultMessage>();
  const callIds = new Set<string>();
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (entry.kind === "pi.tool-result" && isToolResult(message)) results.set(message.toolCallId, message);
      if (entry.kind === "pi.assistant" && isAssistant(message))
        for (const block of message.content) if (block.type === "toolCall") callIds.add(block.id);
    }
  }
  if (live) for (const block of live.content) if (block.type === "toolCall") callIds.add(block.id);

  const toolView = (id: string, name: string, args: unknown): ToolCallView => {
    const result = results.get(id);
    const running = tools.get(id);
    if (result)
      return {
        callId: id,
        name,
        args,
        status: result.isError ? "error" : "done",
        result: messageText(result),
        details: result.details,
        durationMs: result.durationMs,
      };
    return { callId: id, name, args, status: running?.status === "running" ? "running" : "pending", output: running?.output || undefined };
  };

  const assistantBlocks = (message: WireAssistantMessage): AssistantBlockView[] =>
    message.content.flatMap((block): AssistantBlockView[] => {
      if (block.type === "text") return block.text ? [{ type: "text", text: block.text }] : [];
      if (block.type === "thinking") return block.thinking ? [{ type: "thinking", text: block.thinking }] : [];
      return [{ type: "tool", call: toolView(block.id, block.name, block.arguments) }];
    });

  const items: TranscriptItem[] = [];
  for (const entry of entries) {
    if (entry.kind === "pi.system" || entry.kind === "pi.tool-result") continue;
    if (isInput(entry)) {
      const source = inputSource(entry);
      const images = inputImages(entry);
      items.push({ kind: "user", id: entry.id, text: inputText(entry), ...(source ? { source } : {}), ...(images ? { images } : {}) });
    } else if (entry.kind === "pi.assistant") {
      const messages = (entry.model ?? []).filter(isAssistant);
      items.push({
        kind: "assistant",
        id: entry.id,
        streaming: false,
        blocks: messages.flatMap(assistantBlocks),
        error: messages.map(assistantError).find(Boolean),
        model: messages[0]?.model,
        usage: messages[0]?.usage,
      });
    } else {
      items.push({
        kind: "event",
        id: entry.id,
        entryKind: entry.kind,
        text: eventText(entry),
        note: entry.model?.length ? (entry.model ?? []).map(messageText).join("\n") : undefined,
      });
    }
  }
  if (live) items.push({ kind: "assistant", id: "live", streaming: true, blocks: assistantBlocks(live), model: live.model });
  for (const [callId, tool] of tools)
    if (tool.status !== "done" && !callIds.has(callId)) items.push({ kind: "tool", id: callId, call: toolView(callId, tool.name, tool.args) });
  return items;
}

export function toMarkdown(items: readonly TranscriptItem[]): string {
  const out: string[] = [];
  for (const item of items) {
    if (item.kind === "user")
      out.push(
        `### ${item.source ? sourceLabel(item.source).replace(" ", ": ") : "You"} (#${item.id})\n\n${item.text}` +
          (item.images ?? []).map((url) => `\n\n![image](${url})`).join(""),
      );
    else if (item.kind === "assistant") {
      const parts = item.blocks.map((block) =>
        block.type === "text"
          ? block.text
          : block.type === "thinking"
            ? `> thinking: ${block.text.replaceAll("\n", " ").slice(0, 400)}`
            : `- \`${block.call.name}\` ${block.call.status}${block.call.result ? `\n\n\`\`\`\n${block.call.result.slice(0, 2000)}\n\`\`\`` : ""}`,
      );
      if (item.error) parts.push(`> ${item.error}`);
      out.push(`### Agent (${item.id === "live" ? "working" : `#${item.id}`})\n\n${parts.join("\n\n")}`);
    } else if (item.kind === "tool") out.push(`- \`${item.call.name}\` ${item.call.status}`);
    else out.push(`_${item.text}_`);
  }
  return out.join("\n\n") + "\n";
}

/** Text of the last assistant entry. */
export function lastAssistantText(entries: readonly WireEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind !== "pi.assistant") continue;
    const text = (entry.model ?? []).filter(isAssistant).map(messageText).join("").trim();
    if (text) return text;
  }
  return undefined;
}

/** Tokens the model read for its latest answer: input plus cache. The context bar shows this. */
export function contextTokens(entries: readonly WireEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind === "pi.compaction" || entry.kind === "pi.reset") return 0;
    if (entry.kind !== "pi.assistant") continue;
    const m = (entry.model ?? []).find(isAssistant);
    if (m?.usage && m.stopReason !== "error") return m.usage.input + m.usage.cacheRead + m.usage.cacheWrite + m.usage.output;
  }
  return 0;
}

export function sumCost(state?: WireUsageState): number {
  let total = 0;
  for (const u of Object.values(state?.models ?? {})) total += u.cost?.total ?? 0;
  for (const u of Object.values(state?.tools ?? {})) total += u.cost?.total ?? 0;
  return total;
}
