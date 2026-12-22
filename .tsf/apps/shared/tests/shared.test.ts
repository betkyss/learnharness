import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STACK,
  DEFAULT_TOOL_SUMMARY,
  GRADES,
  TICKET_STATUS_LABELS,
  formatGateAnswers,
  formatGateQuestions,
  gradeOf,
  isActionableTicket,
  isModelProvider,
  providerLabel,
  providerOf,
  qualifiedModelId,
  TIER_OF,
  describeCron,
  fit,
  modelLabel,
  parseEnvForTest,
  plainText,
  relativeDates,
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
  assert.equal(modelLabel(DEFAULT_STACK, `openrouter/${id}`, true), "Workhorse A");
  const mixed = [
    { grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "high" },
    { grade: "S-", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" },
  ] as const;
  assert.equal(modelLabel(mixed, "antigravity/gemini-4-hydrogen", true), "Workhorse A");
  assert.equal(gradeOf(mixed, "openrouter/gemini-4-hydrogen"), undefined);
  assert.equal(gradeOf(mixed, "openai-codex:gpt-6.2-sol"), "S-");
  assert.equal(gradeOf(DEFAULT_STACK, "openrouter/anthropic/claude-haiku-5.5"), "B");
  assert.equal(providerOf({}), "openrouter");
  assert.equal(providerLabel("openai-codex"), "OpenAI Codex");
  assert.equal(providerLabel("antigravity"), "Google Antigravity");
  assert.equal(qualifiedModelId("gpt-6.2-astra", "openai-codex"), "openai-codex:gpt-6.2-astra");
  assert.equal(qualifiedModelId("gemini-4-neon", "antigravity"), "antigravity:gemini-4-neon");
  assert.equal(qualifiedModelId("z-ai/glm-5.3-flash", "openrouter"), "z-ai/glm-5.3-flash");
  assert.equal(isModelProvider("openai-codex"), true);
  assert.equal(isModelProvider("codex"), false);
  assert.equal(DEFAULT_TOOL_SUMMARY.model, "C");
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
  const entries: WireEntry[] = [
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
  const items = toTranscript(entries);
  assert.equal(items.length, 3);
  assert.deepEqual(items[1], { kind: "user", id: 2, text: "Check the repo", source: { type: "cron", label: "Pulse", id: "pulse" } });
  assert.deepEqual(items[2], { kind: "user", id: 3, text: "Approved commit abc1234", source: { type: "answer", label: "Fix scroll", id: "fix-scroll" } });
  assert.equal(TICKET_STATUS_LABELS.review, "Запрос к человеку");
  assert.equal(isActionableTicket({ status: "queue" }), true);
  assert.equal(isActionableTicket({ status: "review", gateStatus: "pending" }), false);
  assert.equal(isActionableTicket({ status: "review", gateStatus: "needs_work" }), true);
  assert.equal(isActionableTicket({ status: "review", gateStatus: "answered" }), true);
  assert.equal(isActionableTicket({ status: "pending_deploy" }), false);
  assert.equal(isActionableTicket({ status: "done" }), false);

  const questions = [
    {
      id: "q1",
      prompt: "Which theme?",
      options: [
        { id: "a", label: "Dark", description: "Default OLED" },
        { id: "b", label: "Light" },
      ],
    },
    {
      id: "q2",
      prompt: "Extra targets?",
      multiSelect: true,
      options: [
        { id: "web", label: "Web" },
        { id: "tg", label: "Telegram" },
      ],
    },
  ];
  const formattedQ = formatGateQuestions({ question: "Need two calls.", questions });
  assert.match(formattedQ, /Need two calls\./);
  assert.match(formattedQ, /Q1: Which theme\?/);
  assert.match(formattedQ, /A\) Dark — Default OLED/);
  assert.match(formattedQ, /Q2: Extra targets\? \(можно несколько\)/);

  const formattedA = formatGateAnswers(
    questions,
    [
      { questionId: "q1", selected: ["a"] },
      { questionId: "q2", selected: ["web"], custom: "CLI too" },
    ],
    "Ship ASAP",
  );
  assert.match(formattedA, /Q1 \(Which theme\?\): A\) Dark/);
  assert.match(formattedA, /Q2 \(Extra targets\?\): A\) Web; Custom: CLI too/);
  assert.match(formattedA, /Note: Ship ASAP/);
});

test("small helpers", () => {
  assert.equal(routePath("cronRun", { id: "daily brief" }), "/v1/cron/daily%20brief/run");
  assert.equal(routePath("traces", {}, { hours: 24, q: "" }), "/v1/traces?hours=24");
  assert.equal(slug("Daily Brief!"), "daily-brief");
  assert.equal(usd(0.00123), "$0.0012");
  assert.equal(usd(1.5), "$1.50");
  assert.deepEqual(parseEnvForTest('A=1\nB="x # y"\nC=z # note\n# D=4'), { A: "1", B: "x # y", C: "z" });
});

test("display helpers: tiny costs show, markdown goes plain, and calendar dates in machine text become relative", () => {
  assert.equal(usd(0.0000215), "$0.000022");
  assert.equal(usd(0.0052), "$0.0052");
  assert.equal(plainText("Wrote **Daily report**:\n- an `ago` chart per [insight](x)"), "Wrote Daily report: an ago chart per insight");
  const now = Date.UTC(2026, 10, 2, 19, 0);
  assert.equal(relativeDates('{"day":"2026-10-12"} 2026-11-01 2026-11-02T16:00:00Z v1.2026-13-01', now), '{"day":"21 days ago"} yesterday 3h ago v1.2026-13-01');
});

test("a configured relay is a provider too: its qualified id carries the provider prefix", () => {
  assert.equal(qualifiedModelId("claude-sonnet-4-5", "codekey"), "codekey:claude-sonnet-4-5");
  assert.equal(qualifiedModelId("claude-sonnet-4-5"), "claude-sonnet-4-5");
  assert.equal(qualifiedModelId("vendor/model", "openrouter"), "vendor/model");
  assert.equal(isModelProvider("codekey"), false, "a relay id counts only once settings configure it");
  assert.equal(isModelProvider("codekey", ["openrouter", "codekey"]), true);
  assert.equal(providerLabel("codekey"), "codekey");
  assert.equal(providerLabel("codekey", "Code Key"), "Code Key");
  const stack = [{ grade: "B", provider: "codekey", model: "claude-sonnet-4-5", thinking: "high" }] as const;
  assert.equal(gradeOf(stack, "codekey:claude-sonnet-4-5"), "B");
  assert.equal(gradeOf(stack, "other:claude-sonnet-4-5"), undefined, "a prefix that names no provider is part of the model id");
  const digits = [{ grade: "S", provider: "321ai", model: "gpt-5", thinking: "high" }] as const;
  assert.equal(gradeOf(digits, "321ai:gpt-5"), "S", "provider ids may start with a digit");
  const dashed = [
    { grade: "S", provider: "my-relay-2", model: "anthropic/claude-sonnet-4-5", thinking: "high" },
    { grade: "A", provider: "321ai", model: "gpt-5:free", thinking: "low" },
  ] as const;
  assert.equal(gradeOf(dashed, qualifiedModelId("anthropic/claude-sonnet-4-5", "my-relay-2")), "S");
  assert.equal(gradeOf(dashed, qualifiedModelId("gpt-5:free", "321ai")), "A");
  const vendorCollision = [
    { grade: "A", provider: "deepseek", model: "deepseek-v4", thinking: "high" },
    { grade: "B", model: "deepseek/deepseek-v4", thinking: "high" },
  ] as const;
  assert.equal(gradeOf(vendorCollision, "deepseek/deepseek-v4"), "B", "OpenRouter vendor/model is not hijacked by a relay named after that vendor");
  assert.equal(gradeOf(vendorCollision, "deepseek:deepseek-v4"), "A", "colon-qualified relay id still matches the relay row");
});
