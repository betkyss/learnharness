import { LEARNING_BUDGET, LEARNING_JOB, isGrade, type Grade } from "@tsf/shared";

export const VERSION = "1.0.0";
export const DAY = 86_400_000;
export const JOB = LEARNING_JOB;

export interface Options {
  sectionSize: number;
  overlap: number;
  context: number;
  threshold: number;
  highConfidence: number;
  model: Grade;
  maxSpend: number;
  maxMinutes: number;
  budget: number;
  parallel: number;
  filter: boolean;
}

export const defaults: Options = {
  sectionSize: 6, overlap: 1, context: 2, threshold: 0.3, highConfidence: 90,
  model: "S", maxSpend: 5, maxMinutes: 10, budget: LEARNING_BUDGET, parallel: 2, filter: true,
};

export function options(input: Record<string, unknown>): Options {
  const x = { ...defaults };
  for (const k of Object.keys(defaults) as (keyof Options)[]) {
    if (Object.hasOwn(input, k)) Object.assign(x, { [k]: input[k] });
  }
  for (const [k, v] of Object.entries(x)) {
    if (k === "model" ? !isGrade(v) : k === "filter" ? typeof v !== "boolean" : typeof v !== "number" || !Number.isFinite(v) || v < 0)
      throw new Error(`Некорректный параметр ${k}`);
  }
  if (![x.sectionSize, x.overlap, x.context, x.parallel].every(Number.isSafeInteger) ||
      x.sectionSize <= x.overlap || !x.parallel || x.threshold > 1 || x.highConfidence > 100 ||
      !x.maxMinutes || x.maxMinutes > 10 || !x.maxSpend || x.maxSpend > 5)
    throw new Error("Проверьте размер секции, перекрытие, контекст, параллелизм, пороги и лимиты исследования.");
  return x;
}
