// Upstream Sync tests: quiet $0 runs, commit detection & in-memory merge-tree conflict/overlap probe,
// active-ticket dedup, upstream-only auto-deploy guardrails, question-gate Approve blocking, and Telegram flows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  UPSTREAM_TICKET_PREFIX,
  TsfError,
  type JobRunInfo,
  type Settings,
  type Ticket,
} from "@tsf/shared";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import type { TelegramApi, TelegramKeyboard, TelegramUpdate } from "../src/factory/telegram.ts";
import { TicketError } from "../src/factory/tickets.ts";
import { boot, tempDir } from "./domain-boot.ts";

const REAL_JOBS_DIR = join(import.meta.dirname, "../jobs");

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function makeFakeTelegram() {
  const sent: { chatId: number; text: string; buttons?: TelegramKeyboard }[] = [];
  const callbacks: { id: string; text?: string }[] = [];
  const queue: TelegramUpdate[] = [];
  let nextUpdate = 1;
  let nextMessage = 1;
  const api: TelegramApi = {
    async getUpdates(offset) {
      const batch = queue.filter((u) => u.update_id >= offset);
      queue.length = 0;
      return batch;
    },
    async sendMessage(chatId, text, buttons) {
      sent.push({ chatId, text, buttons });
      return { message_id: nextMessage++, date: Math.floor(Date.now() / 1000) };
    },
    async deleteMessage() {},
    async showProof() { assert.fail("Unexpected proof upload"); },
    async answerCallback(id, text) {
      callbacks.push({ id, text });
    },
  };
  return {
    api,
    sent,
    callbacks,
    pushCallback(fromId: number, data: string) {
      queue.push({
        update_id: nextUpdate++,
        callback_query: { id: `cb-${nextUpdate}`, from: { id: fromId }, data, message: { message_id: nextUpdate, chat: { id: fromId, type: "private" } } },
      });
    },
    pushMessage(fromId: number, text: string) {
      queue.push({
        update_id: nextUpdate++,
        message: { message_id: nextUpdate, date: Math.floor(Date.now() / 1000), text, from: { id: fromId }, chat: { id: fromId, type: "private" } },
      });
    },
  };
}

function setupUpstreamAndForkRepos() {
  const base = tempDir("tsf-upstream-repos-");
  const upstreamBare = join(base, "upstream.git");
  const upstreamWork = join(base, "upstream-work");
  const forkRepo = join(base, "fork");

  mkdirSync(upstreamBare, { recursive: true });
  runGit(upstreamBare, ["init", "--bare", "-b", "main"]);

  runGit(base, ["clone", upstreamBare, upstreamWork]);
  writeFileSync(join(upstreamWork, "README.md"), "# LearnHarness\nbase line\n");
  writeFileSync(join(upstreamWork, "shared.ts"), "export const value = 'base';\n");
  runGit(upstreamWork, ["add", "."]);
  runGit(upstreamWork, ["commit", "-m", "initial commit"]);
  runGit(upstreamWork, ["push", "origin", "main"]);

  runGit(base, ["clone", upstreamBare, forkRepo]);
  runGit(forkRepo, ["checkout", "-b", "main-fork"]);
  // Remove origin pointing to upstreamBare so ensureUpstreamRemote adds `upstream`.
  runGit(forkRepo, ["remote", "remove", "origin"]);

  return { upstreamBare, upstreamWork, forkRepo };
}

test("upstream-sync job: quiet run costs $0, new commits trigger conflict/overlap probe and ticket, and active tickets dedup", async () => {
  const { upstreamBare, upstreamWork, forkRepo } = setupUpstreamAndForkRepos();
  const f = await boot(undefined, { provider: "faux", rootDir: forkRepo, jobsDir: REAL_JOBS_DIR });
  try {
    // Configure kanban upstream settings pointing at our temp bare upstream repo.
    const patched = await f.api.call<Settings>("settingsPatch", {
      body: { kanban: { baseBranch: "main-fork", upstreamRemote: "upstream", upstreamUrl: upstreamBare, upstreamBranch: "main" } },
    });
    assert.equal(patched.kanban.upstreamUrl, upstreamBare);
    assert.equal(patched.kanban.upstreamBranch, "main");

    // 1. Quiet run: 0 new commits -> finishes in code with $0 and no ticket.
    const quiet = await f.api.call<JobRunInfo>("jobRun", { params: { id: "upstream-sync" }, body: { waitMs: 20_000 } });
    assert.equal(quiet.status, "done", quiet.error);
    assert.equal((quiet.result as { status?: string })?.status, "up_to_date");
    assert.equal((quiet.result as { newCommits?: number })?.newCommits, 0);
    assert.equal(quiet.steps.map((s) => s.key).join(","), "fetch-upstream");
    assert.equal(f.factory.tickets.list().length, 0);

    // 2. Diverge fork and upstream on shared.ts + add clean upstream file + package.json change.
    writeFileSync(join(forkRepo, "shared.ts"), "export const value = 'fork-change';\n");
    writeFileSync(join(forkRepo, "fork-only.ts"), "export const forkOnly = true;\n");
    runGit(forkRepo, ["add", "."]);
    runGit(forkRepo, ["commit", "-m", "fork: custom changes"]);

    writeFileSync(join(upstreamWork, "shared.ts"), "export const value = 'upstream-change';\n");
    writeFileSync(join(upstreamWork, "new-feature.ts"), "export const fresh = 1;\n");
    runGit(upstreamWork, ["add", "."]);
    runGit(upstreamWork, ["commit", "-m", "feat: upstream feature"]);
    writeFileSync(join(upstreamWork, "package.json"), '{"name":"learnharness","version":"0.8.1"}\n');
    runGit(upstreamWork, ["add", "."]);
    runGit(upstreamWork, ["commit", "-m", "chore: bump version"]);
    runGit(upstreamWork, ["push", "origin", "main"]);
    const upstreamSha = runGit(upstreamWork, ["rev-parse", "HEAD"]);
    const upstreamShort = upstreamSha.slice(0, 7);

    // Run upstream-sync -> should detect 2 commits, textual conflict on shared.ts, create ticket, and invoke agent.
    const active = await f.api.call<JobRunInfo>("jobRun", { params: { id: "upstream-sync" }, body: { waitMs: 30_000 } });
    assert.equal(active.status, "done", active.error);
    assert.equal((active.result as { status?: string })?.status, "handled");
    assert.equal((active.result as { newCommits?: number })?.newCommits, 2);
    assert.equal((active.result as { cleanDryRun?: boolean })?.cleanDryRun, false);
    const ticketId = `${UPSTREAM_TICKET_PREFIX}${upstreamShort}`;
    const ticket = f.factory.tickets.get(ticketId);
    assert.ok(ticket, `expected ticket ${ticketId} to exist`);
    assert.equal(ticket.priority, "high");
    assert.match(ticket.description, /feat: upstream feature/);
    assert.match(ticket.description, /chore: bump version/);
    assert.match(ticket.description, /shared\.ts/);
    assert.match(ticket.description, /npm install/);

    // 3. Re-running while ticket is still active must NOT create a duplicate ticket or wake the agent.
    const dup = await f.api.call<JobRunInfo>("jobRun", { params: { id: "upstream-sync" }, body: { waitMs: 20_000 } });
    assert.equal(dup.status, "done", dup.error);
    assert.equal((dup.result as { status?: string })?.status, "already_in_progress");
    assert.equal(f.factory.tickets.list().length, 1);

    f.factory.tickets.update(ticketId, { status: "cancelled" });
    const rerun = () => f.api.call<JobRunInfo>("jobRun", { params: { id: "upstream-sync" }, body: { waitMs: 20_000 } });
    const skipped = await rerun();
    assert.equal((skipped.result as { status: string }).status, "cancelled");
    assert.deepEqual(skipped.steps.map(s => s.key), ["fetch-upstream"]);
    await assert.rejects(f.factory.deploy.autoMergeAndDeployUpstream(ticketId, { upstreamCommit: upstreamSha }), /отменён/);
    runGit(upstreamWork, ["commit", "--allow-empty", "-m", "New revision"]);
    runGit(upstreamWork, ["push", "origin", "main"]);
    assert.equal(((await rerun()).result as { status: string }).status, "handled");
    assert.equal(f.factory.tickets.get(ticketId)?.status, "cancelled");
    assert.equal(f.factory.tickets.list().length, 2);
  } finally {
    await f.close();
  }
});

test("upstream choices keep their origin across storage, Telegram and a pending question update", async () => {
  const tg = makeFakeTelegram();
  const f = await boot(undefined, { rootDir: tempDir("tsf-choices-"), telegramApi: tg.api });
  try {
    const owner = 123456789;
    await f.api.call("settingsPatch", { body: { telegram: { enabled: true, userId: owner } } });
    const { tickets, telegram } = f.factory;
    const { id } = tickets.create({ id: "upstream-sync-cafe123", title: "Plan" });
    const request = {
      kind: "question" as const, commit: "aaaa11112222",
      questions: [{ prompt: "Легенда?", options: [
        { label: "Оставить", origin: "fork" as const },
        { label: "Убрать", origin: "upstream" as const },
        { label: "По кнопке", description: "Новый вариант" },
      ] }],
    };
    const regular = tickets.create({ title: "Other" });
    assert.throws(() => tickets.askGate(regular.id, request), /upstream-sync/);
    const asked = tickets.askGate(id, request);
    assert.deepEqual(asked.gate?.questions?.[0].options.map((o) => o.origin), ["fork", "upstream", undefined]);
    await telegram.notifyAskApproval(id);
    const notice = tg.sent.at(-1)!;
    tg.pushCallback(owner, notice.buttons![0][0].data);
    await telegram.pollOnce();
    const options = tg.sent.at(-1)!.buttons!.slice(0, 3).flat().map(b => b.text);
    assert.match(options[0], /Оставить.*Наше/);
    assert.match(options[1], /Убрать.*Из оригинала/);
    assert.equal(options[2], "C. По кнопке");

    // A previous request was sent before badges were available. Keep its reply button usable.
    const before = tickets.askGate(id, { kind: "question", commit: request.commit, questions: [
      { prompt: "Фон?", options: ["Сплошной", "Прозрачный"] },
      { prompt: "Закрытие?", options: ["Кнопка", "Клик по фону"] },
    ] });
    await telegram.notifyAskApproval(id);
    const button = tg.sent.at(-1)!.buttons![1][0].data;
    const sent = tg.sent.length;
    const askedAt = before.gate!.askedAt;
    const patch = (origins: unknown[], at = askedAt) =>
      f.api.call<Ticket>("ticketOptionOrigins", { params: { id }, body: { askedAt: at, origins } });
    const local = { questionId: "q1", optionId: "o1", origin: "fork" };
    const incoming = { questionId: "q2", optionId: "o1", origin: "upstream" };
    const badRequest = (e: TsfError) => e.status === 400;
    await assert.rejects(patch([local], askedAt - 1), badRequest);
    await assert.rejects(patch([local, { ...incoming, origin: "unknown" }]), badRequest);
    await assert.rejects(patch([local, { ...incoming, optionId: "missing" }]), badRequest);
    await assert.rejects(patch([local, local]), badRequest);
    assert.deepEqual(tickets.get(id), before);
    const updated = await patch([local, incoming]);
    const expected = structuredClone(before);
    expected.gate!.questions![0].options[0].origin = "fork";
    expected.gate!.questions![1].options[0].origin = "upstream";
    assert.deepEqual(updated, { ...expected, updatedAt: updated.updatedAt });
    await telegram.reconcileGateMessages();
    assert.equal(tg.sent.length, sent);
    tg.pushCallback(owner, button);
    await telegram.pollOnce();
    assert.match(tg.sent.at(-1)!.text, /Наше.*Сплошной/);
    assert.match(tg.sent.at(-1)!.text, /Из оригинала.*Кнопка/);
    tg.pushMessage(owner, "1A, 2B");
    await telegram.pollOnce();
    assert.equal(tickets.get(id)?.gate?.status, "answered");
    await assert.rejects(patch([local]), badRequest);
  } finally {
    await f.close();
  }
});

test("upstream auto-deploy enforces upstream-only + ancestor guardrails and notifies Telegram; question gate blocks Approve", async () => {
  const tg = makeFakeTelegram();
  const OWNER = 485386061;
  let macbookOnline = true;
  let ancestorOk = true;
  const branchHead = "aaaa111122223333444455556666777788889999";
  const upstreamSha = "bbbb111122223333444455556666777788889999";
  let mergeCalls = 0;

  const executor: DeployExecutor = {
    async probe() {
      return macbookOnline;
    },
    async gitHead() {
      return branchHead;
    },
    async merge() {
      mergeCalls++;
      return { mergedCommit: "cccc111122223333444455556666777788889999", pushed: true };
    },
    async build(rootDir) {
      fs.mkdirSync(join(rootDir, "dist", "mac-arm64", "LearnHarness.app"), { recursive: true });
    },
    async deploy() {
      if (!macbookOnline) return { status: "offline", error: "MacBook (macbook) is offline." };
      return { status: "ok", output: "Deployed LearnHarness.app cleanly." };
    },
    async worktreeStatus(rootDir, ticketId) {
      return { exists: true, path: join(rootDir, ".worktrees", ticketId), branch: `tsf/${ticketId}`, head: branchHead, clean: true, statusShort: "" };
    },
    async isAncestor() {
      return ancestorOk;
    },
  };

  const fakeRoot = tempDir("tsf-upstream-gate-");
  const f = await boot(undefined, { provider: "faux", deployExecutor: executor, rootDir: fakeRoot, telegramApi: tg.api });
  try {
    await f.api.call("settingsPatch", { body: { telegram: { enabled: true, userId: OWNER } } });

    // 1. Regular ticket MUST NOT be allowed to use autoMergeAndDeployUpstream.
    const regular = f.factory.tickets.create({ title: "Regular bugfix", status: "in_progress" });
    await assert.rejects(
      f.factory.deploy.autoMergeAndDeployUpstream(regular.id, { upstreamCommit: upstreamSha }),
      (e: unknown) => e instanceof TicketError && /not an upstream-sync ticket/.test(e.message),
    );
    assert.equal(mergeCalls, 0);

    // 2. Upstream ticket without upstreamCommit as ancestor MUST be refused.
    const up = f.factory.tickets.create({ id: "upstream-sync-bbbb111", title: "Upstream sync: 2 commits (bbbb111)", status: "in_progress" });
    ancestorOk = false;
    await assert.rejects(
      f.factory.deploy.autoMergeAndDeployUpstream(up.id, { upstreamCommit: upstreamSha }),
      (e: unknown) => e instanceof TicketError && /does not contain upstream commit/.test(e.message),
    );
    assert.equal(mergeCalls, 0);

    // 3. Question gate: hides Approve in Telegram, rejects approved via API & Telegram, accepts answers via Telegram Reply.
    f.factory.tickets.askGate(up.id, {
      question: "Конфликт в settings.ts.\nQ1: Взять реализацию upstream?",
      commit: branchHead,
      kind: "question",
    });
    const afterAsk = f.factory.tickets.get(up.id)!;
    assert.equal(afterAsk.status, "review");
    assert.equal(afterAsk.gateKind, "question");

    await assert.rejects(
      f.api.call("ticketAnswer", { params: { id: up.id }, body: { decision: "approved" } }),
      (e: TsfError) => e.status === 400 && /waiting for developer answers/.test(e.message),
    );

    await f.factory.telegram.notifyAskApproval(up.id);
    const questionMsg = tg.sent.at(-1)!;
    assert.match(questionMsg.text, /Ждёт ответа:/);
    const buttons = questionMsg.buttons!.flat();
    assert.deepEqual(buttons.map((button) => button.text), ["✍️ Ответить", "📄 К тикету", "🏠 Меню"]);
    const answerButton = buttons[0].data;

    // Attempting approve callback on a question gate is safely refused.
    tg.pushCallback(OWNER, answerButton.replace(/^gq:/, "ga:"));
    await f.factory.telegram.pollOnce();
    assert.equal(f.factory.tickets.get(up.id)?.gate?.status, "pending");
    assert.equal(tg.sent.at(-1), questionMsg);
    assert.equal(mergeCalls, 0);

    // Clicking «Ответить» then sending answers returns the ticket to Queue with status "answered".
    tg.pushCallback(OWNER, answerButton);
    await f.factory.telegram.pollOnce();
    assert.match(tg.sent.at(-1)!.text, /Пришли ответы одним сообщением/);
    const prompt = tg.sent.at(-1);
    tg.pushMessage(OWNER, "Q1: да, берём upstream.");
    await f.factory.telegram.pollOnce();
    assert.equal(tg.sent.at(-1), prompt);
    const resumed = f.factory.tickets.get(up.id)!;
    assert.equal(resumed.status, "queue");
    assert.equal(resumed.gate?.status, "answered");
    assert.equal(resumed.gate?.note, "Q1: да, берём upstream.");

    // 4. Verified upstream-sync ticket auto-merges, deploys to MacBook, closes ticket, and notifies Telegram.
    ancestorOk = true;
    macbookOnline = true;
    const res = await f.factory.deploy.autoMergeAndDeployUpstream(up.id, {
      upstreamCommit: upstreamSha,
      summary: "Слито 2 коммита upstream: фикс стриминга и bump версии.",
    });
    assert.equal(res.status, "deployed");
    assert.equal(mergeCalls, 1);
    assert.equal(f.factory.tickets.get(up.id)!.status, "done");

    await f.factory.telegram.notifyUpstreamAutoDeploy(up.id, "Слито 2 коммита upstream: фикс стриминга и bump версии.");
    const doneMsg = tg.sent.at(-1)!;
    assert.match(doneMsg.text, /Обновление оригинала — на MacBook/);
    assert.match(doneMsg.text, /Слито 2 коммита upstream/);

    // 5. Offline MacBook: auto-merge succeeds and queues in pending_deploy + notifies Telegram.
    const up2 = f.factory.tickets.create({ id: "upstream-sync-dddd111", title: "Upstream sync: 1 commit (dddd111)", status: "in_progress" });
    macbookOnline = false;
    const pendingRes = await f.factory.deploy.autoMergeAndDeployUpstream(up2.id, {
      upstreamCommit: upstreamSha,
      summary: "Слит 1 фикс редактора.",
    });
    assert.equal(pendingRes.status, "pending_deploy");
    assert.equal(f.factory.tickets.get(up2.id)!.status, "pending_deploy");
    await f.factory.telegram.notifyUpstreamAutoDeploy(up2.id, "Слит 1 фикс редактора.");
    assert.match(tg.sent.at(-1)!.text, /ждёт выкладки на MacBook/);
  } finally {
    await f.close();
  }
});
