import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TracesPage } from "@tsf/shared";
import { checkKanbanGuard } from "../harness_engineering/kanban/guard.ts";
import { createWorktree, git } from "../src/factory/worktree.ts";
import { boot, tempDir } from "./domain-boot.ts";

const id = "deploy-repair-67a227604";
const installer = ".tsf/scripts/deploy.sh";
const input = {
  directory: "worktree" as const, purpose: "Исправить установщик", impact: "Меняет только скрипт рабочей копии.",
  script: [
    "python3 - <<'PY'",
    "from pathlib import Path",
    "p = Path('.tsf/scripts/deploy.sh')",
    "p.write_text(p.read_text() + '# one change\\n')",
    "PY",
    "bash -n .tsf/scripts/deploy.sh && git diff --check && echo checked",
  ].join("\n"),
};

async function fixture() {
  const root = tempDir("tsf-command-");
  await git(root, ["init", "-b", "main-fork"]);
  await git(root, ["config", "user.name", "Factory test"]);
  await git(root, ["config", "user.email", "test@example.test"]);
  mkdirSync(join(root, ".tsf/scripts"), { recursive: true });
  writeFileSync(join(root, installer), "# initial\n");
  writeFileSync(join(root, ".gitignore"), ".worktrees/\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "initial"]);
  const wt = await createWorktree(root, "main-fork", id);
  const f = await boot(undefined, { rootDir: root });
  f.factory.tickets.create({ id, title: "Repair", status: "in_progress" });
  f.factory.tickets.update(id, { worktree: wt.path, branch: wt.branch });
  const result = () => f.factory.tickets.get(id)!;
  const decide = (key: string, decision: string) => f.api.call("ticketCommand", {
    params: { id, key }, body: { decision, script: "exit 99", directory: "root" },
  });
  return { f, root, wt, decide, result, ...f.factory };
}

test("a protected installer edit runs from the stored script once, with a separate merge decision", async () => {
  const { f, commands, tickets, result, decide, root, wt } = await fixture();
  try {
    assert.match(checkKanbanGuard("edit", { path: join(wt.path, installer) }, root)!, /kanban_ask_command/);
    assert.match(checkKanbanGuard("bash", { command: "POST /v1/tickets/repair/command/request" }, root)!, /only the engineer/);
    const asked = await commands.ask(id, input);
    const key = asked.gate!.command!.key;
    assert.equal(asked.status, "review");
    assert.equal(asked.gateKind, "command");
    assert.equal(asked.gate?.command?.script, input.script);
    assert.deepEqual(tickets.actionable(), []);
    assert.throws(() => tickets.answerGate(id, "approved"));
    assert.throws(() => tickets.askGate(id, { question: "Replace?", commit: wt.head! }));
    assert.throws(() => tickets.update(id, { status: "in_progress" }));
    await assert.rejects(decide("expired", "run"));
    await assert.rejects(decide(key, "approved"));
    assert.equal(readFileSync(join(wt.path, installer), "utf8"), "# initial\n");
    const attempts = await Promise.allSettled([decide(key, "run"), decide(key, "run")]);
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "succeeded");
    assert.match(result().gate!.note!, /Код выхода 0\nchecked/);
    assert.equal(result().status, "queue");
    assert.equal(result().notes.at(-1)?.by, "system");
    assert.equal(readFileSync(join(root, installer), "utf8"), "# initial\n");
    assert.equal(readFileSync(join(wt.path, installer), "utf8"), "# initial\n# one change\n");
    await assert.rejects(decide(key, "run"));
    await assert.rejects(f.factory.deploy.mergeAndDeploy(id), /approved human gate/);
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    const traces = await f.api.call<TracesPage>("traces", { query: { source: "answer" } });
    assert.equal(traces.runs.length, 1);
    assert.equal(traces.runs[0].label, "Repair");
    await git(wt.path, ["commit", "-am", "one approved edit"]);
    const approval = tickets.askGate(id, { question: "Merge?", commit: await git(wt.path, ["rev-parse", "HEAD"]) });
    assert.equal(approval.gateKind, "approval");
    assert.equal(approval.gateStatus, "pending");
    assert.ok(approval.notes.some((n) => n.text.includes("checked")));
  } finally { await f.close(); }
});

test("cancelling withdraws a pending command and cannot interrupt a running one", async () => {
  const { f, commands, tickets, decide, result } = await fixture();
  try {
    const ask = async () => (await commands.ask(id, input)).gate!.command!.key;
    const key = await ask();
    await f.api.call("ticketUpdate", { params: { id }, body: { status: "cancelled" } });
    assert.equal(result().gate, undefined);
    await assert.rejects(decide(key, "run"));
    assert.deepEqual(tickets.actionable(), []);
    tickets.update(id, { status: "queue" });
    const fresh = await ask();
    tickets.decideCommand(id, fresh, true);
    assert.throws(() => tickets.update(id, { status: "cancelled" }));
    tickets.finishCommand(id, fresh, "interrupted", "test");
  } finally { await f.close(); }
});

test("decline, moved branch, new commit, and changed tracked files never execute a stale command", async () => {
  const { f, commands, result, decide, wt } = await fixture();
  try {
    const ask = async () => (await commands.ask(id, { ...input, script: "touch ran" })).gate!.command!.key;
    const declined = await ask();
    await decide(declined, "decline");
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "declined");
    f.factory.tickets.update(id, { status: "review" });
    assert.deepEqual(f.factory.tickets.actionable(), []);
    f.factory.tickets.update(id, { status: "in_progress" });
    const key = await ask();
    await assert.rejects(decide(declined, "run"));
    await git(wt.path, ["switch", "-c", "wrong-branch"]);
    await decide(key, "run");
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "stale");
    await git(wt.path, ["switch", wt.branch]);
    const old = await ask();
    await git(wt.path, ["commit", "--allow-empty", "-m", "moved"]);
    await decide(old, "run");
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "stale");
    const changed = await ask();
    appendFileSync(join(wt.path, installer), "echo edited\n");
    await decide(changed, "run");
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "stale");
    assert.equal(existsSync(join(wt.path, "ran")), false);
  } finally { await f.close(); }
});

test("failed root command returns bounded, redacted output and cannot be retried by replaying the decision", async () => {
  const { f, root, result, commands, decide } = await fixture();
  try {
    for (const script of ["git push origin main-fork", "bash .tsf/scripts/deploy.sh", "echo api_key=example", "echo \u202ehidden"]) {
      await assert.rejects(commands.ask(id, { ...input, script }));
    }
    const asked = await commands.ask(id, { ...input, directory: "root",
      script: "echo ran >> log; printf '%08000d\\n' 0 >&2; printf 'password%s\\n' '=private' >&2; exit 17",
    });
    const key = asked.gate!.command!.key;
    await decide(key, "run");
    await commands.settle();
    assert.equal(result().gate?.command?.outcome, "failed");
    assert.match(result().gate!.note!, /Код выхода 17/);
    assert.match(result().gate!.note!, /redacted/);
    assert.match(result().gate!.note!, /…/);
    assert.doesNotMatch(result().gate!.note!, /private/);
    assert.ok(result().gate!.note!.length < 6100);
    await assert.rejects(decide(key, "run"));
    assert.equal(readFileSync(join(root, "log"), "utf8"), "ran\n");
  } finally { await f.close(); }
});

test("pending requests survive restart, a consumed key never relaunches an interrupted script", async () => {
  const { f, commands, root, wt } = await fixture();
  const key = (await commands.ask(id, { ...input, script: "touch restarted" })).gate!.command!.key;
  await f.close();
  const next = await boot(f.data, { rootDir: root });
  try {
    assert.equal(next.factory.tickets.get(id)?.gate?.command?.key, key);
    next.factory.tickets.decideCommand(id, key, true);
  } finally { await next.close(); }
  const last = await boot(f.data, { rootDir: root });
  try {
    await last.factory.commands.settle();
    assert.equal(last.factory.tickets.get(id)?.gate?.command?.outcome, "interrupted");
    assert.throws(() => last.factory.commands.answer(id, key, "run"));
    assert.equal(existsSync(join(wt.path, "restarted")), false);
  } finally { await last.close(); }
});
