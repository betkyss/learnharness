import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STACK,
  GRADES,
  gradeOf,
  providerOf,
  isActionableTicket,
  isModelProvider,
  TIER_OF,
  describeCron,
  fit,
  modelLabel,
  parseEnvForTest,
  routePath,
  slug,
  tierLabel,
  toPolicy,
  toTranscript,
  usd,
  validatePoints,
  type WireEntry,
} from "./helpers.ts";

test("cron schedules read in plain words", () => {
  assert.equal(describeCron("*/5 * * * *"), "Every 5 minutes");
  assert.equal(describeCron("0 * * * *"), "Every hour");
  assert.equal(describeCron("0 9 * * *"), "Daily at 9:00");
  assert.equal(describeCron("30 8 * * 1-5"), "Weekdays at 8:30");
  assert.equal(describeCron("0 9 * * 1"), "Mondays at 9:00");
  assert.equal(describeCron("0 9 1 * *"), "Monthly on day 1 at 9:00");
  assert.equal(describeCron("5 4 * 2 *"), "5 4 * 2 *");
});

test("models show as tier and grade unless tiers are off", () => {
  assert.equal(tierLabel("S+"), "SOTA S+");
  assert.equal(tierLabel("C"), "Lightweight C");
  const id = DEFAULT_STACK.find((s) => s.grade === "A")!.model;
  assert.equal(modelLabel(DEFAULT_STACK, id, true), "Workhorse A");
  assert.equal(id, "gemini-4-hydrogen");
  assert.equal(modelLabel(DEFAULT_STACK, `antigravity/${id}`, true), "Workhorse A");
  assert.equal(gradeOf(DEFAULT_STACK, `openrouter/${id}`), undefined);
  assert.equal(gradeOf(DEFAULT_STACK, "openai-codex:gpt-6.2-sol"), "S-");
  assert.equal(gradeOf(DEFAULT_STACK, "openrouter/anthropic/claude-haiku-5.5"), "B");
  assert.equal(providerOf({}), "openrouter");
  assert.equal(isModelProvider("openai-codex"), true);
  assert.equal(isModelProvider("codex"), false);
  assert.equal(gradeOf([{ grade: "C", model: "openrouter/auto", thinking: "low" }], "openrouter/auto"), "C");
  const sharedId = [
    { grade: "S", provider: "openai-codex", model: "shared-id", thinking: "high" },
    { grade: "A", provider: "antigravity", model: "shared-id", thinking: "low" },
  ] as const;
  assert.equal(modelLabel(sharedId, "antigravity:shared-id", true), "Workhorse A");
  assert.equal(modelLabel(sharedId, "openai-codex:shared-id", true), "SOTA S");
  assert.equal(modelLabel(DEFAULT_STACK, id, false), id);
  assert.equal(modelLabel(DEFAULT_STACK, "someone/else", true), "Unlisted model");
  assert.deepEqual(DEFAULT_STACK.map((s) => s.grade), [...GRADES], "one stack row per grade, top to bottom");
  for (const s of DEFAULT_STACK) assert.equal(modelLabel(DEFAULT_STACK, s.model, true), `${TIER_OF[s.grade]} ${s.grade}`);
});

test("compaction points fit the window and become a policy", () => {
  const window = 1_000_000;
  assert.equal(validatePoints(window, { background: 200_000, force: 250_000 }), undefined);
  assert.match(validatePoints(window, { background: 250_000, force: 250_000 }) ?? "", /below the force point/);
  const fitted = fit(128_000, { background: 200_000, force: 250_000 });
  assert.ok(fitted.force <= 128_000 - 16_384 && fitted.background < fitted.force);
  const policy = toPolicy(window, { background: 200_000, force: 250_000 });
  assert.equal(policy.reserveTokens, 750_000);
  assert.equal(policy.backgroundTokens, 50_000);
});

test("cron and page inputs render with their source, not the wrapper the model sees", () => {
  const records: WireEntry[] = [
    { id: 1, conversationId: 0, kind: "pi.user", model: [{ role: "user", content: "hi" }] },
    {
      id: 2,
      conversationId: 0,
      kind: "tsf.cron",
      data: { jobId: "pulse", name: "Pulse", text: "Check the repo" },
      model: [{ role: "user", content: "Scheduled run of Pulse...\n\nCheck the repo" }],
    },
    {
      id: 3,
      conversationId: 0,
      kind: "tsf.answer",
      data: { ticketId: "fix-scroll", title: "Fix scroll", text: "Approved commit abc1234" },
      model: [{ role: "user", content: "Human gate answer...\n\nApproved commit abc1234" }],
    },
  ];
  const items = toTranscript(records);
  assert.equal(items.length, 3);
  assert.deepEqual(items[1], { kind: "user", id: 2, text: "Check the repo", source: { type: "cron", label: "Pulse", id: "pulse" } });
  assert.deepEqual(items[2], { kind: "user", id: 3, text: "Approved commit abc1234", source: { type: "answer", label: "Fix scroll", id: "fix-scroll" } });
  assert.equal(isActionableTicket({ status: "queue" }), true);
  assert.equal(isActionableTicket({ status: "review", gateStatus: "pending" }), false);
  assert.equal(isActionableTicket({ status: "review", gateStatus: "needs_work" }), true);
  assert.equal(isActionableTicket({ status: "pending_deploy" }), false);
  assert.equal(isActionableTicket({ status: "done" }), false);
});

test("small helpers", () => {
  assert.equal(routePath("cronRun", { id: "daily brief" }), "/v1/cron/daily%20brief/run");
  assert.equal(routePath("traces", {}, { hours: 24, q: "" }), "/v1/traces?hours=24");
  assert.equal(slug("Daily Brief!"), "daily-brief");
  assert.equal(usd(0.00123), "$0.0012");
  assert.equal(usd(1.5), "$1.50");
  assert.deepEqual(parseEnvForTest('A=1\nB="x # y"\nC=z # note\n# D=4'), { A: "1", B: "x # y", C: "z" });
});
