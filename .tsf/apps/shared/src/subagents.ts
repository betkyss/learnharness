// Specialized subagents: one-off durable agents the factory agent (or a job, or the engineer) starts for one task. Each
// runs in its own conversation with its own tier, prompt and tools, inside a spend and time budget, then returns its
// answer and is done. Persistent agent teams are a later level; these never outlive their task.
import type { Grade, Thinking } from "./models.ts";

export type SubagentStatus = "running" | "done" | "failed" | "stopped";

/** Why a subagent stopped before it answered. */
export type SubagentStopReason = "budget" | "time" | "engineer" | "agent" | "restart";

/** Who started a subagent: the factory agent with subagent_run, a durable job step, or a person in the UI or CLI. */
export interface SubagentParent {
  kind: "agent" | "job" | "user";
  /** The job run id, for a job step. */
  id?: string;
}

export interface SubagentInfo {
  /** "sa-<n>". */
  id: string;
  name: string;
  conversationId: number;
  status: SubagentStatus;
  stopReason?: SubagentStopReason;
  model: Grade;
  thinking: Thinking;
  /** The extensions it runs with (subagent is always first). */
  extensions: string[];
  /** The tools it may call; empty means every tool of its extensions. */
  tools: string[];
  /** Dollars it may spend before code stops it. */
  maxSpend: number;
  /** Milliseconds it may run before code stops it. */
  maxMs: number;
  /** Dollars spent so far, from traces. */
  spend: number;
  startedAt: number;
  endedAt?: number;
  /** The task it was given. */
  prompt: string;
  /** Its specialization: the system prompt it runs with after the subagent basics. */
  systemPrompt?: string;
  /** The answer, or the last thing it said before it stopped. */
  result?: string;
  parent: SubagentParent;
  /** Post the answer to the factory agent as a message when it finishes. */
  notify: boolean;
  /** The 80% wrap-up nudge went out. */
  warned: boolean;
}

/** Defaults for new subagents (settings.json `subagents`), used when a call leaves a field out. */
export interface SubagentDefaults {
  model: Grade;
  thinking: Thinking;
  /** Dollars per subagent. */
  maxSpend: number;
  /** Minutes per subagent. */
  maxMinutes: number;
  /** How many may run at once. */
  maxRunning: number;
}

export const DEFAULT_SUBAGENTS: SubagentDefaults = { model: "A", thinking: "medium", maxSpend: 0.25, maxMinutes: 10, maxRunning: 4 };

/** Extensions a subagent may never run: no subagents of their own, no factory control, no jobs. */
export const SUBAGENT_BLOCKED_EXTENSIONS = ["factory", "subagents", "tsf", "jobs", "identity", "tool-summary", "team"] as const;

/** POST /v1/subagents, and subagent_run's arguments as the service takes them. */
export interface SubagentSpec {
  name: string;
  prompt: string;
  systemPrompt?: string;
  model?: Grade;
  thinking?: Thinking;
  extensions?: string[];
  tools?: string[];
  maxSpend?: number;
  maxMinutes?: number;
  notify?: boolean;
}
