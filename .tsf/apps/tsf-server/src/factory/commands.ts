// One saved script per human gate. Only a decision on its single-use key can start the process.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { stripVTControlCharacters } from "node:util";
import type { CommandDecision, CommandOutcome, Ticket, TicketCommand } from "@tsf/shared";
import type { Config } from "../config.ts";
import { redactSecret } from "../durable/relay-probe.ts";
import type { AgentService } from "./agent.ts";
import { TicketError, type TicketStore } from "./tickets.ts";
import { branchName, git, gitOutput, worktreePath } from "./worktree.ts";

interface CommandInput {
  directory: TicketCommand["directory"];
  purpose: string;
  impact: string;
  script: string;
}

type Result = { outcome: Exclude<CommandOutcome, "declined">; detail: string };

function clean(text: string, token: string): string {
  const secrets = Object.entries(process.env)
    .filter(([name]) => /(?:_KEY|TOKEN|PASSWORD|SECRET|CREDENTIALS)(?:_|$)/i.test(name))
    .map(([, value]) => value);
  return redactSecret(stripVTControlCharacters(text), [token, ...secrets])
    .replace(/\b([\w-]*(?:password|secret|token|api[_-]?key))\s*[:=]\s*\S+/gi, "$1=[redacted]");
}

function validate(input: CommandInput, token: string) {
  if (input.directory !== "worktree" && input.directory !== "root") throw new TicketError("Choose worktree or root.");
  for (const field of ["purpose", "impact", "script"] as const) {
    const value = input[field];
    const max = field === "script" ? 32_000 : 1500;
    if (!value?.trim() || value.length > max) throw new TicketError(`${field} needs 1–${max} characters.`);
    if (clean(value, token) !== value || /[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
      throw new TicketError("Remove secrets and invisible control characters before requesting a command.");
    }
  }
  if (/learning-decision|\blearningDecision\b/.test(input.script)) {
    throw new TicketError("Решение по анализу принимает человек в тикете.");
  }
  const gitPublish = /\bgit\s+(?:-C\s+\S+\s+)?(?:push|merge)\b/;
  const deploy = /(?:^|[;&|])\s*(?:(?:ba|z)?sh\s+)?["']?(?:\S*\/)?deploy\.sh\b/m;
  const factoryDecision = /\btsf\s+(?:cli\s+)?(?:deploy\s+run|tickets\s+(?:approve|merge))\b|\/v1\/tickets\/[^\s/]+\/(?:command|answer|merge|local-commit)\b/;
  if (gitPublish.test(input.script) || deploy.test(input.script) || factoryDecision.test(input.script)) {
    throw new TicketError("Use the existing merge and deploy tools for these operations.");
  }
}

async function context(root: string, id: string, directory: CommandInput["directory"]) {
  const base = realpathSync(root);
  const target = directory === "worktree" ? worktreePath(base, id) : base;
  const cwd = realpathSync(target);
  if (cwd !== target || realpathSync(await git(cwd, ["rev-parse", "--show-toplevel"])) !== cwd) {
    throw new TicketError("The command directory must be the actual checkout.");
  }
  const hash = createHash("sha256");
  for (const flags of [[], ["--cached"]]) {
    hash.update(await gitOutput(cwd, ["diff", "--no-ext-diff", "--no-textconv", "--binary", ...flags, "--"])).update("\0");
  }
  hash.update(await gitOutput(cwd, ["status", "--porcelain", "-z"]));
  const branch = await git(cwd, ["symbolic-ref", "--short", "HEAD"]);
  if (directory === "worktree" && branch !== branchName(id)) throw new TicketError("Wrong ticket branch.");
  const commit = await git(cwd, ["rev-parse", "HEAD"]);
  return { account: `${userInfo().username}@${hostname()}`, cwd, branch, commit, snapshot: hash.digest("hex") };
}

// The process gets a non-interactive shell and the OS user's normal paths, without factory credentials.
function run(cmd: TicketCommand, token: string, signal: AbortSignal): Promise<Result> {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "LC_ALL", "SSH_AUTH_SOCK"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((resolve) => {
    const child = spawn("/bin/bash", ["--noprofile", "--norc", "-c", cmd.script], {
      cwd: cmd.cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const capture = (chunk: string) => { output = (output + chunk).slice(-64_000); };
    child.stdout.setEncoding("utf8").on("data", capture);
    child.stderr.setEncoding("utf8").on("data", capture);
    function stop() {
      if (!child.pid) return;
      // The detached group includes the script's children, even if the shell has already exited.
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already stopped */ }
    }
    const timer = setTimeout(() => { timedOut = true; stop(); }, 600_000);
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", () => capture("\nНе удалось запустить процесс."));
    child.once("close", (code, killedBy) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      const status = signal.aborted ? "Фабрика остановлена." : timedOut ? "Превышено время выполнения (10 мин)." :
        killedBy ? `Сигнал ${killedBy}` : `Код выхода ${code ?? "неизвестен"}`;
      const text = clean(output, token).trim();
      const tail = text.length > 6000 ? "…\n" + text.slice(-6000) : text;
      resolve({
        outcome: signal.aborted ? "interrupted" : code === 0 && !timedOut ? "succeeded" : "failed",
        detail: [status, tail].filter(Boolean).join("\n"),
      });
    });
  });
}

export class CommandService {
  private readonly config: Config;
  private readonly tickets: TicketStore;
  private readonly agent: () => AgentService;
  private readonly active = new Set<Promise<void>>();
  private readonly controller = new AbortController();

  constructor(config: Config, tickets: TicketStore, agent: () => AgentService) {
    this.config = config;
    this.tickets = tickets;
    this.agent = agent;
  }

  async ask(id: string, input: CommandInput): Promise<Ticket> {
    validate(input, this.config.token);
    const ticket = this.tickets.get(id);
    if (!ticket) throw new TicketError("No such ticket.");
    const { commit, ...location } = await context(this.config.paths.rootDir, id, input.directory);
    if (this.tickets.get(id)?.updatedAt !== ticket.updatedAt) throw new TicketError("The ticket changed. Review it first.");
    return this.tickets.askGate(id, {
      commit, question: input.purpose,
      command: { ...location, directory: input.directory, key: randomBytes(9).toString("base64url"), script: input.script, impact: input.impact },
    });
  }

  answer(id: string, key: string, decision: CommandDecision): void {
    if (this.controller.signal.aborted) throw new TicketError("Фабрика останавливается.");
    const ticket = this.tickets.decideCommand(id, key, decision === "run");
    this.followUp(decision === "run" ? this.execute(ticket) : Promise.resolve(ticket));
  }

  private async execute(ticket: Ticket): Promise<Ticket> {
    const gate = ticket.gate!;
    const cmd = gate.command!;
    const current = await context(this.config.paths.rootDir, ticket.id, cmd.directory).catch(() => undefined);
    const signal = this.controller.signal;
    let result: Result;
    if (signal.aborted) {
      result = { outcome: "interrupted", detail: "Фабрика остановлена до запуска." };
    } else if (!current || current.cwd !== cmd.cwd || current.account !== cmd.account ||
        current.branch !== cmd.branch || current.commit !== gate.commit || current.snapshot !== cmd.snapshot) {
      result = { outcome: "stale", detail: "Изменились каталог, пользователь, ветка, коммит или рабочие файлы. Нужен новый запрос." };
    } else {
      result = await run(cmd, this.config.token, signal).catch(() => ({ outcome: "failed" as const, detail: "Не удалось запустить процесс." }));
    }
    return this.tickets.finishCommand(ticket.id, cmd.key, result.outcome, result.detail);
  }

  private followUp(result: Promise<Ticket>) {
    const work = result.then(async (ticket) => {
      try {
        await this.agent().sendAnswer(ticket, "answered");
      } catch {
        // The outcome is durable and the ticket is actionable for the next board run.
        this.tickets.addNote(ticket.id, "Результат сохранён. Агент получит его при следующем обходе доски.", "system");
      }
    });
    this.active.add(work);
    void work.then(() => this.active.delete(work), () => this.active.delete(work));
  }

  recover(): void {
    for (const ticket of this.tickets.list()) {
      if (ticket.gateKind !== "command" || ticket.gateStatus !== "running") continue;
      const key = this.tickets.get(ticket.id)!.gate!.command!.key;
      this.followUp(Promise.resolve(this.tickets.finishCommand(ticket.id, key, "interrupted",
        "Фабрика перезапустилась до записи результата. Агент проверит состояние без повторного запуска.")));
    }
  }

  async settle(): Promise<void> {
    await Promise.all(this.active);
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.settle();
  }
}
