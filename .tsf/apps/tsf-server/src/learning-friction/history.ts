// Read the on-disk LearnHarness ChatRecord without the mutable store: its list
// creates missing directories and treats a read error as an empty collection.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DAY } from "./config.ts";

export const hash = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 20);
export type Row = Record<string, unknown>;
export const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (v: unknown) => typeof v === "string" ? v : "";
const time = (v: unknown) => typeof v === "number" ? v : Date.parse(str(v));
const questions = new Set(["quiz", "probe", "recall", "explain", "ask_user_question"]);
const practiceInputs = new Set(["practice-thinking", "practice-next", "plugin-problem-submission"]);
const checkType = (value: unknown) => {
  const type = str(value).replaceAll('"', "");
  return type === "predict" || type === "check" ? type : undefined;
};
export const sensitive = (s: string) => /(?:\b(?:sk|ghp|gho|xox[baprs])[-_][\w-]{8,}|github_pat_|AIza[\w-]{24}|AKIA[A-Z0-9]{16}|Bearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY|(?:api[_ -]?key|password|access[_ -]?token|authorization|client[_ -]?secret|refresh[_ -]?token)["']?\s*[:=]\s*["']?\S+|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+)/i.test(s);

export interface Event {
  ref: string;
  chat: string;
  message: string;
  side?: string;
  segment?: string;
  anchor?: { message: string; resolvedMessage?: string; part: string; block?: number };
  pos: number;
  at: number;
  active: boolean;
  author: "learner" | "tutor" | "choice" | "record";
  kind: "text" | "question" | "option" | "selection" | "answer" | "thinking" | "readingThinking" | "feedback" | "result" | "problem";
  field: string;
  text: string;
  pair?: string;
  topic?: string;
  check?: string;
  correct?: boolean;
  confidence?: number;
  unknown?: boolean;
  dismissed?: boolean;
  partial?: boolean;
  modelGroup?: string;
}
export interface Lesson {
  id: string;
  title: string;
  kind: "teach" | "practice";
  events: Event[];
}
export interface Snapshot {
  end: number;
  lessons: Lesson[];
  errors: string[];
  files: number;
}

export function project(raw: unknown, end: number, errors: string[] = [], start = end - DAY): Lesson {
  const c = row(raw);
  if (!str(c.id) || !Array.isArray(c.messages) || (c.sideChats !== undefined && !Array.isArray(c.sideChats)) ||
      (c.version !== undefined && ![1, 2].includes(Number(c.version)))) throw new Error("Неизвестный формат истории");
  const chat = str(c.id);
  const title = str(c.title);
  const events: Event[] = [];

  const issue = (what: string, at?: number) => {
    // Undated and unreadable records can still hide activity in the window.
    if (at !== undefined && (at <= start || at > end)) return;
    errors.push(`${hash(chat)} — ${what}`);
  };
  const failed = new Set(c.messages.map(row).filter(m => m.role === "toolResult" && m.isError).map(m => m.toolCallId));
  const delivered = new Set(c.messages.map(row).filter(m => m.role === "toolResult" && !m.isError).map(m => m.toolCallId));
  let practice: { id: string; message: string; field: string; solution: unknown } | undefined;
  const calls = new Map<string, { args: Row; path: string; owner: Row; kind: string; topic?: string; tool: string }>();
  const seen = new Set<string>();
  const firstVisible = new Map<string, string>();
  let segment: string | undefined;
  const visit = (value: unknown, pos: number, thread?: Row) => {
    const m = row(value);
    const d = row(m.details);
    const side = thread && str(thread.id);
    const a = row(thread?.anchor);
    const message = str(m.id) || "part-" + hash(chat, side, pos, m.timestamp ?? m.at);
    const at = time(thread ? m.at : m.role === "toolResult" && Number.isFinite(time(d.answeredAt)) ? d.answeredAt : m.timestamp);
    const key = hash(side, message);
    if (seen.has(key)) return issue("повтор ID сообщения", at);
    seen.add(key);
    const model = str(m.model);
    let pair: string | undefined;
    let topic: string | undefined;
    let check: string | undefined;
    const add = (author: Event["author"], kind: Event["kind"], field: string, text: unknown, extra: Partial<Event> = {}) => {
      if (typeof text !== "string" || (!text.trim() && kind !== "result")) return;
      if (!Number.isFinite(at)) return issue("нет времени события");
      if (at > end) return;
      // Never forward the rest of a field containing credentials as a verbatim quotation.
      if (sensitive(text) || /\btsf_[\w-]{20,}/.test(text)) return issue("поле с возможным секретом исключено", at);
      const source = extra.message ?? message;
      const teaching = !thread && author === "tutor" && source === message ? segment : undefined;
      if (teaching && !firstVisible.has(teaching)) firstVisible.set(teaching, message);
      events.push({
        chat, message: source, side, pos, at, active: at > start, author, kind, field, text,
        ref: hash(chat, side, source, field), pair, topic, check,
        ...(thread ? { anchor: {
          message: str(a.messageId), resolvedMessage: firstVisible.get(str(a.messageId)),
          part: str(a.partId), block: typeof a.blockIndex === "number" ? a.blockIndex : undefined,
        } } : { segment: teaching }),
        ...(model && m.role === "assistant" ? { modelGroup: hash(m.provider, model) } : {}), ...extra,
      });
    };
    if (thread) {
      if (m.role === "assistant" || m.role === "user")
        add(m.role === "assistant" ? "tutor" : "learner", "text", "text", m.text, m.stopped || m.error || m.pending ? { partial: true } : {});
      return;
    }
    if (m.role === "custom") {
      // side-question, side-question-told, compactions, graph context and steers are never evidence.
      if (practiceInputs.has(str(m.customType))) segment = undefined;
      if (m.customType === "practice-thinking") {
        pair = str(d.problemCallId);
        add("learner", "thinking", "details.text", d.text);
      } else if (m.customType === "plugin-problem-submission") {
        pair = str(d.problemId);
        add("learner", "thinking", "details.thinking", d.thinking);
        add("learner", "answer", "details.submission", d.submission);
        for (const k of ["text", "answer", "code"]) add("learner", "answer", "details.submission." + k, row(d.submission)[k]);
      }
      return;
    }
    if (m.role === "user" || m.role === "assistant") {
      // Like LearnHarness sideSegmentId, start at the first assistant step
      // even if the first visible explanation comes several steps later.
      if (m.role === "user") segment = undefined;
      else segment ??= message;
      const author = m.role === "user" ? "learner" : "tutor";
      add(author, "text", "content", m.content);
      for (const [i, block] of list(m.content).entries()) {
        const b = row(block);
        const path = `content[${i}]`;
        pair = topic = check = undefined;
        if (b.type === "text") add(author, "text", path + ".text", b.text);
        if (author !== "tutor" || b.type !== "toolCall" || failed.has(b.id)) continue;
        const tool = str(b.name);
        const args = row(b.arguments);
        const p = path + ".arguments.";
        const annotation = row(row(m.lhQuestions)[String(i)]);
        const plugin = row(annotation.input);
        if (tool === "send_to_user") add("tutor", "text", p + "message", args.message);
        if (tool === "conclude" && delivered.has(b.id)) {
          pair = practice?.id;
          add("tutor", "feedback", p + "verdict", args.verdict);
          add("record", "result", p + "outcome", args.outcome);
          if (practice && args.outcome !== "dismissed") add("tutor", "feedback", practice.field, practice.solution, { message: practice.message });
          practice = undefined;
        }
        if (tool === "problem" && delivered.has(b.id)) {
          pair = str(b.id);
          practice = { id: pair, message, field: p + "modelSolution", solution: args.modelSolution };
          add("tutor", "problem", p + "statement", args.statement);
        }
        if (!questions.has(tool) && !annotation.questionId) continue;
        pair = str(b.id);
        const input = annotation.questionId ? plugin : args;
        const prefix = annotation.questionId ? `lhQuestions.${i}.input.` : p;
        topic = str(input.nodeId) || undefined;
        check = checkType(input.type) ?? (annotation.questionId ? "plugin" : tool);
        calls.set(pair, { args: input, path: prefix, owner: m, kind: check, topic, tool });
        add("tutor", "question", prefix + "question", input.question);
        add("tutor", "text", prefix + "context", input.context);
        add("tutor", "text", prefix + "details", input.details);
        let choices = input.options;
        if (typeof choices === "string") {
          try { choices = JSON.parse(choices); } catch { choices = []; }
        }
        list(choices).forEach((choice, n) => add("tutor", "option", prefix + `options[${n}].label`, row(choice).label));
      }
      return;
    }
    if (m.role !== "toolResult" || m.isError) return;
    if (d.pluginProblem) {
      pair = str(row(d.pluginProblem).problemId);
      add("tutor", "problem", "details.pluginProblem.input.statement", row(row(d.pluginProblem).input).statement);
      return;
    }
    pair = str(m.toolCallId);
    const call = calls.get(pair);
    const pluginResult = call && call.tool === m.toolName && (d.kind === "plugin-question" || d.kind === "plugin-question-cancelled");
    if (!questions.has(str(m.toolName)) && !pluginResult) return;
    segment = undefined;
    if (d.kind === "plugin-question-cancelled" || !Object.keys(d).length) return;
    check = checkType(d.questionType) ?? call?.kind ?? str(m.toolName);
    topic = call?.topic;
    if (!call?.args.question) add("tutor", "question", "details.questionText", d.questionText);
    const correct = d.correct ?? row(row(d.grading).result).correct;
    add("record", "result", "details", "", {
      correct: typeof correct === "boolean" && !d.dismissed && !d.dontKnow ? correct : undefined,
      confidence: typeof d.confidence === "number" && d.confidence >= 0 && d.confidence <= 100 ? d.confidence : undefined,
      unknown: d.dontKnow === true, dismissed: d.dismissed === true,
    });
    if (d.dismissed) return;
    list(d.answers).forEach((answer, n) => {
      const path = `details.answers[${n}]`;
      if (typeof answer === "string") add("choice", "selection", path, answer);
      else add("choice", "selection", path + ".label", row(answer).label);
    });
    for (const key of ["text", "other", "answer"]) add("learner", "answer", "details." + key, d[key]);
    if (d.kind === "plugin-question") add("learner", "answer", "details.answer.text", row(d.answer).text);
    const thinking = d.thinking == null ? "note" : "thinking";
    add("learner", "thinking", "details." + thinking, d[thinking]);
    add("learner", "readingThinking", "details.readingThinking", d.readingThinking);
    const fields = ["explain", "recall"].includes(str(m.toolName)) ? [["committed", "correctAnswer"]] : [["explanation", "explanation"]];
    for (const [key, fallback] of fields) {
      if (str(d[key])) add("tutor", "feedback", "details." + key, d[key]);
      else if (call) add("tutor", "feedback", call.path + fallback, call.args[fallback], { message: str(call.owner.id) });
    }
  };
  c.messages.forEach((v, i) => visit(v, i));
  for (const side of list(c.sideChats).map(row)) {
    if (!str(side.id) || !Array.isArray(side.messages)) { issue("не удалось прочитать дополнительный диалог"); continue; }
    side.messages.forEach((v, i) => visit(v, i, side));
  }
  // Merge threads without reordering a transcript when client and server clocks disagree.
  const clocks = new Map<string | undefined, number>();
  const order = new Map<Event, number>();
  for (const e of events) {
    const ts = Math.max(e.at, clocks.get(e.side) ?? -Infinity);
    clocks.set(e.side, ts);
    order.set(e, ts);
  }
  events.sort((a, b) => order.get(a)! - order.get(b)!);
  return { id: chat, title: sensitive(title) ? "" : title, kind: c.kind === "practice" ? "practice" : "teach", events };
}

export async function collect(root: string, end: number, start = end - DAY): Promise<Snapshot> {
  const dir = join(process.env.LH_DATA_DIR ? resolve(process.env.LH_DATA_DIR) : join(root, "data"), "chats");
  let files;
  try { files = await readdir(dir, { withFileTypes: true }); }
  catch { throw new Error("История LearnHarness недоступна. Проверьте LH_DATA_DIR и доступ к chats."); }
  const snapshot: Snapshot = { end, lessons: [], errors: [], files: 0 };
  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!file.name.endsWith(".json")) continue;
    snapshot.files++;
    try {
      if (!file.isFile()) throw new Error();
      const lesson = project(JSON.parse(await readFile(join(dir, file.name), "utf8")), end, snapshot.errors, start);
      if (lesson.id + ".json" !== file.name) throw new Error();
      if (lesson.events.some(e => e.active)) snapshot.lessons.push(lesson);
    } catch { snapshot.errors.push(hash(file.name) + " — ошибка чтения или формата чата"); }
  }
  if (!snapshot.lessons.length && snapshot.errors.length) throw new Error("Историю не удалось проверить полностью. Ошибок: " + snapshot.errors.length);
  return snapshot;
}

export function counts(lessons: Lesson[], high: number) {
  const es = lessons.flatMap(l => l.events.filter(e => e.active));
  const results = es.filter(e => e.kind === "result" && e.check && e.check !== "ask_user_question" && !e.dismissed);
  return {
    chats: lessons.length,
    messages: new Set(es.filter(e => e.author === "learner" || e.author === "choice" || (e.check && e.kind === "result" && !e.dismissed)).map(e => hash(e.chat, e.side, e.message))).size,
    checks: new Set(es.filter(e => e.check && e.check !== "ask_user_question" && ["result", "question"].includes(e.kind)).map(e => hash(e.chat, e.pair || e.message))).size,
    correct: results.filter(e => e.correct === true).length,
    incorrect: results.filter(e => e.correct === false).length,
    confidentErrors: results.filter(e => e.correct === false && (e.confidence ?? -1) >= high).length,
    sides: new Set(es.filter(e => e.side).map(e => hash(e.chat, e.side))).size,
  };
}
