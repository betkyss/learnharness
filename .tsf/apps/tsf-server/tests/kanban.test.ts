// LearnHarness Kanban SDLC tests: worktree guard, tickets CRUD, proof upload, commit-pinned human gate,
// tsf.answer tracing, offline pending_deploy queuing, cron gates, and settings.json dirty-merge tolerance.
import assert from "node:assert/strict";
import fs, { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEPLOY_PENDING_JOB_ID,
  WORK_BOARD_JOB_ID,
  TsfError,
  type CronStatus,
  type DeployTargetStatus,
  type Settings,
  type Ticket,
  type TicketMeta,
  type TracesPage,
} from "@tsf/shared";
import { checkKanbanGuard } from "../harness_engineering/kanban/guard.ts";
import { ticketsTool } from "../harness_engineering/kanban/tools/tickets.ts";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import { openDb } from "../src/factory/db.ts";
import { TicketError } from "../src/factory/tickets.ts";
import { createWorktree, git, mergePinnedCommit } from "../src/factory/worktree.ts";
import { TOKEN, boot, tempDir } from "./domain-boot.ts";

test("kanban guard blocks mutations outside .worktrees and git push while allowing read-only commands and worktree edits", () => {
  const root = "/repo";
  for (const command of ["just tsf cli jobs run analyze-learning-friction", "curl -X POST /v1/tickets/learning-review-1/learning-decision",
    "curl -X POST /v1/jobs/analyze-learning-friction/run", "just tsf cli cron run analyze-learning-friction"]) {
    assert.match(checkKanbanGuard("bash", { command }, root) ?? "", /jobs_run/);
  }
  assert.equal(checkKanbanGuard("write", { path: ".worktrees/fix-scroll/app/page.tsx" }, root), undefined);
  assert.equal(checkKanbanGuard("edit", { path: "/repo/.worktrees/fix-scroll/src/a.ts" }, root), undefined);
  assert.match(checkKanbanGuard("write", { path: "app/page.tsx" }, root) ?? "", /inside \.worktrees/);
  assert.match(checkKanbanGuard("write", { path: ".worktrees/fix-scroll/.env" }, root) ?? "", /\.env/);
  assert.match(checkKanbanGuard("edit", { path: ".tsf/settings.json" }, root) ?? "", /\.tsf/);
  assert.equal(checkKanbanGuard("bash", { command: "cat package.json 2>&1 | head -20" }, root), undefined);
  assert.equal(checkKanbanGuard("bash", { command: "git status -sb && git log -n 5 --oneline" }, root), undefined);
  assert.equal(checkKanbanGuard("bash", { command: "cd .worktrees/fix-scroll && npm run typecheck && git add -A && git commit -m 'fix'" }, root), undefined);
  assert.match(checkKanbanGuard("bash", { command: "cd .worktrees/fix-scroll && git push origin tsf/fix-scroll" }, root) ?? "", /git push is blocked/);
  assert.match(checkKanbanGuard("bash", { command: "git merge tsf/fix-scroll" }, root) ?? "", /main checkout/);
  assert.match(checkKanbanGuard("bash", { command: "npm install left-pad" }, root) ?? "", /installing packages/);
  assert.match(checkKanbanGuard("bash", { command: "echo hi > app/page.tsx" }, root) ?? "", /mutating files/);
  assert.match(checkKanbanGuard("bash", { command: "pkill -f next" }, root) ?? "", /pkill/);
});

test("retiring old lesson drafts frees only their keys and leaves submitted tickets and previous deletions alone", () => {
  const file = join(tempDir(), "tsf.sqlite");
  let db = openDb(file);
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  // Recreate the previous schema for a restart with existing draft and submitted tickets.
  db.exec(`DROP TABLE archived_lesson_drafts;
    ALTER TABLE tickets DROP COLUMN report_context;
    PRAGMA user_version = ${version-1};`);
  for (const status of ["discussion", "cancelled", "queue", "done"]) {
    db.prepare(`INSERT INTO tickets (id,title,status,position,created_at,updated_at,episode_key,discussion)
      VALUES (?,?,?,0,1,1,?,?)`).run(status,status,status,"group:65:"+status,'{"report":65}');
  }
  db.exec("INSERT INTO deleted_episodes VALUES ('old')");
  db.close();
  db = openDb(file);
  assert.deepEqual(db.prepare("SELECT id FROM tickets ORDER BY id").all().map(row => row.id), ["done","queue"]);
  assert.deepEqual(db.prepare("SELECT episode_key FROM deleted_episodes").all().map(row => row.episode_key), ["old"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM archived_lesson_drafts").get()!.n, 2);
  db.close();
});

test("get returns long lesson context in full and legacy draft statuses are unavailable", async () => {
  const f = await boot();
  try {
    const store = f.factory.tickets;
    const context = "э".repeat(23999) + "📚" + "я".repeat(19000);
    const ticket = store.createReportTicket("group:65:test", "Проблема урока", "Исправь", context);
    const tool = ticketsTool(f.factory);
    const get = async (context_offset?:number) => {
      const result = await tool.execute({ action:"get", id:ticket.id, context_offset }, {} as never, f.factory.durable.ctx);
      assert.ok(result.output);
      const item = result.output[0];
      assert.equal(item.type,"text");
      return item.text;
    };
    const first = await get();
    assert.match(first, /context_offset 23999/);
    const last = await get(23999);
    assert.ok(last.includes(context.slice(23999)));
    assert.match(last, /End of lesson context/);
    assert.throws(() => store.update(ticket.id, {status:"discussion" as never}));
    assert.throws(() => store.create({title:"Old", status:"cancelled" as never}));
    assert.equal(store.update(ticket.id, {description:"Изменено", status:"plan"}).status, "plan");
    assert.equal(store.reportContext(ticket.id), context);
    store.delete(ticket.id);
    assert.throws(() => store.createReportTicket("group:65:test", "Повтор", "", context));
    assert.equal(store.reportContext(ticket.id), undefined);
  } finally { await f.close(); }
});

test("the agent cancels without losing evidence, approvals expire and only Queue reopens the ticket", async () => {
  const f = await boot();
  try {
    const { tickets, deploy } = f.factory;
    const { id } = tickets.createReportTicket("group:65:cancel", "Исправление", "Описание", "Контекст урока");
    tickets.update(id, { status: "in_progress", worktree: "/test", branch: "tsf/" + id, plan: [{ text: "Шаг" }] });
    tickets.addProof(id, { file: "proof.png", caption: "До" }, "agent");
    tickets.addNote(id, "Сохранить", "user");
    tickets.askGate(id, { commit: "abc12345", question: "Слить?" });
    const before = tickets.answerGate(id, "approved");
    const tool = ticketsTool(f.factory);
    const result = await tool.execute({ action: "update", id, status: "cancelled" }, {} as never, f.factory.durable.ctx);
    assert.ok(!result.isError);
    const after = tickets.get(id)!;
    assert.equal(after.status, "cancelled");
    assert.equal(after.gate, undefined);
    assert.equal(after.branch, before.branch);
    assert.equal(after.worktree, before.worktree);
    assert.deepEqual(after.plan, before.plan);
    assert.deepEqual(after.proofs, before.proofs);
    assert.deepEqual(after.notes.slice(0, -1), before.notes);
    assert.equal(tickets.reportContext(id), "Контекст урока");
    assert.deepEqual(tickets.actionable(), []);
    assert.deepEqual(tickets.pendingDeploy(), []);
    const cancelled = (id: string) => tickets.get(id)?.status === "cancelled";
    assert.match(checkKanbanGuard("edit", { path: `.worktrees/${id}/app.ts` }, "/repo", cancelled)!, /cancelled/);
    assert.match(checkKanbanGuard("bash", { command: `cd .worktrees/${id} && npm test` }, "/repo", cancelled)!, /cancelled/);
    assert.match(checkKanbanGuard("bash", { command: `git -C /repo/.worktrees/${id} add .` }, "/repo", cancelled)!, /cancelled/);
    assert.equal(checkKanbanGuard("edit", { path: ".worktrees/another/app.ts" }, "/repo", cancelled), undefined);
    assert.deepEqual(tickets.markDeployed([id], "abcdef123"), []);
    await assert.rejects(deploy.mergeAndDeploy(id), /approved/);
    assert.throws(() => tickets.askGate(id, { question: "Again?", commit: "abc12345" }), /отменён/);
    assert.throws(() => tickets.update(id, { status: "in_progress" }), /очередь/);
    await f.api.call("ticketUpdate", { params: { id }, body: { status: "queue" } });
    assert.equal(tickets.actionable()[0].id, id);
    await assert.rejects(deploy.mergeAndDeploy(id), /approved/);
    for (const status of ["done", "pending_deploy"] as const) {
      const closed = tickets.create({ title: status, status });
      assert.throws(() => tickets.update(closed.id, { status: "cancelled" }));
    }
    const release = tickets.beginMerge(id);
    assert.throws(() => tickets.update(id, { status: "cancelled" }), /Слияние/);
    release();
    tickets.update(id, { mergedCommit: "abc12345" });
    assert.throws(() => tickets.update(id, { status: "cancelled" }));
  } finally { await f.close(); }
});

test("kanban tickets, proof upload, commit-pinned human gate, tsf.answer tracing, offline pending_deploy and cron gates", async () => {
  let macbookOnline = false;
  let headSha = "1111111111111111111111111111111111111111";
  let buildCalls = 0;
  let deployCalls = 0;
  const executor: DeployExecutor = {
    async probe() {
      return macbookOnline;
    },
    async gitHead() {
      return headSha;
    },
    async merge(_root, opts) {
      if (opts.expectedCommit === "deadbeef0000") {
        throw new TicketError("Branch moved from approved commit deadbeef0.");
      }
      headSha = "2222222222222222222222222222222222222222";
      return { mergedCommit: headSha, pushed: true };
    },
    async build(rootDir) {
      buildCalls++;
      fs.mkdirSync(join(rootDir, "dist", "mac-arm64", "LearnHarness.app"), { recursive: true });
    },
    async deploy() {
      deployCalls++;
      if (!macbookOnline) return { status: "offline", error: "MacBook (macbook) is offline or unreachable over SSH." };
      return { status: "ok", output: "Deployed LearnHarness.app cleanly." };
    },
  };

  const fakeRoot = tempDir("tsf-fake-root-");
  const f = await boot(undefined, { provider: "faux", deployExecutor: executor, rootDir: fakeRoot });
  try {
    // 1. CRUD + validation (TicketError -> 400) + subtasks + note + proof
    await assert.rejects(f.api.call("ticketCreate", { body: { title: "" } }), (e: TsfError) => e.status === 400);
    const created = await f.api.call<Ticket>("ticketCreate", {
      body: { title: "Fix mobile scroll", description: "Keep scroll anchored on iOS.", priority: "high" },
    });
    assert.equal(created.id, "fix-mobile-scroll");
    assert.equal(created.status, "queue");
    const planned = await f.api.call<Ticket>("ticketUpdate", {
      params: { id: created.id },
      body: { status: "in_progress", plan: [{ text: "Fix anchor hook", done: true }, { text: "Add regression test", done: false }] },
    });
    assert.equal(planned.planDone, 1);
    assert.equal(planned.planTotal, 2);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const withProof = await f.api.call<Ticket>("ticketProof", {
      params: { id: created.id },
      body: { data: `data:image/png;base64,${png}`, caption: "Mobile viewport proof" },
    });
    assert.equal(withProof.proofCount, 1);
    assert.match(withProof.proofs[0].url, /^\/images\/proof-/);

    // 2. Ask human gate -> review, then approve -> tsf.answer trace + transcript attribution
    const asked = f.factory.tickets.askGate(created.id, { question: "Ready to merge & deploy?", commit: "aaaa11112222" });
    assert.equal(asked.status, "review");
    assert.equal(asked.gate?.status, "pending");

    // Work-the-board gate skips while only pending-review ticket exists
    f.factory.cron.start(async (j, at, requestId) => f.factory.agent().sendCron(j, at, requestId));
    f.factory.cron.stop();
    const cursor = f.factory.cron as unknown as { cursor: number };
    const now = Date.now();
    await f.api.call("cronUpdate", { params: { id: WORK_BOARD_JOB_ID }, body: { schedule: "* * * * *", enabled: true } });
    await f.api.call("cronUpdate", { params: { id: DEPLOY_PENDING_JOB_ID }, body: { schedule: "* * * * *", enabled: true } });
    cursor.cursor = now - 61_000;
    await f.factory.cron.tick(now);
    let jobs = await f.api.call<CronStatus[]>("cronList");
    assert.match(jobs.find((j) => j.id === WORK_BOARD_JOB_ID)?.skipped?.reason ?? "", /no actionable tickets/);
    assert.match(jobs.find((j) => j.id === DEPLOY_PENDING_JOB_ID)?.skipped?.reason ?? "", /no tickets awaiting deploy/);

    // Engineer approves via human-only endpoint
    const answered = await f.api.call<{ ticket: Ticket }>("ticketAnswer", {
      params: { id: created.id },
      body: { decision: "approved", note: "Ship it" },
    });
    assert.equal(answered.ticket.gate?.status, "approved");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    const answerTraces = await f.api.call<TracesPage>("traces", { query: { source: "answer" } });
    assert.equal(answerTraces.runs.length, 1);
    assert.equal(answerTraces.runs[0].label, "Fix mobile scroll");
    const transcript = await (await fetch(`${f.url}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
    assert.match(transcript, /### Answer: Fix mobile scroll/);

    // 3. Merge + build when MacBook is offline -> ticket moves to pending_deploy without losing merge/build
    const offlineOutcome = await f.factory.deploy.mergeAndDeploy(created.id);
    assert.equal(offlineOutcome.status, "pending_deploy");
    assert.equal(buildCalls, 1);
    assert.equal(deployCalls, 1);
    const pendingTicket = await f.api.call<Ticket>("ticketGet", { params: { id: created.id } });
    assert.equal(pendingTicket.status, "pending_deploy");
    assert.equal(pendingTicket.mergedCommit, headSha);

    // 4. deploy-pending cron gate skips while MacBook is offline (0 tokens)
    cursor.cursor = now + 59_000;
    await f.factory.cron.tick(now + 120_000);
    jobs = await f.api.call<CronStatus[]>("cronList");
    assert.match(jobs.find((j) => j.id === DEPLOY_PENDING_JOB_ID)?.skipped?.reason ?? "", /offline/);

    // 5. Add a second pending_deploy ticket, bring MacBook online -> probe updates state, cron gate opens, deployRun closes BOTH
    const t2 = await f.api.call<Ticket>("ticketCreate", { body: { title: "Second fix" } });
    f.factory.tickets.markMergedPendingDeploy(t2.id, headSha, "MacBook offline");
    macbookOnline = true;
    const probed = await f.api.call<DeployTargetStatus>("deployStatus", { query: { probe: "1" } });
    assert.equal(probed.reachable, true);
    assert.equal(probed.pendingCount, 2);

    const deployRes = await f.api.call<{ status: string; deployedTicketIds: string[] }>("deployRun", { body: {} });
    assert.equal(deployRes.status, "deployed");
    assert.deepEqual(deployRes.deployedTicketIds.sort(), ["fix-mobile-scroll", "second-fix"]);
    assert.equal(buildCalls, 1, "reuses fresh build when HEAD already matches dist/mac-arm64/LearnHarness.app");
    await f.api.call("deployRun", { body: { forceRebuild: true } });
    assert.equal(buildCalls, 2, "forceRebuild triggers a fresh build");
    const list = await f.api.call<TicketMeta[]>("ticketList");
    assert.ok(list.every((t) => t.status === "done" && t.deployedCommit === headSha));

    // 6. Commit-pinned merge refuses when branch moved since approval
    const t3 = await f.api.call<Ticket>("ticketCreate", { body: { title: "Pinned test" } });
    f.factory.tickets.askGate(t3.id, { question: "Merge?", commit: "deadbeef0000" });
    f.factory.tickets.answerGate(t3.id, "approved");
    await assert.rejects(f.factory.deploy.mergeAndDeploy(t3.id), (e: Error) => e.name === "TicketError" && /Branch moved/.test(e.message));

    // 6b. Structured questions: options + multi-select + custom answer + move to Queue on submit
    const tq = await f.api.call<Ticket>("ticketCreate", { body: { title: "Clarify UX options" } });
    const askedQ = f.factory.tickets.askGate(tq.id, {
      kind: "question",
      question: "Need two UX choices before implementing.",
      commit: "aaaa11112222",
      questions: [
        {
          id: "placement",
          prompt: "Where should the button live?",
          options: [
            { id: "top", label: "Top bar", description: "Always visible" },
            { id: "modal", label: "Settings modal" },
          ],
        },
        {
          id: "targets",
          prompt: "Which clients?",
          multiSelect: true,
          options: [{ id: "web", label: "Web UI" }, { id: "tg", label: "Telegram" }],
        },
      ],
    });
    assert.equal(askedQ.status, "review");
    assert.equal(askedQ.gateKind, "question");
    assert.equal(askedQ.gate?.questions?.length, 2);

    // Rejects missing answer for Q2 and rejects Approve on question gates
    await assert.rejects(
      f.api.call("ticketAnswer", { params: { id: tq.id }, body: { decision: "approved" } }),
      (e: TsfError) => e.status === 400,
    );
    await assert.rejects(
      f.api.call("ticketAnswer", {
        params: { id: tq.id },
        body: { decision: "answered", answers: [{ questionId: "placement", selected: ["top"] }] },
      }),
      (e: TsfError) => e.status === 400 && /question 2/i.test(e.message),
    );

    // Valid structured answers + optional note -> gate.status = "answered", card returns to Queue
    const answeredQ = await f.api.call<{ ticket: Ticket }>("ticketAnswer", {
      params: { id: tq.id },
      body: {
        decision: "answered",
        note: "Keep it minimal",
        answers: [
          { questionId: "placement", selected: [], custom: "Inside ticket header" },
          { questionId: "targets", selected: ["web", "tg"] },
        ],
      },
    });
    assert.equal(answeredQ.ticket.status, "queue");
    assert.equal(answeredQ.ticket.gate?.status, "answered");
    assert.equal(answeredQ.ticket.gate?.answers?.length, 2);
    assert.equal(answeredQ.ticket.gate?.answers?.[0].custom, "Inside ticket header");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);

    // 7. Kanban settings validation + hand-edit preservation
    const updatedCfg = await f.api.call<Settings>("settingsPatch", { body: { kanban: { probeIntervalSec: 30, pushOnMerge: false } } });
    assert.equal(updatedCfg.kanban.probeIntervalSec, 30);
    assert.equal(updatedCfg.kanban.pushOnMerge, false);
    await assert.rejects(f.api.call("settingsPatch", { body: { kanban: { probeIntervalSec: 5 } } }), (e: TsfError) => e.status === 400);
  } finally {
    await f.close();
  }
});

test("mergePinnedCommit allows live unstaged edits in .tsf/settings.json while blocking other dirty tracked files", async () => {
  const repo = tempDir("tsf-wt-merge-");
  fs.mkdirSync(join(repo, ".tsf"), { recursive: true });
  writeFileSync(join(repo, ".tsf", "settings.json"), '{"name":"Test"}\n');
  writeFileSync(join(repo, "app.ts"), "export const v = 1;\n");
  await git(repo, ["init", "-b", "main-fork"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "init"]);

  const wt = await createWorktree(repo, "main-fork", "ui-fix");
  writeFileSync(join(wt.path, "app.ts"), "export const v = 2;\n");
  await git(wt.path, ["add", "app.ts"]);
  await git(wt.path, ["commit", "-m", "bump v"]);
  const ticketHead = await git(wt.path, ["rev-parse", "HEAD"]);

  // Live unstaged edit in .tsf/settings.json (like switching model grade in UI) must not block merge.
  writeFileSync(join(repo, ".tsf", "settings.json"), '{"name":"Test","model":"S+"}\n');
  // Unrelated dirty tracked file must still block merge.
  writeFileSync(join(repo, "app.ts"), "export const v = 999;\n");
  await assert.rejects(
    mergePinnedCommit(repo, {
      baseBranch: "main-fork",
      remote: "origin",
      pushOnMerge: false,
      ticketId: "ui-fix",
      ticketTitle: "UI fix",
      expectedCommit: ticketHead,
    }),
    (e: Error) => e.name === "TicketError" && /app\.ts/.test(e.message),
  );

  // Restore app.ts while keeping .tsf/settings.json dirty -> merge succeeds and keeps settings.json intact.
  await git(repo, ["checkout", "--", "app.ts"]);
  const res = await mergePinnedCommit(repo, {
    baseBranch: "main-fork",
    remote: "origin",
    pushOnMerge: false,
    ticketId: "ui-fix",
    ticketTitle: "UI fix",
    expectedCommit: ticketHead,
  });
  assert.match(res.mergedCommit, /^[0-9a-f]{40}$/);
  assert.equal(readFileSync(join(repo, "app.ts"), "utf8"), "export const v = 2;\n");
  assert.equal(readFileSync(join(repo, ".tsf", "settings.json"), "utf8"), '{"name":"Test","model":"S+"}\n');
});

test("complete_research closes verified work only and preserves human gates", async () => {
  const rootDir = tempDir("tsf-research-");
  await git(rootDir, ["init", "-b", "main-fork"]);
  await git(rootDir, ["config", "user.email", "test@example.com"]);
  await git(rootDir, ["config", "user.name", "Test"]);
  await git(rootDir, ["commit", "--allow-empty", "-m", "base"]);
  const f = await boot(undefined, { provider: "faux", rootDir });
  try {
    const store = f.factory.tickets;
    const tool = ticketsTool(f.factory);
    const complete = (id: string, note = "Verified the comparison on the report page.") =>
      tool.execute({ action: "complete_research", id, note }, {} as never, f.factory.durable.ctx);
    const prepare = async (id: string) => {
      const wt = await createWorktree(rootDir, "main-fork", id);
      store.create({ id, title: "Compare", status: "in_progress" });
      store.update(id, { worktree: wt.path, branch: wt.branch, plan: [{ text: "Compare", done: true }] });
      return wt.path;
    };
    const id = "comparison";
    const path = await prepare(id);
    assert.ok((await complete(id, " ")).isError);
    store.update(id, { plan: [] });
    assert.ok((await complete(id)).isError);
    store.update(id, { plan: [{ text: "Compare" }] });
    assert.ok((await complete(id)).isError);
    store.update(id, { plan: [{ text: "Compare", done: true }] });
    writeFileSync(join(path, "change"), "test");
    assert.ok((await complete(id)).isError);
    await git(path, ["add", "change"]);
    await git(path, ["commit", "-m", "implementation"]);
    assert.ok((await complete(id)).isError);
    assert.equal(store.get(id)?.status, "in_progress");
    assert.equal(store.get(id)?.notes.length, 0);
    await prepare("waiting");
    store.askGate("waiting", { question: "Approve?", commit: "aaaa11112222" });
    assert.ok((await complete("waiting")).isError);
    assert.equal(store.get("waiting")?.gateStatus, "pending");
    await prepare("ready");
    assert.ok(!(await complete("ready", "Report checked")).isError);
    assert.equal(store.get("ready")?.status, "done");
    assert.equal(store.get("ready")?.notes.at(-1)?.text, "Report checked");
    assert.ok((await complete("ready")).isError);
  } finally {
    await f.close();
  }
});
