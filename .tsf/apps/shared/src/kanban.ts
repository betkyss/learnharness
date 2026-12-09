// Kanban SDLC domain types for LearnHarness Factory: tickets, subtasks, notes, proof screenshots, commit-pinned
// human gates, MacBook deploy configuration and live target status.

export const TICKET_STATUSES = ["queue", "plan", "in_progress", "review", "pending_deploy", "done"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  queue: "Queue",
  plan: "Plan",
  in_progress: "In Progress",
  review: "Review",
  pending_deploy: "Pending Deploy",
  done: "Done",
};

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export interface TicketSubtask {
  id: string;
  text: string;
  done: boolean;
}

export interface TicketNote {
  id: string;
  at: number;
  by: "agent" | "user" | "system";
  text: string;
}

export interface TicketProof {
  id: string;
  at: number;
  by: "agent" | "user";
  /** Saved file name in .data/images/. */
  file: string;
  /** Served URL: /images/<file>. */
  url: string;
  caption: string;
}

export type GateDecision = "approved" | "needs_work";
export type GateStatus = "pending" | GateDecision;
export type TicketGateKind = "approval" | "question";

export interface TicketGate {
  /** approval: Approve & Deploy or Needs work; question: developer answers required before merge (Approve disabled). */
  kind?: TicketGateKind;
  status: GateStatus;
  question: string;
  /** Exact branch HEAD commit SHA when the agent asked; merge refuses if the branch moved. */
  commit: string;
  askedAt: number;
  answeredAt?: number;
  note?: string;
}

/** Compact ticket summary carried in every FactoryState frame. */
export interface TicketMeta {
  id: string;
  title: string;
  status: TicketStatus;
  priority: TicketPriority;
  position: number;
  planDone: number;
  planTotal: number;
  proofCount: number;
  branch?: string;
  gateStatus?: GateStatus;
  gateKind?: TicketGateKind;
  mergedCommit?: string;
  deployedCommit?: string;
  hasDeployError?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Full ticket detail loaded when opened in the center and streamed by `ticket` frames. */
export interface Ticket extends TicketMeta {
  description: string;
  plan: TicketSubtask[];
  notes: TicketNote[];
  proofs: TicketProof[];
  worktree?: string;
  gate?: TicketGate;
  deployError?: string;
}

export interface KanbanSettings {
  baseBranch: string;
  remote: string;
  upstreamRemote: string;
  upstreamUrl: string;
  upstreamBranch: string;
  pushOnMerge: boolean;
  sshHost: string;
  remoteAppPath: string;
  remoteBackupDir: string;
  remoteServiceLabel: string;
  remoteHealthUrl: string;
  probeIntervalSec: number;
}

export const DEFAULT_KANBAN_SETTINGS: KanbanSettings = {
  baseBranch: "main-fork",
  remote: "origin",
  upstreamRemote: "upstream",
  upstreamUrl: "https://github.com/amosblomqvist/learnharness.git",
  upstreamBranch: "main",
  pushOnMerge: true,
  sshHost: "macbook",
  remoteAppPath: "/Applications/LearnHarness.app",
  remoteBackupDir: "/Users/q/Library/Application Support/LearnHarness/backups",
  remoteServiceLabel: "local.learnharness.web",
  remoteHealthUrl: "http://127.0.0.1:17839/api/health",
  probeIntervalSec: 60,
};

export interface DeployTargetStatus {
  host: string;
  reachable: boolean;
  checkedAt: number | null;
  deploying: boolean;
  lastDeployedCommit: string | null;
  lastDeployedAt: number | null;
  lastError: string | null;
  pendingCount: number;
}

export const WORK_BOARD_JOB_ID = "work-the-board";
export const DEPLOY_PENDING_JOB_ID = "deploy-pending";
export const UPSTREAM_SYNC_JOB_ID = "upstream-sync";
export const UPSTREAM_TICKET_PREFIX = "upstream-sync-";

export const isTicketStatus = (v: unknown): v is TicketStatus =>
  typeof v === "string" && (TICKET_STATUSES as readonly string[]).includes(v);

export const isTicketPriority = (v: unknown): v is TicketPriority =>
  typeof v === "string" && (TICKET_PRIORITIES as readonly string[]).includes(v);

/** Whether the board cron job should wake the agent for this ticket. */
export function isActionableTicket(t: Pick<TicketMeta, "status" | "gateStatus">): boolean {
  if (t.status === "queue" || t.status === "plan" || t.status === "in_progress") return true;
  if (t.status === "review" && t.gateStatus === "needs_work") return true;
  return false;
}
