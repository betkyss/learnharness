import { LEARNING_BUDGET } from "@tsf/shared";
import type { JobContext } from "#jobs";

const chatKey = "learning:chat:";
const subject = /analyze-learning-friction|урок|обучени|learn ?harness|lesson|learning report/iu;
const prefix = /^(?:(?:пожалуйста|давай|можешь|ты|прошу|я хочу,? что ?бы|please|can you|could you)[, ]+)*/u;
const action = /^(?:запусти(?:ть)?|перезапусти|повтори|продолжи|разбери|проанализируй|сделай|составь|построй|подготовь|собери|создай|сформируй|run|start|analy[sz]e|generate|resume|repeat)\s/u;
const report = /^(?:отчет|разбор|анализ) (?:об обучении|по обучению|(?:моих |по )?урок\p{L}*|learn ?harness)(?:$| за | с | по | на |[.!]$)/u;

function budgetLimit(prompt: string) {
  const amount = /(?:\$\s*|(?:бюджет\p{L}*|лимит\p{L}*|budget)\s*(?:до |в |[:=] ?)?)(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:\$|доллар|usd)/u.exec(prompt);
  return amount ? Number((amount[1] ?? amount[2]).replace(",", ".")) : LEARNING_BUDGET;
}

// This must be the human input preceding the tool call. Neither a tool parameter
// nor a previous discussion of a report authorizes an unsolicited run.
export function requestedAnalysis(text: string, input: Record<string, unknown>, previous = "") {
  const prompt = text.trim().toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ").replace(prefix, "");
  if (/(?:^|\s)(?:не|нет|без запуска|пока|если|пример|никогда|отмени|don't|do not|never|if|without)(?:\s|[,.!]|$)/u.test(prompt)) return false;
  if (/(?:настрой|кнопк|шаблон|инструкци|описани|макет|расписани|процесс запуска|тикет|план |формат|промпт|дизайн|сначала спроси|вместо|тесты|бэкап)/u.test(prompt)) return false;
  const repeat = /^(?:запусти еще раз|повтори|продолжи|перезапусти|resume|repeat)(?:\s|$)/u.test(prompt);
  const analysis = /^(?:разбери|проанализируй|analy[sz]e) |анализ|отчет|разбор|analyze-learning-friction|report/u.test(prompt);
  const sameJob = subject.test(previous) && (repeat || /^(?:запусти|сделай|собери|создай|сформируй) (?:анализ|отчет|разбор)(?: за | с |$)/u.test(prompt));
  const explicit = action.test(prompt) && ((analysis && subject.test(prompt)) || sameJob);
  if (!explicit && !report.test(prompt)) return false;
  if (input.period === "all" && !/вс(?:е время|ю истори|ех урок|е урок)|полн\p{L}* истори|all (?:time|history|lessons)/u.test(prompt)) return false;
  if (input.resumeRunId !== undefined && !/продолж|resume/u.test(prompt)) return false;
  if (input.mode === "benchmark" && !/benchmark|синтети|бенчмарк/u.test(prompt)) return false;
  return Number(input.budget ?? LEARNING_BUDGET) <= budgetLimit(prompt);
}

export const chatRequest = (entryId: number) => chatKey + entryId;

export function allowRun(job: Pick<JobContext, "trigger" | "input" | "request">) {
  return job.trigger === "user" ||
    (job.trigger === "agent" && !!job.request?.startsWith(chatKey)) ||
    (job.trigger === "cron" && job.input.cronApproved === true);
}
