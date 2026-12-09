// Tool Summary: a cheap, fast model sums up the agent's tool calls in one line, every N calls, so the agent panel reads
// as work done instead of raw calls. The raw calls stay one click away.
import type { Grade, Thinking } from "./models.ts";

export interface ToolSummary {
  id: number;
  conversationId: number;
  /** The tool calls it covers, in order. */
  callIds: string[];
  text: string;
  /** The model id that wrote it. */
  model: string;
  cost: number;
  at: number;
}

/** settings.json `toolSummary`. */
export interface ToolSummarySettings {
  /** Summarize every N tool calls (1 to 10). A run's last calls are summed up when it ends. */
  every: number;
  /** The grade that writes the summaries. */
  model: Grade;
  /** Thinking for each summary: low keeps them quick. */
  thinking: Thinking;
  /** Display only: how many lines a summary shows in the agent panel before it is cut off (1 to 5). The summarizer's prompt never sees it. */
  lines: number;
  /** The one custom prompt, kept while the default runs; empty when there is none. */
  prompt: string;
  /** true runs `prompt`; false runs the default prompt (prompt_engineering/agents/tool-summary/SYSTEM_PROMPT.md). */
  custom: boolean;
}

export const DEFAULT_TOOL_SUMMARY: ToolSummarySettings = { every: 1, model: "C+", thinking: "low", lines: 1, prompt: "", custom: false };
export const TOOL_SUMMARY_PROMPT_MAX = 4000;
export const TOOL_SUMMARY_LINES_MAX = 5;

/** What every tool summary so far has cost. */
export interface ToolSummaryTotal {
  cost: number;
  count: number;
}
