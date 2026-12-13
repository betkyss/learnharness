// Telegram bridge tests: settings validation, the single-user allowlist and /start bootstrap, board commands, the
// create wizard, gate buttons that approve and deploy (or send a ticket back), MacBook reachability, and the agent's
// own telegram_send tool being wired.
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TsfError, type FactoryState, type Settings } from "@tsf/shared";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import { createWorktree, git, gitHead, mergePinnedCommit } from "../src/factory/worktree.ts";
import { GATE_REFRESH_MS } from "../src/factory/telegram-gates.ts";
import type { TelegramApi, TelegramKeyboard, TelegramSentMessage, TelegramUpdate } from "../src/factory/telegram.ts";
import { boot, tempDir, TOKEN } from "./boot.ts";

const USER = 42;

/** A stand-in Bot API: tests push updates in, read messages out, and no network is touched. */
class FakeTelegram implements TelegramApi {
  updates: TelegramUpdate[] = [];
  sent: (TelegramSentMessage & { chatId: number; text: string; buttons?: TelegramKeyboard })[] = [];
  answered: { id: string; text?: string }[] = [];
  deleted: number[] = [];
  edited: { messageId: number; text: string; buttons?: TelegramKeyboard }[] = [];
  now = () => Date.now();
  private seq = 1;

  async getUpdates(offset: number): Promise<TelegramUpdate[]> {
    return this.updates.filter((u) => u.update_id >= offset);
  }

  async sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<TelegramSentMessage> {
    const message = { chatId, text, buttons, message_id: this.seq++, date: Math.floor(this.now() / 1000) };
    this.sent.push(message);
    return message;
  }

  async deleteMessage(_chatId: number, messageId: number): Promise<void> {
    if (this.deleted.includes(messageId)) throw new Error("message to delete not found");
    this.deleted.push(messageId);
  }

  async editMessage(_chatId: number, messageId: number, text: string, buttons?: TelegramKeyboard): Promise<void> {
    if (!this.sent.some((message) => message.message_id === messageId)) throw new Error("message to edit not found");
    this.edited.push({ messageId, text, buttons });
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    this.answered.push({ id: callbackId, text });
  }

  message(text: string, from = USER): number {
    const id = this.seq++;
    this.updates.push({
      update_id: id,
      message: { message_id: id, date: Math.floor(this.now() / 1000), text, from: { id: from }, chat: { id: from, type: "private" } },
    });
    return id;
  }

  callback(data: string, from = USER, source?: TelegramSentMessage & { text?: string }): void {
    const id = this.seq++;
    this.updates.push({
      update_id: id,
      callback_query: { id: `cb${id}`, from: { id: from }, data, message: { message_id: id, ...source, chat: { id: from, type: "private" } } },
    });
  }

  get last(): string {
    return this.sent.at(-1)?.text ?? "";
  }
}

/** A deploy executor that never leaves the temp root. */
function fakeExecutor(online: () => boolean): DeployExecutor & { merges: number; deploys: number } {
  let head = "1111111111111111111111111111111111111111";
  const state = {
    merges: 0,
    deploys: 0,
    async probe() {
      return online();
    },
    async gitHead() {
      return head;
    },
    async merge() {
      state.merges++;
      head = "2222222222222222222222222222222222222222";
      return { mergedCommit: head, pushed: true };
    },
    async build(rootDir: string) {
      fs.mkdirSync(join(rootDir, "dist", "mac-arm64", "LearnHarness.app"), { recursive: true });
    },
    async deploy() {
      state.deploys++;
      return { status: "ok" as const, output: "Deployed LearnHarness.app cleanly." };
    },
  };
  return state;
}

const enable = (f: Awaited<ReturnType<typeof boot>>, userId: number | null) =>
  f.api.call("settingsPatch", { body: { telegram: { enabled: true, userId } } });

/** Real checkout, worktree and bare push destination. Only Telegram, the build and the Mac are simulated. */
async function localChangesFixture(id: string) {
  const root = tempDir("tsf-commit-");
  const remote = tempDir("tsf-origin-");
  await git(remote, ["init", "--bare", "-b", "main-fork"]);
  await git(root, ["init", "-b", "main-fork"]);
  await git(root, ["config", "user.name", "Factory test"]);
  await git(root, ["config", "user.email", "factory@example.com"]);
  await git(root, ["remote", "add", "origin", remote]);
  const write = (name: string, value: string) => fs.writeFileSync(join(root, name), value + "\n");
  fs.mkdirSync(join(root, ".tsf"));
  write(".tsf/settings.json", "{}");
  write("ticket.ts", "initial");
  write("local file.ts", "original");
  write("remove.ts", "old");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "base"]);
  const base = await gitHead(root);
  const wt = await createWorktree(root, "main-fork", id);
  fs.writeFileSync(join(wt.path, "ticket.ts"), "ticket\n");
  await git(wt.path, ["commit", "-am", "ticket"]);
  const head = await gitHead(wt.path);
  write(".tsf/settings.json", "live settings");
  write("notes.tmp", "private draft");
  write("local file.ts", "staged");
  write("новый.ts", "added");
  await git(root, ["add", "local file.ts", "новый.ts"]);
  write("local file.ts", "final");
  fs.unlinkSync(join(root, "remove.ts"));
  const fake = new FakeTelegram();
  const executor = fakeExecutor(() => true);
  const options = { rootDir: root, telegramApi: fake, deployExecutor: { ...executor, merge: mergePinnedCommit, gitHead } };
  const f = await boot(undefined, options);
  await enable(f, USER);
  await f.api.call("settingsPatch", { body: { kanban: { baseBranch: "main-fork", remote: "origin", pushOnMerge: true } } });
  const tickets = f.factory.tickets;
  tickets.create({ id, title: "Test local changes", status: "in_progress" });
  if (!id.startsWith("upstream-sync-")) {
    tickets.askGate(id, { question: "Merge?", commit: head });
    tickets.answerGate(id, "approved");
  }
  return { f, options, fake, root, remote, base, wt, write, head, executor };
}

test("local commit review refreshes stale snapshots, survives restart and resumes a pinned merge exactly once", async () => {
  const id = "local-changes";
  const { f, options, root, remote, fake, head, base, write, executor } = await localChangesFixture(id);
  try {
    const response = await f.api.call<{ status: string }>("ticketMerge", { params: { id } });
    assert.equal(response.status, "blocked");
    const ticket = f.factory.tickets.get(id)!;
    assert.equal(ticket.gate?.status, "approved");
    assert.equal(ticket.gate.commit, head);
    assert.throws(() => f.factory.tickets.askGate(id, { question: "Again?", commit: head }), /existing approval/);
    const request = ticket.localCommit!;
    assert.deepEqual(request.files, ["local file.ts", "remove.ts", "новый.ts"]);
    assert.equal(await gitHead(root), base);
    assert.equal(await git(root, ["show", ":local file.ts"]), "staged");
    const params = { id, key: request.key };
    const { diff } = await f.api.call<{ diff: string }>("ticketLocalDiff", { params });
    assert.match(diff, /\+final/);
    assert.doesNotMatch(diff, /staged|live settings|private draft/);
    await f.factory.telegram.settle();
    assert.ok(fake.last.includes(request.message));
    assert.ok(fake.last.includes("новый.ts"));
    assert.doesNotMatch(fake.last, /\+final|settings.json|notes.tmp/);
    write("local file.ts", "changed after preview");
    await f.api.call("ticketLocalCommit", { params, body: { decision: "commit" } });
    assert.equal(await gitHead(root), base);
    await f.factory.telegram.settle();
    assert.ok(fake.deleted.includes(fake.sent[0].message_id));
    assert.notEqual(f.factory.tickets.get(id)!.localCommit!.key, request.key);
    await assert.rejects(f.api.call("ticketLocalCommit", { params, body: { decision: "commit" } }), /обновлён/);
  } finally {
    await f.close();
  }
  const restarted = await boot(f.data, options);
  try {
    const { telegram, tickets } = restarted.factory;
    fake.callback(fake.sent[0].buttons![0][0].data);
    await telegram.pollOnce();
    assert.match(fake.answered.at(-1)!.text!, /обновлён/);
    const next = tickets.get(id)!.localCommit!;
    const params = { id, key: next.key };
    const accept = () => restarted.api.call<{ status: string }>("ticketLocalCommit", { params, body: { decision: "commit" } });
    const results = await Promise.allSettled([accept(), accept()]);
    assert.equal(results.filter((result) => result.status === "fulfilled" && result.value.status === "deployed").length, 1);
    assert.equal(executor.deploys, 1);
    assert.equal(tickets.get(id)?.localCommit, undefined);
    await telegram.settle();
    assert.ok(fake.deleted.includes(fake.sent[1].message_id));
    assert.equal(await gitHead(remote), await gitHead(root));
    assert.equal(await git(root, ["rev-parse", "HEAD^2"]), head);
    assert.equal(await git(root, ["rev-parse", "HEAD^1^"]), base);
    assert.equal(await git(root, ["rev-parse", "HEAD^1^{tree}"]), next.tree);
    assert.equal(await git(root, ["log", "-1", "--format=%s", "HEAD^1"]), next.message);
    assert.equal(await git(root, ["show", "HEAD:local file.ts"]), "changed after preview");
    assert.equal(await git(root, ["show", "HEAD:.tsf/settings.json"]), "{}");
    assert.equal(await git(root, ["ls-files", "notes.tmp"]), "");
    assert.equal(await git(root, ["diff", "--name-only"]), ".tsf/settings.json");
    assert.equal(await git(root, ["diff", "--cached", "--name-only"]), "");
  } finally {
    await restarted.close();
  }
});

test("upstream waits for a separate Telegram decision, honours deferral and rechecks the verified commit", async () => {
  const id = "upstream-sync-abc1234";
  const { f, fake, root, head, base, executor } = await localChangesFixture(id);
  try {
    const { deploy, telegram, tickets } = f.factory;
    await git(root, ["add", ".tsf/settings.json"]);
    const run = () => deploy.autoMergeAndDeployUpstream(id, { upstreamCommit: head });
    assert.equal((await run()).status, "blocked");
    await telegram.settle();
    const first = tickets.get(id)!.localCommit!;
    assert.equal(first.upstreamCommit, head);
    assert.ok(fake.last.includes("отправит оба коммита"));
    assert.deepEqual(tickets.actionable(), []);
    fake.callback(fake.sent[0].buttons![1][0].data);
    await telegram.pollOnce();
    await telegram.settle();
    assert.equal(tickets.get(id)?.localCommit?.status, "deferred");
    assert.equal((await run()).status, "blocked");
    assert.equal(await gitHead(root), base);
    await f.api.call("ticketLocalCommit", { params: { id, key: first.key }, body: { decision: "retry" } });
    await telegram.settle();
    const request = fake.sent.at(-1)!;
    assert.notEqual(tickets.get(id)?.localCommit?.key, first.key);
    fake.callback(request.buttons![0][0].data, USER, request);
    await telegram.pollOnce();
    await telegram.settle();
    assert.equal(tickets.get(id)?.status, "done", fake.last);
    assert.equal(tickets.get(id)?.localCommit, undefined);
    assert.equal(executor.deploys, 1);
    assert.equal(await git(root, ["rev-parse", "HEAD^2"]), head);
    assert.equal(await git(root, ["show", "HEAD:.tsf/settings.json"]), "{}");
    assert.equal(await git(root, ["show", ":.tsf/settings.json"]), "live settings");
    assert.ok(fake.deleted.includes(request.message_id));
  } finally {
    await f.close();
  }
});

test("a moved ticket cannot commit local changes, and a merge conflict preserves the confirmed commit", async () => {
  const id = "commit-conflict";
  const { f, root, base, wt, write, executor } = await localChangesFixture(id);
  try {
    const { deploy, tickets } = f.factory;
    write("ticket.ts", "local");
    await deploy.mergeAndDeploy(id);
    const first = tickets.get(id)!.localCommit!;
    await git(wt.path, ["commit", "--allow-empty", "-m", "changed"]);
    await assert.rejects(deploy.answerLocalCommit(id, first.key, "commit"), /moved/);
    assert.equal(await gitHead(root), base);
    tickets.askGate(id, { question: "New version?", commit: await gitHead(wt.path) });
    tickets.answerGate(id, "approved");
    await deploy.mergeAndDeploy(id);
    const next = tickets.get(id)!.localCommit!;
    await assert.rejects(deploy.answerLocalCommit(id, next.key, "commit"), /Merge conflict/);
    assert.equal(await git(root, ["rev-parse", "HEAD^{tree}"]), next.tree);
    assert.equal(await git(root, ["rev-parse", "HEAD^"]), base);
    assert.match(tickets.get(id)!.localCommit!.error!, /Merge conflict/);
    assert.equal(tickets.get(id)?.localCommit?.committed, await gitHead(root));
    assert.equal(executor.deploys, 0);
    assert.ok(fs.existsSync(wt.path));
  } finally {
    await f.close();
  }
});

test("telegram settings validate strictly and default to off", async () => {
  const f = await boot();
  try {
    await f.api.call("settingsPatch", { body: { telegram: { enabled: false, userId: null } } });
    assert.deepEqual((await f.api.call<FactoryState>("state")).settings.telegram, { enabled: false, userId: null });

    await assert.rejects(f.api.call("settingsPatch", { body: { telegram: { userId: -5 } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("settingsPatch", { body: { telegram: { userId: 1.5 } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("settingsPatch", { body: { telegram: { userId: "abc" } } }), (e: TsfError) => e.status === 400);
    await assert.rejects(f.api.call("settingsPatch", { body: { telegram: { enabled: "yes" } } }), (e: TsfError) => e.status === 400);

    const patched = await f.api.call<Settings>("settingsPatch", { body: { telegram: { enabled: true, userId: USER } } });
    assert.deepEqual(patched.telegram, { enabled: true, userId: USER });
    const cleared = await f.api.call<Settings>("settingsPatch", { body: { telegram: { userId: null } } });
    assert.deepEqual(cleared.telegram, { enabled: true, userId: null });
  } finally {
    await f.close();
  }
});

test("telegram bootstrap, allowlist, board commands and the create wizard", async () => {
  const fake = new FakeTelegram();
  const f = await boot(undefined, { telegramApi: fake, telegramToken: "test-token" });
  try {
    assert.equal(await f.factory.telegram.pollOnce(), 0);

    // Before the allowlist exists, the bot answers /start with the sender's id and nothing else.
    await enable(f, null);
    fake.message("привет", 7);
    assert.equal(await f.factory.telegram.pollOnce(), 1);
    assert.equal(fake.sent.length, 0, "a plain message from a stranger before bootstrap says nothing");
    fake.message("/start", 7);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Твой Telegram id: 7/);

    // Once set, only the owner is heard.
    await enable(f, USER);
    const before = fake.sent.length;
    fake.message("/board", 7);
    await f.factory.telegram.pollOnce();
    assert.equal(fake.sent.length, before, "a stranger is ignored");

    // /start opens an interactive menu with inline buttons (no wall of slash commands).
    fake.message("/start", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /LearnHarness Factory/);
    assert.match(fake.last, /Ждёт ответа:/);
    const menuData = fake.sent.at(-1)?.buttons?.flat().map((b) => b.data) ?? [];
    assert.ok(menuData.includes("m:board"));
    assert.ok(menuData.includes("m:tickets"));
    assert.ok(menuData.includes("m:new"));
    assert.ok(menuData.includes("m:deploy"));
    assert.ok(menuData.includes("m:probe"));

    // The create wizard: title, details, priority button.
    fake.callback("m:new", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Как назвать/);
    fake.message("Fix login", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Опиши задачу/);
    fake.message("Кнопка входа пропадает", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Приоритет/);
    assert.deepEqual(
      fake.sent.at(-1)?.buttons?.[0].map((b) => b.data),
      ["prio:low", "prio:normal", "prio:high"],
    );
    fake.callback("prio:high", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Тикет создан/);
    const ticket = f.factory.tickets.get("fix-login");
    assert.ok(ticket, "the wizard created the ticket");
    assert.equal(ticket.status, "queue");
    assert.equal(ticket.priority, "high");
    assert.equal(ticket.description, "Кнопка входа пропадает");

    // Board, interactive status picker, clickable ticket card, and slash commands still work.
    fake.callback("m:board", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Очередь: 1/);
    assert.match(fake.last, /Ждёт ответа: 0/);
    assert.match(fake.last, /MacBook:/);

    fake.callback("m:tickets", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Выбери колонку доски/);
    fake.callback("m:s:queue", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /- fix-login \[высокий\] Fix login/);
    assert.ok(fake.sent.at(-1)?.buttons?.flat().some((b) => b.data === "m:open:fix-login"));
    fake.callback("m:open:fix-login", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Статус: Очередь/);
    assert.match(fake.last, /Приоритет: высокий/);

    fake.message("/tickets готово", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /тикетов нет/);
    fake.message("/ticket missing", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Нет тикета missing/);
    fake.message("/zzz", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Не знаю команду/);

    // The offset is persisted, so a restart does not replay commands (and never creates a ticket twice).
    const saved = JSON.parse(fs.readFileSync(join(f.data, "telegram-offset.json"), "utf8")) as { offset: number };
    assert.equal(saved.offset, fake.updates.at(-1)!.update_id + 1);
    assert.equal(await f.factory.telegram.pollOnce(), 0);
  } finally {
    await f.close();
  }
});

test("telegram gate buttons queue approval or send the ticket back with a reason", async () => {
  const fake = new FakeTelegram();
  const f = await boot(undefined, { telegramApi: fake, telegramToken: "test-token" });
  try {
    await enable(f, USER);

    // Approve records the gate and queues work for the agent, like the web UI.
    f.factory.tickets.create({ title: "Fix login" });
    const pinned = f.factory.tickets.askGate("fix-login", { question: "Ready to merge?", commit: "1111111111111111111111111111111111111111" });
    assert.equal(pinned.status, "review");

    await f.factory.telegram.notifyAskApproval("fix-login");
    const request = fake.sent.at(-1);
    assert.ok(request);
    assert.match(request.text, /Нужен апрув: Fix login/);
    assert.deepEqual(request.buttons?.flat().map((button) => button.text), ["Approve", "Needs work"]);
    const approveButton = request.buttons![0][0].data;
    fake.callback(approveButton, USER, request);
    await f.factory.telegram.pollOnce();
    await f.factory.telegram.settle();
    assert.deepEqual(fake.deleted, [request.message_id]);
    assert.equal(fake.sent.length, 1, "the decision leaves no receipt in the chat");
    const approved = f.factory.tickets.get("fix-login")!;
    assert.equal(approved.gate?.status, "approved");
    assert.equal(approved.status, "review");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);

    // Needs work: the button asks for a reason, the reason returns the ticket to Queue and wakes the agent.
    f.factory.tickets.create({ title: "Tune header" });
    f.factory.tickets.askGate("tune-header", { question: "Ready?", commit: "1111111111111111111111111111111111111111" });
    await f.factory.telegram.notifyAskApproval("tune-header");
    const reworkRequest = fake.sent.at(-1)!;
    fake.callback(reworkRequest.buttons![0][1].data, USER, reworkRequest);
    await f.factory.telegram.pollOnce();
    const reworkPrompt = fake.sent.at(-1)!;
    assert.match(reworkPrompt.text, /Что поправить в тикете tune-header/);
    const reasonId = fake.message("Поправь отступы", USER);
    await f.factory.telegram.pollOnce();
    assert.deepEqual(fake.deleted.slice(-3), [reworkRequest.message_id, reworkPrompt.message_id, reasonId]);
    const reworked = f.factory.tickets.get("tune-header")!;
    assert.equal(reworked.gate?.status, "needs_work");
    assert.equal(reworked.gate?.note, "Поправь отступы");
    assert.equal(reworked.status, "queue");

    // The full questionnaire and its options are answered with one ordinary message.
    f.factory.tickets.create({ title: "Redesign modal" });
    f.factory.tickets.askGate("redesign-modal", {
      kind: "question",
      question: "Нужно уточнить две детали.",
      commit: "1111111111111111111111111111111111111111",
      questions: [
        {
          id: "q1",
          prompt: "Где кнопка?",
          options: [{ id: "top", label: "Сверху" }, { id: "bottom", label: "Снизу" }],
        },
        {
          id: "q2",
          prompt: "Какие режимы?",
          multiSelect: true,
          options: [{ id: "dark", label: "Dark" }, { id: "light", label: "Light" }],
        },
      ],
    });
    await f.factory.telegram.notifyAskApproval("redesign-modal");
    assert.match(fake.last, /Ждёт ответа: Redesign modal/);
    const questionNotice = fake.sent.at(-1)!;
    assert.equal(questionNotice.buttons![0][0].text, "Ответить");
    fake.callback(questionNotice.buttons![0][0].data, USER, questionNotice);
    await f.factory.telegram.pollOnce();
    const questionPrompt = fake.sent.at(-1)!;
    assert.match(questionPrompt.text, /Где кнопка\?/);
    assert.match(questionPrompt.text, /Какие режимы\?/);
    assert.match(questionPrompt.text, /Пришли ответы одним сообщением/);

    const answerText = `/modal\n1. Сверху.\n2. Dark и OLED тоже.\n${"🙂".repeat(2048)}`;
    const answerId = fake.message(answerText, USER);
    await f.factory.telegram.pollOnce();
    const answered = f.factory.tickets.get("redesign-modal")!;
    assert.equal(answered.status, "queue");
    assert.equal(answered.gate?.status, "answered");
    assert.equal(answered.gate?.note, answerText);
    assert.deepEqual(fake.deleted.slice(-3), [questionNotice.message_id, questionPrompt.message_id, answerId]);
    assert.equal(fake.sent.at(-1), questionPrompt, "the reply adds no receipt");

    // Even after a question-answered ticket is deployed to done, /tickets готово never shows "(правки)"
    f.factory.tickets.markDeployed(["redesign-modal"], "4444444444444444444444444444444444444444");
    fake.message("/tickets готово", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /- redesign-modal Redesign modal/);
    assert.doesNotMatch(fake.last, /правки/);

    // A stale button (the gate is already answered) changes nothing and does not crash the poll loop.
    const settled = fake.sent.length;
    fake.callback(approveButton, USER, request);
    await f.factory.telegram.pollOnce();
    assert.equal(fake.sent.length, settled);
    assert.equal(f.factory.tickets.get("fix-login")!.gate?.status, "approved");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
  } finally {
    await f.close();
  }
});

test("telegram accepts a matching pre-upgrade approval and retires a stale one", async () => {
  const fake = new FakeTelegram();
  const f = await boot(undefined, { telegramApi: fake });
  const commit = "1111111111111111111111111111111111111111";
  const newer = "2222222222222222222222222222222222222222";
  try {
    await enable(f, USER);
    const ticket = f.factory.tickets.create({ title: "Legacy approval" });
    f.factory.tickets.askGate(ticket.id, { question: "First request", commit: newer });
    const stale = await fake.sendMessage(USER, `Нужен апрув: ${ticket.title}\n${ticket.id}, коммит ${newer.slice(0, 9)}\nFirst request`);

    f.factory.tickets.askGate(ticket.id, { question: "Current request", commit });
    const currentText = `Нужен апрув: ${ticket.title}\n${ticket.id}, коммит ${commit.slice(0, 9)}\nCurrent request`;
    const current = await fake.sendMessage(USER, currentText);
    const button = `gate:${ticket.id}:approve`;
    fake.callback(button, USER, { ...stale, text: `Нужен апрув: ${ticket.title}\n${ticket.id}, коммит ${newer.slice(0, 9)}\nFirst request` });
    await f.factory.telegram.pollOnce();
    assert.equal(f.factory.tickets.get(ticket.id)?.gate?.status, "pending");
    assert.ok(fake.deleted.includes(stale.message_id));

    fake.callback(button, USER, { ...current, text: currentText });
    await f.factory.telegram.pollOnce();
    await f.factory.telegram.settle();
    assert.equal(f.factory.tickets.get(ticket.id)?.gate?.status, "approved");
    assert.ok(fake.deleted.includes(current.message_id));
  } finally {
    await f.close();
  }
});

test("telegram accepts consecutive approvals while a deployment is building", async () => {
  const fake = new FakeTelegram();
  const executor = fakeExecutor(() => true);
  const buildStarted = Promise.withResolvers<void>();
  const releaseBuild = Promise.withResolvers<void>();
  const build = executor.build;
  executor.build = async (rootDir) => {
    buildStarted.resolve();
    await releaseBuild.promise;
    await build(rootDir);
  };
  const f = await boot(undefined, { telegramApi: fake, deployExecutor: executor, rootDir: tempDir("tsf-tg-root-") });
  const commit = "1111111111111111111111111111111111111111";
  let runningDeploy: ReturnType<typeof f.factory.deploy.mergeAndDeploy> | undefined;
  try {
    await enable(f, USER);
    const first = f.factory.tickets.create({ title: "Already building" });
    f.factory.tickets.askGate(first.id, { question: "Ready?", commit });
    await f.api.call("ticketAnswer", { params: { id: first.id }, body: { decision: "approved" } });
    runningDeploy = f.factory.deploy.mergeAndDeploy(first.id);
    await Promise.race([buildStarted.promise, runningDeploy]);
    assert.equal(f.factory.deploy.status().deploying, true);

    const accepted: string[] = [];
    for (const title of ["Ship next", "Ship after"]) {
      const ticket = f.factory.tickets.create({ title });
      f.factory.tickets.askGate(ticket.id, { question: "Ready?", commit });
      await f.factory.telegram.notifyAskApproval(ticket.id);
      const notice = fake.sent.at(-1)!;
      fake.callback(notice.buttons![0][0].data, USER, notice);
      accepted.push(ticket.id);
    }
    fake.message("/board");

    assert.equal(await f.factory.telegram.pollOnce(), 3);
    assert.equal(fake.answered.length, 2);
    assert.match(fake.last, /Ждёт ответа/);
    assert.equal(fake.sent.length, 3, "no duplicate deploy attempt or error goes to Telegram");
    assert.equal(f.factory.deploy.status().deploying, true);
    assert.equal(executor.merges, 1);
    for (const id of accepted) assert.equal(f.factory.tickets.get(id)?.gate?.status, "approved");

    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
    const response = await fetch(`${f.url}/v1/agent/transcript?format=markdown`, { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.ok(response.ok);
    const transcript = await response.text();
    assert.match(transcript, /### Answer: Ship next[\s\S]*### Answer: Ship after/);
  } finally {
    releaseBuild.resolve();
    try {
      await runningDeploy;
    } finally {
      await f.close();
    }
  }
});

test("telegram refreshes pending requests after restart and cleans both when answered in the web factory", async () => {
  const fake = new FakeTelegram();
  const options = { telegramApi: fake, telegramToken: "test-token" };
  const hour = 60 * 60 * 1000;
  const started = Math.floor(Date.now() / 1000) * 1000;
  const f = await boot(undefined, options);
  const commit = "1111111111111111111111111111111111111111";
  let older: TelegramSentMessage;
  let recent: TelegramSentMessage;
  try {
    await enable(f, USER);
    fake.now = () => started - 2 * hour;
    f.factory.tickets.create({ title: "Question waiting" });
    f.factory.tickets.askGate("question-waiting", { question: "Which title?", commit, kind: "question" });
    await f.factory.telegram.notifyAskApproval("question-waiting");
    older = fake.sent.at(-1)!;
    fake.now = () => started;
    f.factory.tickets.create({ title: "Approval waiting" });
    f.factory.tickets.askGate("approval-waiting", { question: "Ready?", commit });
    await f.factory.telegram.notifyAskApproval("approval-waiting");
    recent = fake.sent.at(-1)!;
    await f.factory.telegram.notifyAskApproval("approval-waiting");
    assert.equal(fake.sent.length, 2, "the same pending gate sends one notification");
  } finally {
    await f.close();
  }

  const restarted = await boot(f.data, options);
  try {
    fake.now = () => started + GATE_REFRESH_MS;
    await restarted.factory.telegram.reconcileGateMessages(fake.now());
    assert.deepEqual(fake.deleted, [recent.message_id]);
    assert.deepEqual(fake.edited, [{ messageId: older.message_id, text: "Устарело", buttons: undefined }]);
    assert.equal(fake.sent.length, 4);
    const newQuestion = fake.sent.find((message, index) => index >= 2 && message.text.includes("Which title?"))!;
    const newApproval = fake.sent.find((message, index) => index >= 2 && message.text.includes("Ready?"))!;
    assert.ok(newQuestion && newApproval);
    await restarted.factory.telegram.reconcileGateMessages(fake.now());
    assert.equal(fake.sent.length, 4);

    await restarted.api.call("ticketAnswer", { params: { id: "question-waiting" }, body: { decision: "answered", note: "Use the short title" } });
    await restarted.api.call("ticketAnswer", { params: { id: "approval-waiting" }, body: { decision: "approved" } });
    await restarted.factory.telegram.settle();
    assert.deepEqual(new Set(fake.deleted), new Set([recent.message_id, newQuestion.message_id, newApproval.message_id]));
    assert.equal(fake.sent.length, 4, "no new Telegram receipt or reminder after a web decision");
  } finally {
    await restarted.close();
  }
});

test("telegram announces a MacBook that returns, reports a board deploy, and the agent gets telegram_send", async () => {
  const online = { value: false };
  const executor = fakeExecutor(() => online.value);
  const fake = new FakeTelegram();
  const root = tempDir("tsf-tg-root-");
  const f = await boot(undefined, { telegramApi: fake, telegramToken: "test-token", deployExecutor: executor, rootDir: root });
  try {
    await enable(f, USER);
    f.factory.tickets.create({ title: "Pending one" });
    f.factory.tickets.markMergedPendingDeploy("pending-one", "3333333333333333333333333333333333333333", "MacBook offline");

    // Offline stays silent: the cached state was already offline.
    await f.factory.deploy.probe();
    assert.equal(fake.sent.length, 0);

    // Repeated notifyBoardDeploy with the same pending state is deduplicated (no 2-minute cron spam).
    await f.factory.telegram.notifyBoardDeploy();
    const afterFirstWarn = fake.sent.length;
    assert.match(fake.last, /Деплой не завершён: ждут 1\./);
    await f.factory.telegram.notifyBoardDeploy();
    await f.factory.telegram.notifyBoardDeploy();
    assert.equal(fake.sent.length, afterFirstWarn, "identical pending deploy alerts must not repeat");

    online.value = true;
    await f.factory.deploy.probe();
    assert.match(fake.last, /MacBook снова онлайн/);

    const res = await f.factory.deploy.deployPending();
    assert.equal(res.status, "deployed");
    await f.factory.telegram.notifyBoardDeploy();
    assert.match(fake.last, /Деплой готов/);
    assert.equal(f.factory.tickets.get("pending-one")!.status, "done");
    const afterSuccess = fake.sent.length;
    await f.factory.telegram.notifyBoardDeploy();
    assert.equal(fake.sent.length, afterSuccess, "identical success notification must not repeat");

    // The agent's half is wired: the extension and its tool show up in the factory.
    const state = await f.api.call<FactoryState>("state");
    const extension = state.extensions.find((e) => e.name === "telegram");
    assert.ok(extension, "the telegram extension is installed");
    assert.deepEqual(extension.tools, ["telegram_send"]);
    assert.ok(state.tools.some((t) => t.name === "telegram_send" && t.extension === "telegram"));
    assert.ok(state.settings.telegram.enabled);
    assert.equal(state.settings.telegram.userId, USER);

    // sendToOwner reaches the same bot; a tool call is just a message.
    await f.factory.telegram.sendToOwner("Проверка связи");
    assert.equal(fake.last, "Проверка связи");
    assert.equal(fake.sent.at(-1)?.chatId, USER);
  } finally {
    await f.close();
  }
});

test("private command buttons show the complete script and consume the same request as the web UI", async () => {
  // Maximum ticket length exercises the 64-byte Telegram callback limit.
  const id = "command-" + "x".repeat(40);
  const { f, fake, wt, executor } = await localChangesFixture(id);
  try {
    const { commands, tickets, telegram } = f.factory;
    const script = "# Проверка\n" + "    # строка с отступом\n".repeat(370) + "printf done >> marker";
    const ask = async () => {
      const t = await commands.ask(id, { directory: "worktree", purpose: "Проверка", impact: "Создаст файл", script });
      await telegram.settle();
      return t.gate!.command!.key;
    };
    const key = await ask();
    assert.ok(fake.sent.length > 1);
    assert.ok(fake.sent.slice(0, -1).every((m) => !m.buttons));
    assert.ok(fake.sent.every((m) => m.chatId === USER && m.text.length <= 4096));
    const text = fake.sent.map((m) => m.text.replace(/^Часть \d+ из \d+\n/, "")).join("");
    assert.ok(text.endsWith(script));
    assert.ok(text.includes("Создаст файл"));
    assert.ok(text.includes(wt.path));
    const [run, decline] = fake.sent.at(-1)!.buttons![0];
    assert.deepEqual([run.text, decline.text], ["Выполнить один раз", "Отклонить"]);
    assert.ok(Buffer.byteLength(run.data) <= 64);
    fake.callback(run.data, USER + 1);
    fake.callback(run.data);
    fake.updates.at(-1)!.callback_query!.message!.chat = { id: -10, type: "group" };
    fake.callback(`ga:${id}:${key}`);
    await telegram.pollOnce();
    assert.equal(tickets.get(id)?.gateStatus, "pending");
    fake.callback(decline.data);
    await telegram.pollOnce();
    await commands.settle();
    await telegram.settle();
    assert.equal(tickets.get(id)?.gate?.command?.outcome, "declined");
    assert.ok(fake.sent.every((m) => fake.deleted.includes(m.message_id)));
    assert.equal(fs.existsSync(join(wt.path, "marker")), false);

    const next = await ask();
    fake.callback(run.data);
    await telegram.pollOnce();
    assert.equal(tickets.get(id)?.gateStatus, "pending");
    const button = fake.sent.at(-1)!.buttons![0][0];
    fake.callback(button.data);
    fake.callback(button.data);
    await telegram.pollOnce();
    await assert.rejects(f.api.call("ticketCommand", { params: { id, key: next }, body: { decision: "run" } }));
    await commands.settle();
    assert.equal(tickets.get(id)?.gate?.command?.outcome, "succeeded");
    assert.equal(fs.readFileSync(join(wt.path, "marker"), "utf8"), "done");
    assert.equal(executor.merges, 0);
    assert.equal(executor.deploys, 0);

    const last = await ask();
    const card = fake.sent.at(-1)!;
    await f.api.call("ticketCommand", { params: { id, key: last }, body: { decision: "decline" } });
    await telegram.settle();
    assert.ok(fake.deleted.includes(card.message_id));
    fake.callback(card.buttons![0][0].data);
    await telegram.pollOnce();
    assert.equal(tickets.get(id)?.gate?.command?.outcome, "declined");
    assert.equal(fs.readFileSync(join(wt.path, "marker"), "utf8"), "done");
  } finally { await f.close(); }
});

test("learning decisions only work once in the owner's private Telegram chat and cannot authorize a different run", async () => {
  const fake = new FakeTelegram();
  const f = await boot(undefined, { jobsDir: join(import.meta.dirname, "../jobs"), telegramApi: fake });
  try {
    await enable(f, USER);
    const { jobs, telegram } = f.factory;
    const run = jobs.run("analyze-learning-friction", { trigger: "agent", input: { mode: "benchmark", allowExternal: true, budget: 0 } });
    for (let i = 0; i < 50 && !fake.sent.length; i++) await new Promise(r => setTimeout(r, 10));
    const request = fake.sent.at(-1)!;
    assert.ok(request.buttons);
    const action = request.buttons[0][0].data;
    assert.equal(action, "learn:" + run.id + ":yes");
    fake.callback(action, USER + 1);
    await telegram.pollOnce();
    assert.equal(jobs.getRun(run.id)?.status, "running");
    assert.ok(!jobs.getRun(run.id)?.steps.some(s => s.key === "collect"));
    fake.callback(action);
    await telegram.pollOnce();
    const done = await jobs.wait(run.id, 3000);
    assert.equal(done?.status, "done", done?.error);
    fake.callback(action);
    await telegram.pollOnce();
    assert.match(fake.answered.at(-1)?.text ?? "", /закрыт/);
    assert.equal(jobs.runs(10, "analyze-learning-friction").length, 1);
  } finally { await f.close(); }
});
