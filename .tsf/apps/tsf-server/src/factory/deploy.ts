// DeployService: commit-pinned merge -> push -> ad-hoc LearnHarness.app build -> MacBook SSH deploy, plus a
// non-blocking zero-token reachability monitor for tickets waiting in pending_deploy.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { UPSTREAM_TICKET_PREFIX, type DeployTargetStatus, type KanbanSettings, type LocalCommitDecision, type LocalCommitRequest, type Ticket } from "@tsf/shared";
import type { LoggerLike } from "#durable";
import { redactSecret } from "../durable/relay-probe.ts";
import type { Bus } from "./bus.ts";
import type { SettingsStore } from "./settings.ts";
import { TicketError, type TicketStore } from "./tickets.ts";
import { localCommitDiff, prepareLocalCommit } from "./local-commit.ts";
import { LocalChangesError, git, gitHead, mergePinnedCommit, verifyMergeSource, worktreeStatus, type MergePinnedOptions, type MergePinnedResult, type WorktreeInfo } from "./worktree.ts";

const execFileAsync = promisify(execFile);

export type DeployScriptOutcome =
  | { status: "ok"; output: string }
  | { status: "offline"; error: string }
  | { status: "failed"; error: string };

export interface DeployExecutor {
  probe(host: string): Promise<boolean>;
  gitHead(rootDir: string): Promise<string>;
  merge(rootDir: string, opts: MergePinnedOptions): Promise<MergePinnedResult>;
  build(rootDir: string): Promise<void>;
  deploy(rootDir: string, tsfDir: string, cfg: KanbanSettings): Promise<DeployScriptOutcome>;
  worktreeStatus?(rootDir: string, ticketId: string): Promise<WorktreeInfo>;
  isAncestor?(rootDir: string, ancestor: string, descendant: string): Promise<boolean>;
}

function blocked(message: string) {
  return { status: "blocked" as const, message, deployedTicketIds: [] };
}

export type MergeDeployOutcome = ReturnType<typeof blocked> | {
  status: "deployed" | "pending_deploy";
  mergedCommit: string;
  pushed: boolean;
  pushError?: string;
  deployedTicketIds: string[];
  message: string;
};

export interface PendingDeployOutcome {
  status: "noop" | "offline" | "deployed" | "failed";
  commit?: string;
  deployedTicketIds: string[];
  pendingCount: number;
  message: string;
}

interface PersistedDeployState {
  lastBuiltCommit: string | null;
  lastDeployedCommit: string | null;
  lastDeployedAt: number | null;
  lastError: string | null;
  retry: { commit: string; failures: number } | null;
}

const AUTOMATIC_FAILURE_LIMIT = 2;
const deployRepairId = (commit: string) => `deploy-repair-${commit.slice(0, 32)}`;

export function deployDiagnostic(
  failure: { stdout?: string; stderr?: string; message?: string; signal?: string | null },
  env: NodeJS.ProcessEnv,
): string {
  const secrets = Object.entries(env)
    .filter(([name]) => /(?:_KEY|TOKEN|PASSWORD|SECRET|CREDENTIALS)(?:_|$)/i.test(name))
    .map(([, value]) => value);
  const clean = (value: string) => redactSecret(stripVTControlCharacters(value), secrets).trim();
  const output = clean([failure.stderr, failure.stdout].filter(Boolean).join("\n"));
  const errors = output.split(/\r?\n/).filter((line) => /\b(?:error\s+(?:TS\d+|code)\b|error\s*[:\[]|npm error\b|failed to compile\b)/i.test(line));
  const detail = errors.length ? errors.join("\n").slice(0, 1600) : (output || clean(failure.message ?? "Command failed.")).slice(-1600);
  return failure.signal ? `Stopped by ${failure.signal}.\n${detail}` : detail;
}

const DEFAULT_EXECUTOR: DeployExecutor = {
  async probe(host) {
    try {
      await execFileAsync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=3", "-o", "ConnectionAttempts=1", host, "true"], {
        timeout: 6000,
      });
      return true;
    } catch {
      return false;
    }
  },
  gitHead,
  merge: mergePinnedCommit,
  worktreeStatus,
  async isAncestor(rootDir, ancestor, descendant) {
    try {
      await git(rootDir, ["merge-base", "--is-ancestor", ancestor, descendant]);
      return true;
    } catch {
      return false;
    }
  },
  async build(rootDir) {
    const devDir = process.env.DEVELOPER_DIR || "/Applications/Xcode.app/Contents/Developer";
    const env = {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
      DEVELOPER_DIR: devDir,
    };
    const steps: [string, string[]][] = [
      ["rm", ["-rf", "dist", ".next/standalone"]],
      ["npm", ["run", "build"]],
      // Next.js copies bare root .env (TSF's config/keys) into .next/standalone/.env after tracing;
      // strip it before build-server.mjs so dev/factory secrets never ship inside LearnHarness.app.
      ["rm", ["-f", ".next/standalone/.env", ".next/standalone/.env.local"]],
      ["node", ["scripts/smoke-provider-runtime.mjs"]],
      ["node", ["scripts/build-server.mjs"]],
      ["node", ["scripts/smoke-server.mjs"]],
      ["npx", ["electron-builder", "--mac", "--arm64", "--dir", "-c.mac.notarize=false"]],
    ];
    for (const [cmd, args] of steps) {
      try {
        await execFileAsync(cmd, args, { cwd: rootDir, env, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 });
      } catch (err) {
        const detail = deployDiagnostic(err as Parameters<typeof deployDiagnostic>[0], env);
        throw new TicketError(`Build step "${cmd} ${args.join(" ")}" failed:\n${detail}`);
      }
    }
    const appPath = join(rootDir, "dist", "mac-arm64", "LearnHarness.app");
    if (!existsSync(appPath)) throw new TicketError(`Build finished but ${appPath} is missing.`);
  },
  async deploy(rootDir, tsfDir, cfg) {
    const script = join(tsfDir, "scripts", "deploy.sh");
    if (!existsSync(script)) return { status: "failed", error: `Deploy script not found at ${script}.` };
    const env = {
      ...process.env,
      LH_APP_SOURCE: join(rootDir, "dist", "mac-arm64", "LearnHarness.app"),
      LH_SSH_HOST: cfg.sshHost,
      LH_REMOTE_APP_PATH: cfg.remoteAppPath,
      LH_REMOTE_BACKUP_DIR: cfg.remoteBackupDir,
      LH_REMOTE_SERVICE_LABEL: cfg.remoteServiceLabel,
      LH_REMOTE_HEALTH_URL: cfg.remoteHealthUrl,
    };
    try {
      const { stdout, stderr } = await execFileAsync("bash", [script], {
        cwd: rootDir,
        env,
        timeout: 5 * 60_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return { status: "ok", output: (stdout || stderr || "Deployed to MacBook.").trim() };
    } catch (err) {
      const e = err as Parameters<typeof deployDiagnostic>[0] & { code?: number | string };
      const detail = deployDiagnostic(e, env);
      if (e.code === 75 || /MACBOOK_OFFLINE/i.test(detail)) {
        return { status: "offline", error: `MacBook (${cfg.sshHost}) is offline or unreachable over SSH.` };
      }
      return { status: "failed", error: detail };
    }
  },
};

export class DeployService {
  private readonly rootDir: string;
  private readonly tsfDir: string;
  private readonly stateFile: string;
  private readonly settings: SettingsStore;
  private readonly tickets: TicketStore;
  private readonly bus: Bus;
  private readonly log: LoggerLike;
  private readonly executor: DeployExecutor;
  private reachable = false;
  private checkedAt: number | null = null;
  private deploying = false;
  private persisted: PersistedDeployState = {
    lastBuiltCommit: null,
    lastDeployedCommit: null,
    lastDeployedAt: null,
    lastError: null,
    retry: null,
  };
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private onReachability?: (status: DeployTargetStatus) => void;

  constructor(
    opts: {
      rootDir: string;
      tsfDir: string;
      dataDir: string;
      settings: SettingsStore;
      tickets: TicketStore;
      bus: Bus;
      log: LoggerLike;
    },
    executor: DeployExecutor = DEFAULT_EXECUTOR,
  ) {
    this.rootDir = opts.rootDir;
    this.tsfDir = opts.tsfDir;
    this.stateFile = join(opts.dataDir, "deploy-state.json");
    this.settings = opts.settings;
    this.tickets = opts.tickets;
    this.bus = opts.bus;
    this.log = opts.log;
    this.executor = executor;
    this.loadState();
  }

  private loadState(): void {
    if (!existsSync(this.stateFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<PersistedDeployState>;
      this.persisted = {
        lastBuiltCommit: typeof raw.lastBuiltCommit === "string" ? raw.lastBuiltCommit : null,
        lastDeployedCommit: typeof raw.lastDeployedCommit === "string" ? raw.lastDeployedCommit : null,
        lastDeployedAt: typeof raw.lastDeployedAt === "number" ? raw.lastDeployedAt : null,
        lastError: typeof raw.lastError === "string" ? raw.lastError : null,
        retry: typeof raw.retry?.commit === "string" && Number.isSafeInteger(raw.retry.failures) ? raw.retry : null,
      };
    } catch {
      // Ignore corrupt cache file; fresh state will overwrite it.
    }
  }

  private saveState(): void {
    try {
      const temporary = this.stateFile + ".tmp";
      writeFileSync(temporary, JSON.stringify(this.persisted, null, 2) + "\n", { mode: 0o600 });
      renameSync(temporary, this.stateFile);
    } catch {
      // Non-fatal.
    }
  }

  status(): DeployTargetStatus {
    return {
      host: this.settings.get().kanban.sshHost,
      reachable: this.reachable,
      checkedAt: this.checkedAt,
      deploying: this.deploying,
      lastDeployedCommit: this.persisted.lastDeployedCommit,
      lastDeployedAt: this.persisted.lastDeployedAt,
      lastError: this.persisted.lastError,
      pendingCount: this.tickets.pendingDeploy().length,
    };
  }

  /** Called when a probe flips reachability, for messaging the engineer. Never lets a listener break the probe. */
  setOnReachability(cb: (status: DeployTargetStatus) => void): void {
    this.onReachability = cb;
  }

  /** Test/manual helper to override cached reachability without running ssh. */
  setReachableForTest(reachable: boolean): void {
    this.reachable = reachable;
    this.checkedAt = Date.now();
    this.bus.changed();
  }

  start(): void {
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      const sec = Math.max(15, this.settings.get().kanban.probeIntervalSec || 60);
      this.timer = setTimeout(async () => {
        try {
          if (!this.deploying && this.tickets.pendingDeploy().length > 0) {
            await this.probe();
          }
        } finally {
          loop();
        }
      }, sec * 1000);
    };
    loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async probe(): Promise<DeployTargetStatus> {
    const host = this.settings.get().kanban.sshHost;
    const prev = this.reachable;
    const ok = await this.executor.probe(host);
    this.reachable = ok;
    this.checkedAt = Date.now();
    if (ok !== prev) {
      this.log.info("deploy.probe_changed", { host, reachable: ok });
      this.bus.changed();
      try {
        this.onReachability?.(this.status());
      } catch (error) {
        this.log.warn("deploy.reachability_hook_failed", { error: String(error) });
      }
    }
    return this.status();
  }

  async mergeAndDeploy(ticketId: string): Promise<MergeDeployOutcome> {
    if (this.deploying) throw new TicketError("Another merge or deploy is already running. Wait for it to finish.");
    const ticket: Ticket | undefined = this.tickets.get(ticketId);
    if (!ticket) throw new TicketError(`No ticket "${ticketId}".`);
    if (!ticket.gate || ticket.gate.status !== "approved") {
      throw new TicketError(`Ticket "${ticketId}" does not have an approved human gate yet.`);
    }
    if (ticket.mergedCommit) throw new TicketError("This ticket is already merged.");
    if (ticket.localCommit) return blocked("Слияние приостановлено. Решение о локальных правках доступно в тикете.");
    const cfg = this.settings.get().kanban;
    return this.runMergeBuildDeploy(ticket, ticket.gate.commit, cfg);
  }

  /** Auto-merge and deploy a verified upstream-sync ticket without waiting for Approve.
   *  Strictly restricted to `upstream-sync-*` tickets whose clean worktree branch contains `upstreamCommit`. */
  async autoMergeAndDeployUpstream(
    ticketId: string,
    opts: { upstreamCommit: string; summary?: string },
  ): Promise<MergeDeployOutcome> {
    if (this.deploying) throw new TicketError("Another merge or deploy is already running. Wait for it to finish.");
    if (!ticketId.startsWith(UPSTREAM_TICKET_PREFIX)) {
      throw new TicketError(
        `Ticket "${ticketId}" is not an upstream-sync ticket. Regular tickets require engineer Approve via kanban_ask_approval and kanban_merge_deploy.`,
      );
    }
    const ticket = this.tickets.get(ticketId);
    if (!ticket) throw new TicketError(`No ticket "${ticketId}".`);
    if (ticket.status === "cancelled") throw new TicketError("Тикет отменён.");
    if (ticket.status === "done" || ticket.mergedCommit) throw new TicketError(`Ticket "${ticketId}" is already done.`);
    if (ticket.localCommit) return blocked("Обновление приостановлено. Решение о локальных правках доступно в тикете.");
    if (ticket.gate?.status === "pending" || ticket.gate?.status === "running") throw new TicketError("Waiting for the engineer's answer or command result.");
    const upstreamCommit = opts.upstreamCommit?.trim();
    const head = await this.verifiedUpstreamHead(ticket, upstreamCommit);
    if (this.tickets.get(ticketId)?.status === "cancelled") throw new TicketError("Тикет отменён.");
    if (opts.summary?.trim()) {
      this.tickets.addNote(ticket.id, `Upstream auto-deploy (${upstreamCommit.slice(0, 9)}): ${opts.summary.trim()}`, "agent");
    }
    return this.runMergeBuildDeploy(ticket, head, this.settings.get().kanban, upstreamCommit);
  }

  private async verifiedUpstreamHead(ticket: Ticket, upstreamCommit: string): Promise<string> {
    if (!upstreamCommit || !/^[0-9a-f]{7,40}$/i.test(upstreamCommit)) {
      throw new TicketError(`Invalid upstream commit SHA "${upstreamCommit ?? ""}".`);
    }

    const wtInfo = await (this.executor.worktreeStatus ?? worktreeStatus)(this.rootDir, ticket.id);
    if (!wtInfo.exists || !wtInfo.head) {
      throw new TicketError(`Ticket "${ticket.id}" has no worktree yet. Merge upstream inside .worktrees/${ticket.id} first.`);
    }
    if (!wtInfo.clean) {
      throw new TicketError(`Worktree ${wtInfo.path} has uncommitted changes. Commit or clean them before auto-deploying:\n${wtInfo.statusShort}`);
    }
    const checkAncestor = this.executor.isAncestor ?? DEFAULT_EXECUTOR.isAncestor!;
    const mergedUpstream = await checkAncestor(this.rootDir, upstreamCommit, wtInfo.head);
    if (!mergedUpstream) {
      throw new TicketError(
        `Branch ${wtInfo.branch} (${wtInfo.head.slice(0, 9)}) does not contain upstream commit ${upstreamCommit.slice(0, 9)}. Merge upstream inside the worktree first.`,
      );
    }
    return wtInfo.head;
  }

  private requestedCommit(id: string, key: string): LocalCommitRequest {
    const ticket = this.tickets.get(id);
    const request = ticket?.localCommit;
    if (!ticket || ticket.status !== "review" || ticket.mergedCommit || !request || request.key !== key) {
      throw new TicketError("Запрос уже закрыт или обновлён.");
    }
    return request;
  }

  async localDiff(id: string, key: string): Promise<string> {
    return localCommitDiff(this.rootDir, this.requestedCommit(id, key));
  }

  /** Human-only. Neither the files nor the commit message come from the caller. */
  async answerLocalCommit(id: string, key: string, decision: LocalCommitDecision): Promise<MergeDeployOutcome> {
    if (this.deploying) throw new TicketError("Another merge or deploy is already running. Wait for it to finish.");
    const request = this.requestedCommit(id, key);
    const pending = request.status === "pending";
    if (pending === (decision === "retry")) throw new TicketError("Запрос уже закрыт или обновлён.");
    if (decision === "defer") {
      const message = "Слияние отложено. Повторите его в карточке тикета.";
      this.tickets.setLocalCommit(id, { ...request, status: "deferred" }, message);
      return blocked(message);
    }
    const ticket = this.tickets.get(id)!;
    return this.runMergeBuildDeploy(ticket, request.ticketCommit, this.settings.get().kanban, request.upstreamCommit, decision);
  }

  private async resumeLocalCommit(ticket: Ticket, opts: MergePinnedOptions, decision: "commit" | "retry") {
    const request = ticket.localCommit!;
    if (request.branch !== opts.baseBranch) throw new TicketError("Базовая ветка изменилась. Проверьте тикет заново.");
    if (request.upstreamCommit) {
      const head = await this.verifiedUpstreamHead(ticket, request.upstreamCommit);
      if (head !== request.ticketCommit) throw new TicketError("Версия upstream-тикета изменилась. Повторите проверку.");
    } else if (ticket.gate?.status !== "approved" || ticket.gate.commit !== request.ticketCommit) {
      throw new TicketError("Требуется новое одобрение слияния.");
    }
    await verifyMergeSource(this.rootDir, opts);
    if (decision === "retry") return;
    const result = await prepareLocalCommit(this.rootDir, opts, request.upstreamCommit, {
      request,
      assertCurrent: () => this.requestedCommit(ticket.id, request.key),
    });
    if ("request" in result) {
      const message = "Правки изменились. Проверьте обновлённое предложение.";
      this.tickets.setLocalCommit(ticket.id, result.request, message);
      return blocked(message);
    }
    this.tickets.setLocalCommit(ticket.id, { ...request, status: "committed", committed: result.commit },
      `Создан локальный коммит ${result.commit.slice(0, 9)} — ${request.message}.`);
  }

  private async runMergeBuildDeploy(
    ticket: Ticket,
    expectedCommit: string,
    cfg: KanbanSettings,
    upstreamCommit?: string,
    decision?: "commit" | "retry",
  ): Promise<MergeDeployOutcome> {
    if (this.deploying) throw new TicketError("Another merge or deploy is already running. Wait for it to finish.");
    const release = this.tickets.beginMerge(ticket.id);
    this.deploying = true;
    this.bus.changed();
    try {
      const opts: MergePinnedOptions = {
        baseBranch: cfg.baseBranch,
        remote: cfg.remote,
        pushOnMerge: cfg.pushOnMerge,
        ticketId: ticket.id,
        ticketTitle: ticket.title,
        expectedCommit,
      };
      let merged: MergePinnedResult;
      try {
        if (decision) {
          const paused = await this.resumeLocalCommit(ticket, opts, decision);
          if (paused) return paused;
        }
        merged = await this.executor.merge(this.rootDir, opts);
      } catch (error) {
        if (error instanceof LocalChangesError) {
          const result = await prepareLocalCommit(this.rootDir, opts, upstreamCommit);
          if ("request" in result) {
            this.tickets.setLocalCommit(ticket.id, result.request);
            return blocked("Слияние приостановлено. Подтвердите коммит локальных правок в тикете или Telegram.");
          }
        }
        const current = this.tickets.get(ticket.id)?.localCommit;
        if (current && current.key === ticket.localCommit?.key) {
          const message = (error as Error).message;
          this.tickets.setLocalCommit(ticket.id, { ...current, status: "failed", error: message }, message);
        }
        throw error;
      }

      this.tickets.update(ticket.id, { mergedCommit: merged.mergedCommit, worktree: null, branch: null });
      if (merged.pushError) {
        this.tickets.addNote(ticket.id, `Merged ${merged.mergedCommit.slice(0, 9)}, but git push failed: ${merged.pushError}`, "system");
      }

      try {
        await this.executor.build(this.rootDir);
        this.persisted.lastBuiltCommit = merged.mergedCommit;
        this.saveState();
      } catch (err) {
        const msg = (err as Error).message;
        this.persisted.lastError = msg;
        this.saveState();
        this.tickets.markMergedPendingDeploy(ticket.id, merged.mergedCommit, `Build failed after merge: ${msg}`);
        return {
          status: "pending_deploy",
          mergedCommit: merged.mergedCommit,
          pushed: merged.pushed,
          pushError: merged.pushError,
          deployedTicketIds: [],
          message: `Merged ${merged.mergedCommit.slice(0, 9)} to ${cfg.baseBranch}${merged.pushed ? ` and pushed to ${cfg.remote}` : ""}, but build failed. Ticket moved to Pending Deploy: ${msg}`,
        };
      }

      const deployRes = await this.executor.deploy(this.rootDir, this.tsfDir, cfg);
      if (deployRes.status === "ok") {
        this.reachable = true;
        this.checkedAt = Date.now();
        this.persisted.lastDeployedCommit = merged.mergedCommit;
        this.persisted.lastDeployedAt = Date.now();
        this.persisted.lastError = null;
        this.persisted.retry = null;
        this.saveState();
        const toClose = [ticket.id, ...this.tickets.pendingDeploy().map((t) => t.id)];
        const closed = this.tickets.markDeployed(
          toClose,
          merged.mergedCommit,
          `Merged ${merged.mergedCommit.slice(0, 9)}${merged.pushed ? ` + pushed` : ""} and deployed LearnHarness.app to ${cfg.sshHost}.`,
        );
        return {
          status: "deployed",
          mergedCommit: merged.mergedCommit,
          pushed: merged.pushed,
          pushError: merged.pushError,
          deployedTicketIds: closed.map((t) => t.id),
          message: `Merged ${merged.mergedCommit.slice(0, 9)} to ${cfg.baseBranch}${merged.pushed ? ` and pushed` : ""}, built LearnHarness.app and deployed to ${cfg.sshHost}. Closed: ${closed.map((t) => t.id).join(", ")}.`,
        };
      }

      if (deployRes.status === "offline") {
        this.reachable = false;
        this.checkedAt = Date.now();
      }
      this.persisted.lastError = deployRes.error;
      this.saveState();
      this.tickets.markMergedPendingDeploy(ticket.id, merged.mergedCommit, deployRes.error);
      return {
        status: "pending_deploy",
        mergedCommit: merged.mergedCommit,
        pushed: merged.pushed,
        pushError: merged.pushError,
        deployedTicketIds: [],
        message: `Merged ${merged.mergedCommit.slice(0, 9)} to ${cfg.baseBranch}${merged.pushed ? ` and pushed` : ""} and built LearnHarness.app. ${deployRes.error} Ticket moved to Pending Deploy.`,
      };
    } finally {
      release();
      this.deploying = false;
      this.bus.changed();
    }
  }

  private recordPendingFailure(
    commit: string,
    pending: readonly { id: string }[],
    stage: "Build" | "Deploy",
    error: string,
    automatic: boolean,
  ): void {
    this.persisted.lastError = error;
    for (const ticket of pending) this.tickets.update(ticket.id, { deployError: `${stage} failed: ${error}` });
    if (automatic) {
      const previous = this.persisted.retry;
      const failures = (previous?.commit === commit ? previous.failures : 0) + 1;
      this.persisted.retry = { commit, failures };
      const id = deployRepairId(commit);
      if (failures >= AUTOMATIC_FAILURE_LIMIT && !this.tickets.get(id)) {
        this.tickets.create({
          id,
          title: `Investigate LearnHarness deploy failure (${commit.slice(0, 9)})`,
          priority: "high",
          description: [
            `${stage} failed for \`${commit}\` after ${failures} automatic attempts. Waiting tickets: ${pending.map((t) => t.id).join(", ")}.`,
            "Diagnose the failure and reproduce it locally in this ticket's worktree where possible. If a necessary terminal step would require the engineer, propose it via kanban_ask_command with the evidence and impact. Keep secrets out of requests. Verify the fix with the applicable build and smoke checks, then request commit-pinned Approve for code changes.",
            "Automatic retries for this commit are paused. An explicit deploy retry or a new merged commit can resume deployment.",
            "Latest diagnostic\n\n" + error.split("\n").map((line) => "    " + line).join("\n"),
          ].join("\n\n"),
        });
        for (const ticket of pending) this.tickets.addNote(ticket.id, `Automatic retries paused for ${commit.slice(0, 9)}. See ${id}.`, "system");
      }
    }
    this.saveState();
  }

  pendingHead(): Promise<string> {
    return this.executor.gitHead(this.rootDir);
  }

  async deployPending(options: { forceRebuild?: boolean; automatic?: boolean; expectedHead?: string } = {}): Promise<PendingDeployOutcome> {
    if (this.deploying) throw new TicketError("Another merge or deploy is already running. Wait for it to finish.");
    const cfg = this.settings.get().kanban;
    const pending = this.tickets.pendingDeploy();
    if (!pending.length && !options.forceRebuild) {
      await this.probe();
      return { status: "noop", deployedTicketIds: [], pendingCount: 0, message: "No tickets are waiting in Pending Deploy." };
    }

    this.deploying = true;
    this.bus.changed();
    try {
      const online = await this.executor.probe(cfg.sshHost);
      this.reachable = online;
      this.checkedAt = Date.now();
      if (!online) {
        const msg = `MacBook (${cfg.sshHost}) is offline; ${pending.length} ticket(s) stay in Pending Deploy.`;
        this.persisted.lastError = msg;
        this.saveState();
        return { status: "offline", deployedTicketIds: [], pendingCount: pending.length, message: msg };
      }

      const head = await this.pendingHead();
      if (options.expectedHead && head !== options.expectedHead) {
        throw new TicketError("Сборка изменилась. Откройте очередь выкладки заново.");
      }
      const repairId = deployRepairId(head);
      if (options.automatic && this.tickets.get(repairId)) {
        return { status: "noop", commit: head, deployedTicketIds: [], pendingCount: pending.length, message: `Automatic retries are paused for ${head.slice(0, 9)}. See ${repairId}.` };
      }
      const appPath = join(this.rootDir, "dist", "mac-arm64", "LearnHarness.app");
      const needsBuild = options.forceRebuild || this.persisted.lastBuiltCommit !== head || !existsSync(appPath);
      if (needsBuild) {
        this.persisted.lastBuiltCommit = null;
        this.saveState();
        try {
          await this.executor.build(this.rootDir);
          this.persisted.lastBuiltCommit = head;
          this.saveState();
        } catch (err) {
          const msg = (err as Error).message;
          this.recordPendingFailure(head, pending, "Build", msg, options.automatic === true);
          return { status: "failed", commit: head, deployedTicketIds: [], pendingCount: pending.length, message: msg };
        }
      }

      const res = await this.executor.deploy(this.rootDir, this.tsfDir, cfg);
      if (res.status === "ok") {
        this.reachable = true;
        this.checkedAt = Date.now();
        this.persisted.lastDeployedCommit = head;
        this.persisted.lastDeployedAt = Date.now();
        this.persisted.lastError = null;
        this.persisted.retry = null;
        this.saveState();
        const closed = this.tickets.markDeployed(
          pending.map((t) => t.id),
          head,
          `Auto-deployed LearnHarness.app (${head.slice(0, 9)}) to ${cfg.sshHost}.`,
        );
        if (this.tickets.get(repairId)?.status === "queue") {
          this.tickets.markDeployed([repairId], head, `Deployment of ${head.slice(0, 9)} succeeded on retry.`);
        }
        return {
          status: "deployed",
          commit: head,
          deployedTicketIds: closed.map((t) => t.id),
          pendingCount: 0,
          message: closed.length
            ? `Deployed LearnHarness.app (${head.slice(0, 9)}) to ${cfg.sshHost} and closed ${closed.length} ticket(s): ${closed.map((t) => t.id).join(", ")}.`
            : `Deployed LearnHarness.app (${head.slice(0, 9)}) to ${cfg.sshHost}.`,
        };
      }

      if (res.status === "offline") {
        this.reachable = false;
        this.checkedAt = Date.now();
        this.persisted.lastError = res.error;
        this.saveState();
        for (const t of pending) this.tickets.update(t.id, { deployError: res.error });
      } else {
        this.recordPendingFailure(head, pending, "Deploy", res.error, options.automatic === true);
      }
      return {
        status: res.status === "offline" ? "offline" : "failed",
        commit: head,
        deployedTicketIds: [],
        pendingCount: pending.length,
        message: res.error,
      };
    } finally {
      this.deploying = false;
      this.bus.changed();
    }
  }
}
