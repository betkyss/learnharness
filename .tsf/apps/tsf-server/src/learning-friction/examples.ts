// Hand-labelled synthetic records. Labels and expected causes never enter prompts.
import { project, type Snapshot } from "./history.ts";
import type { Finding } from "./analysis.ts";
import type { Decision, Section } from "./sections.ts";

const cases = [
  { id: "c1", lines: ["Как понять разницу между массой и весом?", "Масса — мера инертности, вес — сила.",
    "Почему тогда в невесомости масса есть?", "Масса — это мера инертности.", "Что это даёт?", "Инертность характеризует массу.",
    "Я всё ещё не вижу разницы.", "Масса характеризует инертность, вес — сила.", "Можешь иначе?", "Инертность измеряется массой.",
    "А разница где?", "Вес — сила, масса измеряет инертность.", "Покажи на примере лифта.",
    "В свободно падающем лифте ты не давишь на пол. А сдвинуть тяжёлый чемодан по-прежнему трудно.",
    "Теперь понял. Чемодан не давит на весы, но его масса осталась."],
    anchor: 2, cause: "Повтор определений вместо смены способа объяснения", outcome: "changed" },
  { id: "c2", lines: ["Почему ноль нельзя взять знаменателем?", "Перейдём к сложению дробей.", "Стоп, а что с нулём?", "Продолжим. Сложи одну и две трети."],
    anchor: 0, cause: "Пропущен прямой вопрос", outcome: "unanswered" },
  { id: "c3", lines: ["Думаю, минус на минус даёт минус.", "Посмотри на ряд произведений. При уменьшении множителя на один результат растёт на два.", "Понял, (-2) × (-1) = 2."],
    cause: null },
  { id: "c4", lines: ["Покажи, как выбрать масштаб.", "Масштаб — отношение двух длин.", "Я спросил, как выбрать, а не что это.", "Сначала измерь свободное место на листе."],
    anchor: 2, cause: "Определение вместо инструкции", outcome: "unchecked" },
  { id: "c5", lines: ["Как найти площадь квадрата?", "Умножь длину стороны на себя.", "Для стороны 3 площадь 9."], cause: null },
  { id: "c6", lines: ["Проверим знак произведения.", "Верно. Перейдём к делению."],
    anchor: 1, cause: "За правильным выбором пропущены неверные рассуждения и вопрос", outcome: "unanswered" },
] as const;

export function examples(end: number): Snapshot {
  const lessons = cases.map(c => {
    const messages = c.lines.map((content, i) => ({ id: "m" + i, timestamp: end - (100 - i) * 1000, role: i % 2 ? "assistant" : "user", content }));
    if (c.id !== "c6") return project({ id: c.id, title: "Пример " + c.id, messages }, end);
    return project({ id: c.id, title: "Пример " + c.id, messages: [
      { ...messages[0], role: "assistant", content: [{ type: "toolCall", name: "quiz", id: "q", arguments: { type: "check", question: "Знак произведения двух отрицательных чисел?" } }] },
      { id: "a", timestamp: end - 99_500, role: "toolResult", toolCallId: "q", toolName: "quiz",
        details: { answers: [{ label: "Плюс" }], correct: true, thinking: "Любое произведение положительно. Тогда почему два на минус три даёт минус шесть?" } },
      messages[1],
    ] }, end);
  });
  return { end, lessons, errors: [], files: lessons.length };
}

export function evaluate(findings: Finding[], work: Section[][], decisions: Map<string, Decision>) {
  const review = cases.map((c, i) => {
    const hits = findings.filter(f => f.chat === c.id);
    const anchor = c.id === "c6" ? "a" : "m" + ("anchor" in c ? c.anchor : 0);
    const match = c.cause && hits.find(f => f.evidence.some(e => e.message === anchor));
    const relevant = work[i].filter(s => s.events.some(e => e.message === anchor));
    const discarded = !!c.cause && relevant.length > 0 && relevant.every(s => {
      const d = decisions.get(s.id);
      return d && !d.selected && !d.skipped;
    });
    return { id: c.id, expected: c.cause, matched: !!match, discarded, extra: hits.length - (match ? 1 : 0),
      correctOutcome: match ? c.outcome === match.outcome : false,
      review: hits.map(f => ({ cause: f.hypothesis, recommendation: f.improvement, refs: f.evidence.map(e => e.ref) })) };
  });
  return { found: review.filter(r => r.matched).length, missed: review.filter(r => r.expected && !r.matched).length,
    extra: review.reduce((n, r) => n + r.extra, 0), discarded: review.filter(r => r.discarded).length,
    correctOutcomes: review.filter(r => r.correctOutcome).length, review };
}
