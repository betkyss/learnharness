// Durable jobs: prebuilt workflows of code plus agents, one file each in apps/tsf-server/jobs/. The in-loop agent writes
// them; the factory finds them, lists them, and runs them when the agent, a person or a cron job asks. Every step's
// result is saved as it finishes, so a restart picks the run up at the step it was on.

/** A job file the factory found. */
export interface JobInfo {
  /** The file name without .ts: jobs/<id>.ts. */
  id: string;
  name: string;
  description: string;
  /** A schedule the job suggests. It shows as a cron job, off, until someone turns it on. */
  schedule?: string;
  /** Relative to .tsf/. */
  file: string;
  /** Why the file did not load. */
  error?: string;
}

export type JobRunStatus = "running" | "done" | "failed" | "stopped";
export type JobTrigger = "agent" | "cron" | "user";
export type JobStepKind = "code" | "classify" | "subagent" | "agent";

export interface JobStep {
  key: string;
  kind: JobStepKind;
  status: "running" | "done" | "failed";
  startedAt: number;
  endedAt?: number;
  /** A line for people: what the step found or did. */
  note?: string;
  /** Dollars the step spent (classifier, subagent and agent steps). */
  cost: number;
  /** The subagent a subagent step started. */
  subagentId?: string;
}

export interface JobRunInfo {
  /** Before the split all job steps ran in Developer’s inherited context. */
  traceMember?: string;
  id: number;
  jobId: string;
  jobName: string;
  trigger: JobTrigger;
  status: JobRunStatus;
  startedAt: number;
  endedAt?: number;
  /** What the run was started with. */
  input?: unknown;
  /** What the job returned. */
  result?: unknown;
  /** One line about the result, when the job gave one. */
  summary?: string;
  error?: string;
  /** Dollars across every step. */
  cost: number;
  steps: JobStep[];
}
