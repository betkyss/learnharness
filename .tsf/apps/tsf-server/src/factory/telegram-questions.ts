// A button refers to one version of a draft, not to the current ticket or to an answer label.
import { newKey } from "./telegram-gates.ts";
import { OPTION_ORIGIN_LABELS, optionLetter, type TicketQuestion, type TicketQuestionAnswer, type TicketQuestionOption } from "@tsf/shared";
import { button, clipButton, home, open, type Card } from "./telegram-views.ts";

export type InputMode = "custom" | "note" | "all" | "feedback";

export interface QuestionDraft {
  token: string;
  index: number;
  answers: TicketQuestionAnswer[];
  note?: string;
  explain?: boolean;
}

export function startDraft(questions: TicketQuestion[]): QuestionDraft {
  return { token: newKey(), index: 0, answers: questions.map(q => ({ questionId: q.id, selected: [] })) };
}
const filled = (a: TicketQuestionAnswer) => !!a.selected.length || !!a.custom;
const source = (o: TicketQuestionOption) =>
  o.origin ? `  ${o.origin === "fork" ? "⎇" : "─●─"} ${OPTION_ORIGIN_LABELS[o.origin]}` : "";

export function questionCard(id: string, title: string, questions: TicketQuestion[], draft: QuestionDraft): Card {
  const { index, answers, token, explain } = draft;
  const key = (label: string, action: string) => button(label, `q:${token}:${action}`);
  const q = questions[index];
  if (!q) {
    const lines = questions.map((question, i) => {
      const answer = answers[i];
      const labels = question.options.filter(o => answer.selected.includes(o.id)).map(o => o.label);
      if (answer.custom) labels.push(answer.custom);
      return `${i + 1}. ${question.prompt}\n→ ${labels.join(", ")}`;
    });
    if (draft.note) lines.push(`💬 ${draft.note}`);
    const buttons = questions.map((question, i) => [key(clipButton(`✎ ${i + 1}. ${question.prompt}`), `edit:${i}`)]);
    buttons.push([key("💬 Комментарий", "note")], [key("✅ Отправить ответы", "submit")], [key("‹ Назад", "back"), open(id)]);
    return { text: `Проверьте ответы\n\n${lines.join("\n\n")}`, buttons };
  }

  const answer = answers[index];
  const lines = [`${clipButton(title, 55)}\nВопрос ${index + 1} из ${questions.length}${q.multiSelect ? "   Можно несколько" : ""}`, q.prompt];
  const labels = q.options.map((o, i) => `${optionLetter(i)}. ${o.label}${source(o)}`);
  const long = labels.some(s => Array.from(s).length > 32);
  if (long || explain) {
    lines.push(q.options.flatMap((o, i) => {
      if (!long && !o.description) return [];
      const extra = explain && o.description ? ` — ${o.description}` : "";
      return [`${optionLetter(i)}. ${o.label}${extra}`];
    }).join("\n"));
  }
  if (answer.custom) lines.push(`✍️ ${answer.custom}`);
  const options = q.options.map((o, i) => {
    const mark = answer.selected.includes(o.id) ? "✓ " : q.multiSelect ? "☐ " : "";
    const text = long ? optionLetter(i) + source(o) : labels[i];
    return key(mark + text, `pick:${i}`);
  });
  const buttons = options.map(b => [b]);
  if (q.multiSelect && filled(answer)) buttons.push([key("Далее ›", "next")]);
  const actions = [key("✍️ Свой ответ", "custom")];
  if (q.options.some(o => o.description)) actions.push(key(explain ? "Скрыть" : "ℹ️ Пояснения", "explain"));
  buttons.push(actions);
  if (answer.custom) buttons.push([key("Убрать свой ответ", "clear")]);
  buttons.push([index ? key("‹ Назад", "back") : home, open(id)]);
  return { text: lines.join("\n\n"), buttons };
}

// Only a complete summary offers submission. Each accepted change invalidates prior buttons.
export function changeDraft(questions: TicketQuestion[], draft: QuestionDraft, action: string, index: number) {
  const q = questions[draft.index];
  const answer = draft.answers[draft.index];
  if (action === "explain" && q) {
    draft.explain = !draft.explain;
    return true;
  }
  draft.explain = false;
  if (action === "back" && draft.index > 0) draft.index--;
  else if (action === "edit" && !q && questions[index]) draft.index = index;
  else if (action === "clear" && answer?.custom) delete answer.custom;
  else if (action === "next" && q?.multiSelect && filled(answer)) draft.index++;
  else if (action === "pick" && q?.options[index]) {
    const id = q.options[index].id;
    if (q.multiSelect) {
      answer.selected = answer.selected.includes(id) ? answer.selected.filter(v => v !== id) : [...answer.selected, id];
    } else {
      answer.selected = [id];
      delete answer.custom;
      draft.index++;
    }
  } else return false;
  return true;
}

export function addText(questions: TicketQuestion[], draft: QuestionDraft, mode: "custom" | "note", text: string) {
  if (mode === "note") draft.note = text;
  else {
    const answer = draft.answers[draft.index];
    answer.custom = text;
    if (!questions[draft.index].multiSelect) {
      answer.selected = [];
      draft.index++;
    }
  }
  draft.explain = false;
}
