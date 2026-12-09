// The classifier model: send a state and typed questions, get typed answers with probabilities in a few hundred
// milliseconds for a fraction of a cent. The default model is Jev, TypeSafe's System One, reached through OpenRouter's
// decisions endpoint (OPENROUTER_API_KEY) or TypeSafe direct (TYPESAFE_API_KEY); TSF_CLASSIFIER_MODEL picks another.
// Offline it answers with a deterministic mock. Code owns numbers and side effects; the classifier owns bounded
// judgments. Every call reports its cost through `onCall`, so spend stays complete for calls made from code too.
import type { LoggerLike } from "#durable";

export type ClassifierQuestion =
  | { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string | null> }
  | { type: "score"; instructions: string; criteria: string[] };

export type ClassifierAnswer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: "score"; score: number; confidence: number; probabilities: Record<string, number> };

export interface ClassifierResult {
  answers: Record<string, ClassifierAnswer>;
  cost: number;
  model: string;
  ms: number;
}

export interface AskOptions {
  signal?: AbortSignal;
  /** Who asked, for traces: "job pulse", "gate", "cli". */
  caller?: string;
  /** false when the caller counts the cost itself: the agent's tool returns it as the call's usage, so its run holds it. */
  record?: boolean;
}

export interface ClassifierModel {
  readonly backend: "openrouter" | "typesafe" | "mock" | "off";
  readonly model: string;
  ask(state: unknown, questions: Record<string, ClassifierQuestion>, options?: AskOptions): Promise<ClassifierResult>;
}

/** One finished call, for the trace store. */
export interface ClassifierCall {
  caller: string;
  model: string;
  cost: number;
  ms: number;
  questions: string[];
}

/** The default model: Jev on OpenRouter, and its name on TypeSafe direct. */
export const DEFAULT_CLASSIFIER_MODEL = { openrouter: "~typesafe/jev-latest", typesafe: "jev-latest" };

const RETRY = new Set([429, 502, 503, 529]);

export function createClassifier(options: {
  offline: boolean;
  env?: NodeJS.ProcessEnv;
  log: LoggerLike;
  onCall?: (call: ClassifierCall) => void;
}): ClassifierModel {
  const env = options.env ?? process.env;
  const record = (ask: AskOptions | undefined, result: ClassifierResult, questions: Record<string, ClassifierQuestion>) => {
    if (ask?.record === false) return;
    try {
      options.onCall?.({ caller: ask?.caller ?? "code", model: result.model, cost: result.cost, ms: result.ms, questions: Object.keys(questions) });
    } catch (error) {
      options.log.warn("classifier.record_failed", { error: String(error) });
    }
  };
  const route = options.offline
    ? undefined
    : env.OPENROUTER_API_KEY
      ? { backend: "openrouter" as const, url: "https://openrouter.ai/api/alpha/decisions", key: env.OPENROUTER_API_KEY, model: env.TSF_CLASSIFIER_MODEL || DEFAULT_CLASSIFIER_MODEL.openrouter }
      : env.TYPESAFE_API_KEY
        ? { backend: "typesafe" as const, url: "https://api.typesafe.ai/v1/systemone", key: env.TYPESAFE_API_KEY, model: env.TSF_CLASSIFIER_MODEL || DEFAULT_CLASSIFIER_MODEL.typesafe }
        : undefined;
  if (!route)
    return {
      backend: options.offline ? "mock" : "off",
      model: options.offline ? "classifier-mock" : "none",
      async ask(state, questions, ask) {
        if (!options.offline) throw new Error("The classifier model needs OPENROUTER_API_KEY or TYPESAFE_API_KEY in the root .env");
        const result = { answers: mockAnswers(state, questions), cost: 0, model: "classifier-mock", ms: 0 };
        record(ask, result, questions);
        return result;
      },
    };
  options.log.info("classifier.route", { backend: route.backend, model: route.model });
  return {
    backend: route.backend,
    model: route.model,
    async ask(state, questions, ask) {
      const started = performance.now();
      const body = JSON.stringify({ model: route.model, state, questions });
      for (let attempt = 1; ; attempt++) {
        const timeout = AbortSignal.timeout(30_000);
        const res = await fetch(route.url, {
          method: "POST",
          headers: { authorization: `Bearer ${route.key}`, "content-type": "application/json" },
          body,
          signal: ask?.signal ? AbortSignal.any([ask.signal, timeout]) : timeout,
          redirect: "error",
        });
        if (RETRY.has(res.status) && attempt < 3) {
          await res.body?.cancel();
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
        const text = await res.text();
        if (!res.ok) throw new Error(`Classifier model HTTP ${res.status}: ${text.slice(0, 300)}`);
        const data = JSON.parse(text) as {
          answers?: Record<string, ClassifierAnswer>;
          model?: string;
          usage?: { cost?: number };
          meta?: { resolvedModel?: string };
        };
        for (const [id, q] of Object.entries(questions))
          if (data.answers?.[id]?.type !== q.type) throw new Error(`The classifier model returned no ${q.type} answer for "${id}"`);
        const result = {
          answers: data.answers!,
          cost: data.usage?.cost ?? 0,
          model: data.meta?.resolvedModel ?? data.model ?? route.model,
          ms: Math.round(performance.now() - started),
        };
        record(ask, result, questions);
        return result;
      }
    },
  };
}

/** Offline answers: stable for a given state and question, shaped exactly like the real ones. */
function mockAnswers(state: unknown, questions: Record<string, ClassifierQuestion>): Record<string, ClassifierAnswer> {
  const seed = [...JSON.stringify(state)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const out: Record<string, ClassifierAnswer> = {};
  // TSF_MOCK_NOUL (0 to 1) forces every probability, so a job's test can take its busy or its quiet path.
  const forced = Number(process.env.TSF_MOCK_NOUL);
  for (const [id, q] of Object.entries(questions)) {
    const p = process.env.TSF_MOCK_NOUL !== undefined && forced >= 0 && forced <= 1 ? forced : ((seed + id.length * 97) % 100) / 100;
    if (q.type === "noul") out[id] = { type: "noul", noul: p };
    else if (q.type === "choice") {
      const options = Object.keys(q.criteria);
      const pick = options[Math.floor(p * options.length)] ?? options[0];
      out[id] = {
        type: "choice",
        choice: pick,
        confidence: 0.5 + p / 2,
        probabilities: Object.fromEntries(options.map((o) => [o, o === pick ? 0.5 + p / 2 : (0.5 - p / 2) / Math.max(1, options.length - 1)])),
      };
    } else {
      const levels = q.criteria.length;
      const score = Math.round(p * (levels - 1) * 100) / 100;
      out[id] = { type: "score", score, confidence: 0.6, probabilities: Object.fromEntries(q.criteria.map((_, i) => [String(i), i === Math.round(score) ? 0.6 : 0.4 / Math.max(1, levels - 1)])) };
    }
  }
  return out;
}

/** One answer as a line for people and models: "is_flaky: 0.83", "severity: incident (confidence 0.91)". */
export function answerLine(id: string, answer: ClassifierAnswer, question?: ClassifierQuestion): string {
  if (answer.type === "noul") return `${id}: ${answer.noul.toFixed(2)}`;
  if (answer.type === "choice") return `${id}: ${answer.choice} (confidence ${answer.confidence.toFixed(2)})`;
  const levels = question?.type === "score" ? question.criteria.length - 1 : undefined;
  return `${id}: ${answer.score.toFixed(2)}${levels !== undefined ? ` of ${levels}` : ""} (confidence ${answer.confidence.toFixed(2)})`;
}
