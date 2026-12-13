// Durable jobs: the API a job file uses. A job is a TypeScript file in apps/tsf-server/jobs/ that default-exports
// defineJob({ ... }). Its run() mixes code with the three kinds of judgment the factory has, each a named step:
//
//   job.step("read", () => ...)          code: free, deterministic. Owns numbers, dates, thresholds and side effects.
//   job.classify("worth-it", state, q)   the classifier model: a bounded judgment for a fraction of a cent.
//   job.subagent("dig", { ... })         a specialized subagent: open work with its own tier, tools and budget.
//   job.agent("write", "...")            the factory agent: work that belongs in its conversation (pages, the engineer).
//
// Every step's result is saved when it finishes, so a restart reruns run() and each finished step returns its saved
// result instead of running again: the run resumes at the step it was on. Keep each step's key stable and unique within
// a run, and keep side effects inside steps.
import type { JobTrigger, Preference, SubagentInfo, SubagentSpec } from "@tsf/shared";
import type { ClassifierQuestion, ClassifierResult } from "#classifier";
import type { FactoryDeps } from "../factory/deps.ts";

/** What a job's run() may return: JSON, with an optional one-line summary for people. */
export type JobResult = { summary?: string } & Record<string, unknown>;

export interface JobContext<I = Record<string, unknown>> {
  runId: number;
  jobId: string;
  trigger: JobTrigger;
  /** Server-side idempotency key. Never taken from tool input. */
  request?: string;
  /** What the run was started with: jobs_run's input, or {} from cron. */
  input: I;
  /** The codebase root and .tsf/, absolute. */
  rootDir: string;
  tsfDir: string;
  timeZone: string;
  /** Aborts when someone stops the run. Steps check it; long code should too. */
  signal: AbortSignal;
  /** The finished-at time of this job's last run that ended done, or undefined. */
  lastDoneAt: number | undefined;

  /** A code step. Its value (JSON) is saved, so a rerun after a restart returns it without running fn again. */
  step<T>(key: string, fn: () => T | Promise<T>, options?: { note?: (value: T) => string }): Promise<T>;
  /** A code step that runs a shell command in the codebase root and returns its stdout. */
  exec(key: string, command: string, options?: { cwd?: string; timeoutMs?: number }): Promise<string>;
  /** A classifier step: typed questions about a state, answered with probabilities. */
  classify(key: string, state: unknown, questions: Record<string, ClassifierQuestion>): Promise<ClassifierResult>;
  /** A subagent step: start a specialized subagent and wait for its answer. Steps run in parallel with Promise.all. */
  subagent(key: string, spec: SubagentSpec, options?: { isolated: true }): Promise<SubagentInfo>;
  /** An agent step: hand the factory agent a prompt (in the user prompt format) and wait for its reply. */
  agent(key: string, prompt: string, options?: { timeoutMs?: number; isolatedInstructions?: string }): Promise<{ text: string; status: "done" | "unanswered" | "pending"; cost: number; entry?: number }>;
  /** A line about the run so far; the last one shows as the run's summary until it returns its own. */
  note(text: string): void;
  /** The engineer's preferences, for prompts the job writes. */
  preferences(): Preference[];
  /** Everything else the factory has: pages, the UI, traces, settings. */
  factory: FactoryDeps;
}

export interface JobDefinition<I = Record<string, unknown>> {
  name: string;
  /** One or two sentences: what one run does and what it costs. Shown in Settings > Jobs and to the agent. */
  description: string;
  /** A schedule the job suggests. It shows as a cron job, off, until someone turns it on. */
  schedule?: string;
  run(job: JobContext<I>): Promise<JobResult | void> | JobResult | void;
}

const JOB = Symbol.for("tsf.job");

export function defineJob<I = Record<string, unknown>>(definition: JobDefinition<I>): JobDefinition<I> {
  return Object.assign(definition, { [JOB]: true });
}

export const isJobDefinition = (value: unknown): value is JobDefinition =>
  !!value && typeof value === "object" && (value as Record<symbol, unknown>)[JOB] === true && typeof (value as JobDefinition).run === "function";

export { compare, rateZ, type Comparison, type RateChange } from "./stats.ts";
