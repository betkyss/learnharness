// Telegram bridge tests: settings validation, the single-user allowlist and /start bootstrap, board commands, the
// create wizard, gate buttons that approve and deploy (or send a ticket back), MacBook reachability, and the agent's
// own telegram_send tool being wired.
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TsfError, type FactoryState, type Settings } from "@tsf/shared";
import type { DeployExecutor } from "../src/factory/deploy.ts";
import type { TelegramApi, TelegramKeyboard, TelegramUpdate } from "../src/factory/telegram.ts";
import { boot, tempDir } from "./boot.ts";

const USER = 42;

/** A stand-in Bot API: tests push updates in, read messages out, and no network is touched. */
class FakeTelegram implements TelegramApi {
  updates: TelegramUpdate[] = [];
  sent: { chatId: number; text: string; buttons?: TelegramKeyboard }[] = [];
  answered: { id: string; text?: string }[] = [];
  private seq = 1;

  async getUpdates(offset: number): Promise<TelegramUpdate[]> {
    return this.updates.filter((u) => u.update_id >= offset);
  }

  async sendMessage(chatId: number, text: string, buttons?: TelegramKeyboard): Promise<void> {
    this.sent.push({ chatId, text, ...(buttons ? { buttons } : {}) });
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    this.answered.push({ id: callbackId, text });
  }

  message(text: string, from = USER): void {
    const id = this.seq++;
    this.updates.push({
      update_id: id,
      message: { message_id: id, date: Date.now(), text, from: { id: from }, chat: { id: from, type: "private" } },
    });
  }

  callback(data: string, from = USER): void {
    const id = this.seq++;
    this.updates.push({
      update_id: id,
      callback_query: { id: `cb${id}`, from: { id: from }, data, message: { message_id: id, chat: { id: from, type: "private" } } },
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

    fake.message("/start", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /\/board/);
    assert.match(fake.last, /\/new/);

    // The create wizard: title, details, priority button.
    fake.message("/new", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Как назвать/);
    fake.message("Fix login", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Опиши задачу/);
    fake.message("Кнопка входа пропадает", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Приоритет/);
    assert.deepEqual(
      fake.sent.at(-1)?.buttons?.flat().map((b) => b.data),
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

    // Board, list, one card, an empty status.
    fake.message("/board", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Очередь: 1/);
    assert.match(fake.last, /MacBook:/);

    fake.message("/tickets", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /- fix-login \[высокий\] Fix login/);
    fake.message("/tickets готово", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /тикетов нет/);
    fake.message("/ticket fix-login", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Статус: Очередь/);
    assert.match(fake.last, /Приоритет: высокий/);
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

test("telegram gate buttons approve and deploy, or send the ticket back with a reason", async () => {
  const online = { value: true };
  const executor = fakeExecutor(() => online.value);
  const fake = new FakeTelegram();
  const root = tempDir("tsf-tg-root-");
  const f = await boot(undefined, { telegramApi: fake, telegramToken: "test-token", deployExecutor: executor, rootDir: root });
  try {
    await enable(f, USER);

    // Approve: gate, agent answer, merge, build and deploy in one button.
    f.factory.tickets.create({ title: "Fix login" });
    const pinned = f.factory.tickets.askGate("fix-login", { question: "Ready to merge?", commit: "1111111111111111111111111111111111111111" });
    assert.equal(pinned.status, "review");

    await f.factory.telegram.notifyAskApproval("fix-login");
    const request = fake.sent.at(-1);
    assert.ok(request);
    assert.match(request.text, /Нужен апрув: Fix login/);
    assert.deepEqual(
      request.buttons?.flat().map((b) => b.data),
      ["gate:fix-login:approve", "gate:fix-login:needs"],
    );

    fake.callback("gate:fix-login:approve", USER);
    await f.factory.telegram.pollOnce();
    assert.ok(fake.sent.some((m) => /Готово: задеплоено/.test(m.text)), "the deploy result reaches the engineer");
    const deployed = f.factory.tickets.get("fix-login")!;
    assert.equal(deployed.gate?.status, "approved");
    assert.equal(deployed.status, "done");
    assert.equal(executor.merges, 1);
    assert.equal(executor.deploys, 1);
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);

    // Needs work: the button asks for a reason, the reason returns the ticket to the agent.
    f.factory.tickets.create({ title: "Tune header" });
    f.factory.tickets.askGate("tune-header", { question: "Ready?", commit: "1111111111111111111111111111111111111111" });
    fake.callback("gate:tune-header:needs", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Что поправить в тикете tune-header/);
    fake.message("Поправь отступы", USER);
    await f.factory.telegram.pollOnce();
    assert.match(fake.last, /Сказал агенту доработать/);
    const reworked = f.factory.tickets.get("tune-header")!;
    assert.equal(reworked.gate?.status, "needs_work");
    assert.equal(reworked.gate?.note, "Поправь отступы");
    assert.equal(reworked.status, "in_progress");

    // A stale button (the gate is already answered) changes nothing and does not crash the poll loop.
    const settled = fake.sent.length;
    fake.callback("gate:fix-login:approve", USER);
    await f.factory.telegram.pollOnce();
    assert.equal(fake.sent.length, settled);
    assert.equal(f.factory.tickets.get("fix-login")!.status, "done");
    await f.factory.agent().conversation.waitForIdle(f.factory.durable.ctx);
  } finally {
    await f.close();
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

    online.value = true;
    await f.factory.deploy.probe();
    assert.match(fake.last, /MacBook снова онлайн/);

    const res = await f.factory.deploy.deployPending();
    assert.equal(res.status, "deployed");
    await f.factory.telegram.notifyBoardDeploy();
    assert.match(fake.last, /Деплой готов/);
    assert.equal(f.factory.tickets.get("pending-one")!.status, "done");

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
