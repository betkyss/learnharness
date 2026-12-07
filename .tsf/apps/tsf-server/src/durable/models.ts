// The model catalog: OpenRouter (OPENROUTER_API_KEY), OpenAI Codex (ChatGPT Plus/Pro OAuth) and Google Antigravity
// (pi-antigravity OAuth) run side by side in one pi-ai Models collection. pi-ai ships static lists, so newer OpenRouter
// models are built from OpenRouter's live model list, newer/custom OpenAI Codex models are cloned from their closest
// Codex sibling, and Antigravity models come from pi-antigravity (with live discovery once signed in).
// TSF_PROVIDER=faux swaps in a free scripted model under the same ids.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Api, CredentialStore, Model, ModelsStore } from "@earendil-works/pi-ai";
import { createModels, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ModelRef } from "@earendil-works/pi-durable";
import { DEFAULT_MODEL_PROVIDER, THINKING_LEVELS, type ModelProvider, type Thinking } from "@tsf/shared";
import { buildAntigravityCatalog } from "./antigravity.ts";
import { installScriptedFaux, type FauxRule } from "./faux.ts";
import type { LoggerLike } from "./log.ts";

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  contextWindow: number;
  reasoning: boolean;
  vision: boolean;
  /** Dollars per million tokens. */
  cost: { input: number; output: number };
  thinkingLevels: Thinking[];
}

export type ModelTarget = string | { provider?: ModelProvider; model: string };

export interface ModelCatalog {
  readonly models: MutableModels;
  readonly provider: "openrouter" | "faux";
  ref(id: string, provider?: ModelProvider): ModelRef;
  info(id: string, provider?: ModelProvider): ModelInfo | undefined;
  /** Known models for a given provider (used by pickers). */
  providerModels(provider: ModelProvider): ModelInfo[];
  /** Refresh a dynamic provider's catalog (e.g. antigravity live model discovery). */
  refreshProvider(
    provider: ModelProvider,
    options?: { allowNetwork?: boolean; force?: boolean; signal?: AbortSignal },
  ): Promise<void>;
  /** Clear a dynamic provider's cached catalog and restore bootstrap defaults. */
  resetProviderCatalog(provider: ModelProvider): Promise<void>;
  /** Register known targets and report ids missing from their provider catalog. */
  ensure(targets: readonly ModelTarget[]): Promise<string[]>;
}

const FAUX_WINDOW = 1_000_000;
/** pi-ai asks for a model's whole output limit on every call, and OpenRouter holds credit for all of it up front: a limit
 * near 1M tokens fails a capped key before any work. Every OpenRouter model asks for at most 64K. */
export const MAX_OUTPUT_TOKENS = 65_536;
const LIVE_URL = "https://openrouter.ai/api/v1/models";
const LIVE_TTL_MS = 24 * 3600_000;

interface LiveModel {
  id: string;
  name: string;
  context_length?: number;
  architecture?: { input_modalities?: string[] };
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string; input_cache_write?: string };
  supported_parameters?: string[];
  top_provider?: { max_completion_tokens?: number | null };
}

interface CodexExtraSpec {
  id: string;
  name: string;
  template: string;
  contextWindow: number;
  maxTokens?: number;
  input?: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  thinkingLevelMap?: Record<string, string | null>;
}

/** Codex models released after pi-ai 1.3.0's static openai-codex table, cloned onto its built-in Codex provider. */
const CODEX_EXTRA_SPECS: readonly CodexExtraSpec[] = [
  {
    id: "gpt-6.2-astra",
    name: "GPT-6.2 Astra",
    template: "gpt-6-astra",
    contextWindow: 272_000,
    cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    template: "gpt-6.1-sol",
    contextWindow: 500_000,
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    template: "gpt-6.1-sol",
    contextWindow: 500_000,
    cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
    thinkingLevelMap: { off: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  },
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    template: "gpt-5.5",
    contextWindow: 272_000,
    cost: { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 0 },
  },
  {
    id: "gpt-5.4-mini",
    name: "GPT-5.4 mini",
    template: "gpt-5.6-luna",
    contextWindow: 400_000,
    cost: { input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0 },
  },
  {
    id: "gpt-5.3-codex",
    name: "GPT-5.3 Codex",
    template: "gpt-5.5",
    contextWindow: 400_000,
    input: ["text", "image"],
    cost: { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
  },
];

const CODEX_PREFERRED_ORDER = [
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.3-codex",
  "gpt-5.3-codex-spark",
];

function thinkingLevels(model: Model<Api>): Thinking[] {
  if (!model.reasoning) return ["off"];
  const map = (model as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap;
  if (!map) return [...THINKING_LEVELS];
  return THINKING_LEVELS.filter((level) => map[level] !== null);
}

function infoOf(model: Model<Api>): ModelInfo {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    contextWindow: model.contextWindow,
    reasoning: model.reasoning,
    vision: model.input.includes("image"),
    cost: { input: model.cost.input, output: model.cost.output },
    thinkingLevels: thinkingLevels(model),
  };
}

const perMillion = (price: string | undefined) => (price ? Number(price) * 1_000_000 : 0);

const sharedPrefix = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

/** A live OpenRouter model as a pi-ai model, cloned from the static entry whose id shares the longest prefix. */
export function cloneLive(base: readonly Model<Api>[], live: LiveModel): Model<Api> {
  const vendor = `${live.id.split("/")[0]}/`;
  let template = base.find((m) => m.reasoning) ?? base[0];
  let best = -1;
  for (const m of base) {
    if (!m.id.startsWith(vendor)) continue;
    const count = sharedPrefix(m.id, live.id);
    if (count > best) [best, template] = [count, m];
  }
  const params = live.supported_parameters ?? [];
  return {
    ...template,
    id: live.id,
    name: live.name,
    contextWindow: live.context_length ?? template.contextWindow,
    maxTokens: live.top_provider?.max_completion_tokens ?? template.maxTokens,
    reasoning: params.includes("reasoning") || params.includes("reasoning_effort"),
    input: live.architecture?.input_modalities?.includes("image") ? ["text", "image"] : ["text"],
    cost: {
      input: perMillion(live.pricing?.prompt),
      output: perMillion(live.pricing?.completion),
      cacheRead: perMillion(live.pricing?.input_cache_read),
      cacheWrite: perMillion(live.pricing?.input_cache_write),
    },
  } as Model<Api>;
}

/** A newer or custom OpenAI Codex model cloned from its closest built-in Codex sibling. */
function cloneCodex(base: readonly Model<Api>[], id: string, spec?: CodexExtraSpec): Model<Api> {
  let template = (spec ? base.find((m) => m.id === spec.template) : undefined) ?? base.find((m) => m.id === "gpt-6.1-sol") ?? base[0];
  if (!spec) {
    let best = -1;
    for (const m of base) {
      const count = sharedPrefix(m.id, id);
      if (count > best) [best, template] = [count, m];
    }
  }
  return {
    ...template,
    id,
    name: spec?.name ?? id,
    contextWindow: spec?.contextWindow ?? template.contextWindow,
    maxTokens: spec?.maxTokens ?? template.maxTokens,
    input: spec?.input ?? template.input,
    cost: spec ? { ...spec.cost } : template.cost,
    ...(spec?.thinkingLevelMap ? { thinkingLevelMap: spec.thinkingLevelMap } : {}),
  } as Model<Api>;
}

function buildCodexCatalog() {
  const base = openaiCodexProvider() as unknown as Provider;
  const staticModels = base.getModels();
  const seeded = new Map<string, Model<Api>>();
  for (const m of staticModels) seeded.set(m.id, m);
  for (const spec of CODEX_EXTRA_SPECS) {
    if (!seeded.has(spec.id)) seeded.set(spec.id, cloneCodex(staticModels, spec.id, spec));
  }
  const extras = new Map<string, Model<Api>>();
  const all = (): Model<Api>[] => [...seeded.values(), ...extras.values()];
  const sorted = (): Model<Api>[] => {
    const rank = (id: string) => {
      const i = CODEX_PREFERRED_ORDER.indexOf(id);
      return i >= 0 ? i : CODEX_PREFERRED_ORDER.length;
    };
    return all().sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  };
  const provider: Provider = {
    ...base,
    name: "OpenAI Codex",
    getModels: all,
    getAllModels: all,
  } as Provider;
  return {
    provider,
    all,
    sorted,
    find: (id: string) => seeded.get(id) ?? extras.get(id),
    ensureCustom(id: string) {
      if (!seeded.has(id) && !extras.has(id)) extras.set(id, cloneCodex(all(), id));
    },
  };
}

function normalizeTarget(target: ModelTarget): { provider: ModelProvider; model: string } {
  if (typeof target === "string") return { provider: DEFAULT_MODEL_PROVIDER, model: target };
  return { provider: target.provider ?? DEFAULT_MODEL_PROVIDER, model: target.model };
}

async function liveModels(cacheFile: string, log: LoggerLike, force = false): Promise<LiveModel[]> {
  let cached: { fetchedAt: number; data: LiveModel[] } | undefined;
  try {
    if (existsSync(cacheFile)) cached = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {}
  if (cached && !force && Date.now() - cached.fetchedAt < LIVE_TTL_MS) return cached.data;
  try {
    const res = await fetch(LIVE_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = ((await res.json()) as { data: LiveModel[] }).data;
    writeFileSync(cacheFile, JSON.stringify({ fetchedAt: Date.now(), data }));
    return data;
  } catch (error) {
    log.warn("models.live_failed", { error: String(error) });
    return cached?.data ?? [];
  }
}

export function createModelCatalog(options: {
  provider: "openrouter" | "faux";
  /** Where OpenRouter's live list is cached. */
  cacheFile: string;
  credentials?: CredentialStore;
  modelsStore?: ModelsStore;
  fauxRules?: readonly FauxRule[];
  log: LoggerLike;
}): ModelCatalog {
  const models = createModels({ credentials: options.credentials, modelsStore: options.modelsStore });
  const codex = buildCodexCatalog();
  const antigravity = buildAntigravityCatalog();

  if (options.provider === "faux") {
    const ids = new Set<string>();
    const install = () =>
      installScriptedFaux(
        models,
        [...ids].map((id) => ({ id, name: id, contextWindow: FAUX_WINDOW })),
        options.fauxRules ?? [],
      );
    const info = (id: string, provider?: ModelProvider): ModelInfo | undefined =>
      ids.has(id)
        ? {
            id,
            name: `Faux ${id}`,
            provider: provider ?? "faux",
            contextWindow: FAUX_WINDOW,
            reasoning: true,
            vision: true,
            cost: { input: 0, output: 0 },
            thinkingLevels: [...THINKING_LEVELS],
          }
        : undefined;
    return {
      models,
      provider: "faux",
      ref: (id) => ({ provider: "faux", modelId: id }),
      info,
      providerModels: (provider) =>
        provider === "openai-codex"
          ? codex.sorted().map(infoOf)
          : provider === "antigravity"
            ? antigravity.all().map(infoOf)
            : [],
      async refreshProvider() {},
      async resetProviderCatalog() {},
      async ensure(targets) {
        const before = ids.size;
        for (const t of targets) ids.add(normalizeTarget(t).model);
        if (ids.size !== before || before === 0) install();
        return [];
      },
    };
  }

  const base = openrouterProvider() as unknown as Provider;
  const extras = new Map<string, Model<Api>>();
  const capped = new WeakMap<Model<Api>, Model<Api>>();
  const cap = (m: Model<Api>) => {
    if (m.maxTokens <= MAX_OUTPUT_TOKENS) return m;
    if (!capped.has(m)) capped.set(m, { ...m, maxTokens: MAX_OUTPUT_TOKENS });
    return capped.get(m)!;
  };
  const allOpenRouter = () => [...base.getModels(), ...extras.values()].map(cap);
  models.setProvider({
    ...base,
    getModels: allOpenRouter,
    getAllModels: () => [...(base.getAllModels?.() ?? base.getModels()), ...extras.values()],
  } as Provider);
  models.setProvider(codex.provider);
  models.setProvider(antigravity.provider);

  const findOpenRouter = (id: string) => allOpenRouter().find((m) => m.id === id);

  return {
    models,
    provider: "openrouter",
    ref: (id, provider = DEFAULT_MODEL_PROVIDER) => ({ provider, modelId: id }),
    info: (id, provider = DEFAULT_MODEL_PROVIDER) => {
      const model =
        provider === "openai-codex"
          ? codex.find(id)
          : provider === "antigravity"
            ? antigravity.find(id)
            : findOpenRouter(id);
      return model ? infoOf(model) : undefined;
    },
    providerModels: (provider) =>
      provider === "openai-codex"
        ? codex.sorted().map(infoOf)
        : provider === "antigravity"
          ? antigravity.all().map(infoOf)
          : allOpenRouter().map(infoOf),
    async refreshProvider(provider, opts) {
      if (provider !== "antigravity") return;
      const res = await models.refresh({
        providers: ["antigravity"],
        allowNetwork: opts?.allowNetwork,
        force: opts?.force,
        signal: opts?.signal,
      });
      const error = res.errors.get("antigravity");
      if (error) {
        if (opts?.force) throw error;
        options.log.warn("models.refresh_failed", { provider, error: String(error) });
      }
    },
    async resetProviderCatalog(provider) {
      if (provider !== "antigravity") return;
      antigravity.resetCatalog();
      await options.modelsStore?.delete("antigravity");
    },
    async ensure(targets) {
      const normalized = targets.map(normalizeTarget);
      for (const t of normalized) {
        if (t.provider === "openai-codex") codex.ensureCustom(t.model);
      }
      const openrouterIds = [...new Set(normalized.filter((t) => t.provider === "openrouter").map((t) => t.model))];
      let missing = openrouterIds.filter((id) => !findOpenRouter(id));
      for (const force of [false, true]) {
        if (!missing.length) break;
        const live = await liveModels(options.cacheFile, options.log, force);
        for (const id of missing) {
          const entry = live.find((m) => m.id === id);
          if (entry) extras.set(id, cloneLive(base.getModels(), entry));
        }
        missing = missing.filter((id) => !findOpenRouter(id));
      }
      missing.push(...normalized.filter((t) => t.provider === "antigravity" && !antigravity.find(t.model)).map((t) => t.model));
      if (missing.length) options.log.warn("models.missing", { missing });
      return missing;
    },
  };
}
