// The model stack: models are shown as a tier and a grade, never by name. Three tiers: SOTA S+ to S-, Workhorse A+ to
// B-, Lightweight C+ and C. The stack in .tsf/settings.json maps each grade to a real model; the UI shows "SOTA S+", not
// a vendor and a version.
export const GRADES = ["S+", "S", "S-", "A+", "A", "A-", "B+", "B", "B-", "C+", "C"] as const;
export type Grade = (typeof GRADES)[number];

export const TIERS = ["SOTA", "Workhorse", "Lightweight"] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_OF: Record<Grade, Tier> = {
  "S+": "SOTA",
  S: "SOTA",
  "S-": "SOTA",
  "A+": "Workhorse",
  A: "Workhorse",
  "A-": "Workhorse",
  "B+": "Workhorse",
  B: "Workhorse",
  "B-": "Workhorse",
  "C+": "Lightweight",
  C: "Lightweight",
};

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Thinking = (typeof THINKING_LEVELS)[number];

/** The providers built into the factory. Settings may add more (settings.json `providers`). */
export const MODEL_PROVIDERS = ["openrouter", "openai-codex", "antigravity"] as const;
/** A provider id: a built-in one, or a relay configured in settings.json. */
export type ModelProvider = string;
export const DEFAULT_MODEL_PROVIDER: ModelProvider = "openrouter";
export const isModelProvider = (value: unknown, known: readonly string[] = MODEL_PROVIDERS): value is ModelProvider =>
  typeof value === "string" && known.includes(value);

export const PROVIDER_LABELS: Record<string, string> = {
  openrouter: "OpenRouter",
  "openai-codex": "OpenAI Codex",
  antigravity: "Google Antigravity",
};
/** A provider's display name: the configured name when there is one, else its built-in label, else its id. */
export const providerLabel = (provider: ModelProvider, name?: string): string => name || PROVIDER_LABELS[provider] || provider;
/** Prefix every provider but OpenRouter so traces, CLI, and UI identify the exact provider+model pair. */
export const qualifiedModelId = (model: string, provider?: ModelProvider): string =>
  provider && provider !== DEFAULT_MODEL_PROVIDER ? `${provider}:${model}` : model;

export interface StackModel {
  grade: Grade;
  /** Upstream provider: "openrouter" (default when omitted), "openai-codex", "antigravity", or a configured relay. */
  provider?: ModelProvider;
  model: string;
  /** Thinking level applied when this grade is picked. */
  thinking: Thinking;
  /** Pin one OpenRouter endpoint by its tag, such as "azure/eu": requests go there only, with no fallback (OpenRouter rows only). */
  openrouterProvider?: string;
}

export const providerOf = (row: Pick<StackModel, "provider">): ModelProvider => row.provider ?? DEFAULT_MODEL_PROVIDER;

/** The stack a new factory starts with. */
export const DEFAULT_STACK: readonly StackModel[] = [
  // model-stack:start
  { grade: "S+", provider: "antigravity", model: "gemini-4-neon", thinking: "xhigh" },
  { grade: "S", provider: "openai-codex", model: "gpt-6.2-astra", thinking: "xhigh" },
  { grade: "S-", provider: "openai-codex", model: "gpt-6.2-sol", thinking: "max" },
  { grade: "A+", provider: "antigravity", model: "claude-opus-5-5", thinking: "high" },
  { grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "xhigh" },
  { grade: "A-", provider: "openai-codex", model: "gpt-6.1-terra", thinking: "max" },
  { grade: "B+", provider: "antigravity", model: "claude-sonnet-5-5", thinking: "high" },
  { grade: "B", model: "anthropic/claude-haiku-5.5", thinking: "high" },
  { grade: "B-", model: "deepseek/deepseek-v4.1-flash-1017", thinking: "high" },
  { grade: "C+", provider: "openai-codex", model: "gpt-6-luna", thinking: "high" },
  { grade: "C", model: "z-ai/glm-5.3-flash", thinking: "high" },
  // model-stack:end
];

/** The factory agent's grade: SOTA S. Subagents default to Workhorse A (subagents.ts), Tool Summary to Lightweight C+. */
export const DEFAULT_GRADE: Grade = "S";

export const isGrade = (value: unknown): value is Grade => GRADES.includes(value as Grade);
export const isThinking = (value: unknown): value is Thinking => THINKING_LEVELS.includes(value as Thinking);

/** "SOTA S+", "Workhorse A", "Lightweight C". */
export const tierLabel = (grade: Grade): string => `${TIER_OF[grade]} ${grade}`;

/** Visual weight of the agent icon: 3 for SOTA, 2 for Workhorse, 1 for Lightweight. */
export const emphasis = (grade: Grade): 1 | 2 | 3 =>
  TIER_OF[grade] === "SOTA" ? 3 : TIER_OF[grade] === "Workhorse" ? 2 : 1;

/** A stack row resolved against the provider catalog, as the server reports it. */
export interface ModelView extends StackModel {
  provider: ModelProvider;
  tier: Tier;
  /** The provider's display name. Only shown when settings.models.showAsTiers is off. */
  name: string;
  contextWindow: number;
  vision: boolean;
  reasoning: boolean;
  /** Dollars per million tokens. */
  cost: { input: number; output: number };
  /** Thinking levels this model accepts. */
  thinkingLevels: Thinking[];
  /** False when the provider does not list the model. */
  available: boolean;
  /** True when the model matched no built-in catalog entry and its numbers are the conservative defaults. */
  estimated?: boolean;
}

/** The grade a model id belongs to in a stack, for labeling traces. */
export function gradeOf(stack: readonly StackModel[], model: string | undefined): Grade | undefined {
  if (!model) return undefined;
  const parts = /^([a-z0-9][a-z0-9-]*)([:/])(.+)$/.exec(model);
  if (!parts) return stack.find((row) => row.model === model)?.grade;
  const [, prefix, sep, rest] = parts;
  // OpenRouter models use vendor/model ids; an exact OpenRouter row wins over a relay whose id happens to equal that vendor.
  if (sep === "/") {
    const exactOpenRouter = stack.find((row) => providerOf(row) === DEFAULT_MODEL_PROVIDER && row.model === model);
    if (exactOpenRouter) return exactOpenRouter.grade;
  }
  const provider = prefix === "codex" ? "openai-codex" : prefix;
  // Only a prefix that names a provider in the stack qualifies the id; anything else is part of the model id.
  const known = provider === "faux" || stack.some((row) => providerOf(row) === provider);
  const qualified = known ? stack.find((row) => row.model === rest && (provider === "faux" || providerOf(row) === provider)) : undefined;
  // OpenRouter also lists vendor/model IDs whose vendor is literally "openrouter".
  return qualified?.grade ?? stack.find((row) => row.model === model)?.grade;
}

/** How a model reads in the UI: its tier label, or its id when tiers are off or the model is not in the stack. */
export function modelLabel(stack: readonly StackModel[], model: string | undefined, showAsTiers: boolean): string {
  const grade = gradeOf(stack, model);
  if (showAsTiers) return grade ? tierLabel(grade) : "Unlisted model";
  return model ?? "";
}
