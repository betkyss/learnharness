// The same calendar and labels for Jobs, the chat tool and stored reports.
export const LEARNING_JOB = "analyze-learning-friction";
export const LEARNING_SCHEDULE = "0 8 * * *";
export const LEARNING_BUDGET = 15;
export const LEARNING_FOLDER = "learning-friction";
export const LEARNING_SUMMARY = "learning-friction-summary";
export type LearningSource = "macbook" | "local";
export const sourceName = (s: LearningSource) => s === "macbook" ? "MacBook" : "Этот компьютер";
export interface LearningWindow {
  start: number;
  end: number;
  source: LearningSource;
  title: string;
}

const day = 86_400_000;
const moscow = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function label(at: number) {
  const [date, clock] = moscow.format(at).split(" ");
  return date.split("-").reverse().join(".") + " " + clock;
}
export function rangeTitle(from: number, to: number) {
  const a = label(from), b = label(to);
  return a.slice(0, 10) === b.slice(0, 10) ? a + "–" + b.slice(11) : a + " — " + b;
}

function readDate(input: unknown) {
  if (typeof input !== "string" || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d)?$/.test(input))
    throw new Error("Укажи даты в формате ГГГГ-ММ-ДД или ГГГГ-ММ-ДДTчч:мм по Москве.");
  const iso = input.length === 10 ? input + "T00:00" : input;
  // Resolve Moscow wall time, including historical offset changes.
  const utc = Date.parse(iso + "Z");
  if (!Number.isFinite(utc)) throw new Error("Проверь дату и время.");
  const value = utc + (utc - Date.parse(moscow.format(utc).replace(" ", "T") + "Z"));
  if (moscow.format(value).replace(" ", "T") !== iso) throw new Error("Такой даты или времени нет.");
  return value;
}

export function learningWindow(input: Record<string, unknown>, now: number): LearningWindow {
  const source = input.source ?? "macbook";
  if (source !== "macbook" && source !== "local") throw new Error("Выбери MacBook или этот компьютер.");
  const period = input.period ?? "24h";
  let start: number, end = now, title: string;
  if (period === "all") {
    start = 0;
    title = "Вся история до " + label(end);
  } else if (period === "previous-month") {
    const [y, m] = moscow.format(now).slice(0, 7).split("-").map(Number);
    const first = (month: number) => new Date(Date.UTC(y, month, 1)).toISOString().slice(0, 10);
    start = readDate(first(m - 2)) - 1;
    end = readDate(first(m - 1)) - 1;
    title = rangeTitle(start + 1, end);
  } else if (typeof period === "object" && period && "from" in period && "to" in period) {
    const from = readDate(period.from), to = readDate(period.to);
    // Collector uses (start, end]. Whole calendar dates include both boundary days.
    start = from - (String(period.from).length === 10 ? 1 : 0);
    end = to + (String(period.to).length === 10 ? day - 1 : 0);
    if (end > now && to <= now && String(period.to).length === 10) end = now;
    title = rangeTitle(from, end);
  } else {
    const match = typeof period === "string" && /^([1-9]\d*)(h|d|w)$/.exec(period);
    if (!match) throw new Error("Укажи период, например 24h, 7d, 3w, previous-month, all или границы from и to.");
    start = end - Number(match[1]) * (match[2] === "h" ? day / 24 : match[2] === "w" ? 7 * day : day);
    if (start < 0) throw new Error("Для всей истории выбери «Вся история».");
    title = rangeTitle(start, end);
  }
  if (!(start < end && end <= now && start >= 0)) throw new Error("Начало должно быть раньше конца, а период не должен уходить в будущее.");
  return { start, end, title, source };
}
