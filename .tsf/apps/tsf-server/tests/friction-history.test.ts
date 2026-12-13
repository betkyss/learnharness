import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DAY, defaults, options } from "../src/learning-friction/config.ts";
import { collect, counts, project } from "../src/learning-friction/history.ts";
import { split, investigations, payload } from "../src/learning-friction/sections.ts";
import { tempDir } from "./boot.ts";

const end = Date.now();
const t = end - DAY;
const cfg = { ...defaults, sectionSize: 1, overlap: 0 };
const question = { role: "assistant", id: "q", timestamp: t - 4, content: [
  { type: "thinking", thinking: "HIDDEN" }, { type: "text", text: "Объяснение" },
  { type: "toolCall", id: "p", name: "quiz", arguments: { type: "predict", question: "Знак?", nodeId: "n",
    options: [{ label: "Плюс" }, { label: "Минус" }], explanation: "Сложили два числа." } },
] };
const answer = { role: "toolResult", id: "a", toolName: "quiz", toolCallId: "p", timestamp: t - 1, content: "HIDDEN",
  details: { answeredAt: new Date(t + 1).toISOString(), answers: [{ label: "Минус" }], confidence: 90, correct: false,
    thinking: "Почему тут плюс?", readingThinking: "Знак непонятен." } };

test("old lesson, response timestamp crosses the boundary, ordered check fields stay together, no private blocks", () => {
  const c = { id: "a", updatedAt: new Date(t - 1).toISOString(), messages: [
    { role: "user", id: "u", timestamp: t, content: "Контекст" }, question, answer,
    { role: "custom", customType: "side-question-told", content: "HIDDEN", timestamp: end },
    { role: "assistant", id: "f", timestamp: end + 1, content: "HIDDEN" },
  ] };
  const l = project(c, end);
  const [s] = split(l, cfg);
  assert.deepEqual(s.events.map(e => e.kind), ["text", "text", "question", "option", "option", "result", "selection", "thinking", "readingThinking", "feedback"]);
  assert.equal(s.events[0].active, false);
  assert.equal(s.events.at(-1)?.message, "q");
  assert.equal(s.events.at(-1)?.at, t + 1);
  assert.deepEqual(counts([l], 90), { chats: 1, messages: 1, sides: 0, checks: 1, correct: 0, incorrect: 1, confidentErrors: 1 });
  assert.equal(split(project(c, end), cfg)[0].id, s.id);
  assert.doesNotMatch(JSON.stringify(payload(l, s.events)), /HIDDEN|timestamp|answeredAt|toolCallId/);
  assert.ok(!project({ ...c, messages: [question] }, end).events.some(e => e.kind === "feedback"));
});

test("side-only activity anchors to a much older paragraph, never replays snapshots or delivery", () => {
  const l = project({ id: "s", messages: [question, { role: "custom", customType: "side-question", content: "Дубль", timestamp: end }],
    sideChats: [{ id: "side", anchor: { messageId: "q", partId: "q-t0", blockIndex: 0 },
      messages: [{ id: "sq", role: "user", at: new Date(end).toISOString(), text: "Почему?" }],
      contextSnapshot: [{ text: "Дубль" }] }] }, end);
  assert.equal(counts([l], 90).messages, 1);
  assert.equal(counts([l], 90).sides, 1);
  const [s] = split(l, { ...cfg, context: 0 });
  assert.equal(s.events.at(-1)?.anchor?.part, "q-t0");
  assert.ok(s.events.some(e => e.message === "q"));
  assert.doesNotMatch(JSON.stringify(s), /Дубль/);
});

test("practice, public tools and legacy notes are projected by allowlist", () => {
  const l = project({ id: "pr", kind: "practice", messages: [
    { role: "assistant", id: "m", timestamp: end, content: [
      { type: "toolCall", name: "problem", id: "p", arguments: { statement: "Задача", modelSolution: "HIDDEN" } },
      { type: "toolCall", name: "send_to_user", id: "s", arguments: { message: "Подсказка" } },
      { type: "toolCall", name: "read", arguments: { message: "HIDDEN" } }] },
    { role: "toolResult", toolName: "problem", toolCallId: "p", timestamp: end },
    { role: "custom", customType: "practice-thinking", timestamp: end, details: { text: "Моя попытка", images: ["HIDDEN"] } },
    { role: "toolResult", toolName: "explain", timestamp: end, details: { text: "Ответ", note: "Старая заметка", questionText: "Что?" } },
    { role: "user", timestamp: end, content: "api_key=HIDDEN" },
  ] }, end);
  assert.equal(l.kind, "practice");
  assert.deepEqual(l.events.map(e => e.text).filter(Boolean), ["Задача", "Подсказка", "Моя попытка", "Что?", "Ответ", "Старая заметка"]);
});

test("overlap, adjacent candidates and the end after declined sections", () => {
  const l = project({ id: "long", messages: Array.from({ length: 14 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", id: "m" + i, timestamp: end, content: "ход " + i,
  })) }, end);
  const opts = { ...defaults, sectionSize: 2, context: 0 };
  const sections = split(l, opts);
  assert.equal(sections.length, 6);
  assert.equal(sections[0].events[2].ref, sections[1].events[0].ref);
  const groups = investigations(l, sections, new Map(sections.map(s => [s.id, { section: s.id, selected: s.index < 2 }])), opts);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].context.at(-1)?.message, "m13");
  assert.throws(() => options({ sectionSize: 1, overlap: 1 }));
});

test("unreadable, empty and partial sources, inactive files, LH_DATA_DIR, no writes", async () => {
  const prev = process.env.LH_DATA_DIR;
  const root = tempDir();
  const dir = join(root, "chats");
  process.env.LH_DATA_DIR = root;
  try {
    await assert.rejects(collect(root, end), /недоступна/);
    mkdirSync(dir);
    assert.deepEqual((await collect(root, end)).lessons, []);
    writeFileSync(join(dir, "bad.json"), "{");
    await assert.rejects(collect(root, end), /Ошибок/);
    const original = JSON.stringify({ id: "a", messages: [question, answer] });
    writeFileSync(join(dir, "a.json"), original);
    writeFileSync(join(dir, "b.json"), JSON.stringify({ id: "b", updatedAt: new Date(end), messages: [question] }));
    const result = await collect(root, end);
    assert.equal(result.errors.length, 1);
    assert.equal(result.lessons.length, 1);
    assert.equal(readFileSync(join(dir, "a.json"), "utf8"), original);
  } finally { if (prev === undefined) delete process.env.LH_DATA_DIR; else process.env.LH_DATA_DIR = prev; }
});
test("practice submissions, reveal on a delivered conclusion, check vs prediction, old choice labels", () => {
  const outcome = project({ id: "p", kind: "practice", messages: [
    { id: "problem", role: "assistant", timestamp: t, content: [
      { type: "toolCall", name: "problem", id: "p", arguments: { statement: "Задача", modelSolution: "Решение" } }] },
    { id: "ack", role: "toolResult", toolCallId: "p", toolName: "problem", timestamp: t + 1 },
    { id: "thought", role: "custom", customType: "practice-thinking", timestamp: end - 2, details: { text: "Не получается", problemCallId: "p" } },
    { id: "conclusion", role: "assistant", timestamp: end - 1, content: [
      { type: "toolCall", name: "conclude", id: "c", arguments: { verdict: "Проверка", outcome: "solved" } }] },
    { id: "ack2", role: "toolResult", toolCallId: "c", toolName: "conclude", timestamp: end },
  ] }, end);
  assert.deepEqual(outcome.events.map(e => e.text), ["Задача", "Не получается", "Проверка", "solved", "Решение"]);
  const q = project({ id: "quiz", messages: [question, { ...answer, details: { ...answer.details, answers: ["Минус"] } }] }, end);
  assert.equal(q.events.find(e => e.kind === "selection")?.text, "Минус");
  assert.equal(q.events.find(e => e.kind === "question")?.check, "predict");
});

test("annotated plugin Check projects only the question, grade and learning fields", () => {
  const lesson = project({ id: "check", messages: [
    { role: "assistant", id: "m", timestamp: end - 2, content: [{ type: "toolCall", id: "p", name: "plugin_quiz", arguments: { internal: "HIDDEN" } }],
      lhQuestions: { 0: { questionId: "q", input: { type: "check", question: "Зачем?", payload: { hints: "HIDDEN" } } } } },
    { role: "toolResult", id: "r", timestamp: end, toolName: "plugin_quiz", toolCallId: "p", details: {
      kind: "plugin-question", answer: { text: "Ответ", other: "HIDDEN" }, thinking: "Попробую так", readingThinking: "Вопрос?",
      grading: { result: { correct: true, log: "HIDDEN" } },
    } },
  ] }, end);
  assert.doesNotMatch(JSON.stringify(lesson), /HIDDEN/);
  assert.equal(counts([lesson], 90).correct, 1);
  assert.equal(lesson.events[0].check, "check");
  assert.deepEqual(lesson.events.map(e => e.text), ["Зачем?", "", "Ответ", "Попробую так", "Вопрос?"]);
});
