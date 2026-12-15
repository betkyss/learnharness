// Kanban SDLC domain types for LearnHarness Factory: tickets, subtasks, notes, proof screenshots, commit-pinned
// human gates, MacBook deploy configuration and live target status.

export const TICKET_STATUSES = ["queue", "plan", "in_progress", "review", "pending_deploy", "done", "discussion", "cancelled"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  discussion: "Обсуждение",
  cancelled: "Отменено",
  queue: "Queue",
  plan: "Plan",
  in_progress: "In Progress",
  review: "Запрос к человеку",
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

export type GateDecision = "approved" | "needs_work" | "answered";
export type GateStatus = "pending" | "running" | GateDecision;
export type TicketGateKind = "approval" | "question" | "command";

export type CommandDecision = "run" | "decline";
export type CommandOutcome = "succeeded" | "failed" | "declined" | "stale" | "interrupted";

export interface TicketCommand {
  key: string;
  script: string;
  impact: string;
  directory: "worktree" | "root";
  account: string;
  cwd: string;
  branch: string;
  snapshot: string;
  outcome?: CommandOutcome;
}

export const COMMAND_OUTCOMES: Record<CommandOutcome, string> = {
  succeeded: "Команда выполнена",
  failed: "Команда завершилась с ошибкой",
  declined: "Команда отклонена",
  stale: "Запрос устарел, команда не запущена",
  interrupted: "Выполнение прервано, проверьте результат",
};

export const OPTION_ORIGINS = ["upstream", "fork"] as const;
export type OptionOrigin = (typeof OPTION_ORIGINS)[number];
export const OPTION_ORIGIN_LABELS: Record<OptionOrigin, string> = {
  upstream: "Из оригинала",
  fork: "Наше",
};

export interface TicketQuestionOption {
  id: string;
  label: string;
  description?: string;
  /** Dominant implementation in an upstream sync. Omitted for independent or evenly mixed solutions. */
  origin?: OptionOrigin;
}

export interface TicketQuestion {
  id: string;
  prompt: string;
  options: TicketQuestionOption[];
  multiSelect?: boolean;
}

export interface TicketQuestionAnswer {
  questionId: string;
  /** Selected option ids from the question's options list. */
  selected: string[];
  /** Optional custom answer written by the human for this question. */
  custom?: string;
}

export interface TicketGate {
  /** Command decisions are separate from approval to merge and deploy. */
  kind?: TicketGateKind;
  command?: TicketCommand;
  status: GateStatus;
  /** Approval summary, or optional context shown above structured questions (or legacy freeform questions text). */
  question: string;
  /** Structured questions with selectable options for kind === "question". */
  questions?: TicketQuestion[];
  /** Structured answers submitted by the human for kind === "question". */
  answers?: TicketQuestionAnswer[];
  /** Exact branch HEAD commit SHA when the agent asked; merge refuses if the branch moved. */
  commit: string;
  askedAt: number;
  answeredAt?: number;
  note?: string;
}

/** The separately approved checkout snapshot. Its diff is read from the pinned Git trees on demand. */
export interface LocalCommitRequest {
  key: string;
  status: "pending" | "deferred" | "committed" | "failed";
  branch: string;
  pushOnMerge: boolean;
  base: string;
  indexTree: string;
  tree: string;
  ticketCommit: string;
  upstreamCommit?: string;
  files: string[];
  summary: string;
  message: string;
  committed?: string;
  error?: string;
}

export function localCommitNextStep(request: LocalCommitRequest): string {
  return request.pushOnMerge
    ? "После слияния TSF отправит оба коммита в удалённый репозиторий и запустит деплой."
    : "После коммита TSF продолжит слияние и деплой.";
}

export type LocalCommitDecision = "commit" | "defer" | "retry";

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
  /** A decision about a single report, independent of Git and deployment. */
  learningRunId?: number;
  episodeKey?: string;
  localCommitStatus?: LocalCommitRequest["status"];
  mergedCommit?: string;
  deployedCommit?: string;
  hasDeployError?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Full ticket detail loaded when opened in the center and streamed by `ticket` frames. */
export interface EpisodeOption {
  additional?: { change: string; expected: string; check: string }[];
  change: string;
  expected: string;
  check: string;
  tradeoffs: string;
}

export interface EpisodeDiscussion {
  report: number;
  episode: string;
  group?: string;
  episodes?: { id: string; title: string; lesson: string; related: boolean }[];
  messages: { by: "agent" | "user"; text: string; options?: EpisodeOption[] }[];
  selected?: EpisodeOption;
  request?: string;
  error?: string;
}

export const discussionOnly = (status: TicketStatus) => status === "discussion" || status === "cancelled";

export interface Ticket extends TicketMeta {
  discussion?: EpisodeDiscussion;
  description: string;
  plan: TicketSubtask[];
  notes: TicketNote[];
  proofs: TicketProof[];
  worktree?: string;
  gate?: TicketGate;
  localCommit?: LocalCommitRequest;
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
export function isActionableTicket(t: Pick<TicketMeta, "status" | "gateStatus" | "gateKind" | "localCommitStatus">): boolean {
  if (t.localCommitStatus || t.gateStatus === "running") return false;
  if (t.status === "queue" || t.status === "plan" || t.status === "in_progress") return true;
  if (t.gateKind === "command") return false;
  if (t.status === "review" && (t.gateStatus === "needs_work" || t.gateStatus === "answered")) return true;
  return false;
}

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const optionLetter = (index: number): string => OPTION_LETTERS[index] ?? String(index + 1);

/** Format a question gate's summary and structured questions for plain-text surfaces (notes, Telegram, CLI, agent). */
export function formatGateQuestions(gate: Pick<TicketGate, "question" | "questions">, showOrigins = true): string {
  const blocks: string[] = [];
  const intro = gate.question.trim();
  if (intro) blocks.push(intro);
  if (gate.questions?.length) {
    gate.questions.forEach((q, qi) => {
      const lines = [`Q${qi + 1}: ${q.prompt}${q.multiSelect ? " (можно несколько)" : ""}`];
      q.options.forEach((opt, oi) => {
        const badge = showOrigins && opt.origin
          ? `[${opt.origin === "upstream" ? "─●─" : "⎇"} ${OPTION_ORIGIN_LABELS[opt.origin]}] `
          : "";
        lines.push(`  ${optionLetter(oi)}) ${badge}${opt.label}${opt.description ? ` — ${opt.description}` : ""}`);
      });
      blocks.push(lines.join("\n"));
    });
  }
  return blocks.join("\n\n");
}

/** Format structured human answers + optional additional note into clean readable text for the agent, notes and Telegram. */
export function formatGateAnswers(
  questions: readonly TicketQuestion[] | undefined,
  answers: readonly TicketQuestionAnswer[] | undefined,
  note?: string,
): string {
  const lines: string[] = [];
  if (questions?.length && answers?.length) {
    const byId = new Map(answers.map((a) => [a.questionId, a]));
    questions.forEach((q, qi) => {
      const ans = byId.get(q.id);
      if (!ans) return;
      const parts: string[] = [];
      for (const optId of ans.selected) {
        const idx = q.options.findIndex((o) => o.id === optId);
        if (idx >= 0) {
          parts.push(`${optionLetter(idx)}) ${q.options[idx].label}`);
        } else {
          parts.push(optId);
        }
      }
      if (ans.custom?.trim()) parts.push(`Custom: ${ans.custom.trim()}`);
      if (parts.length) lines.push(`Q${qi + 1} (${q.prompt}): ${parts.join("; ")}`);
    });
  }
  const cleanNote = note?.trim();
  if (cleanNote) {
    lines.push(lines.length ? `Note: ${cleanNote}` : cleanNote);
  }
  return lines.join("\n");
}
