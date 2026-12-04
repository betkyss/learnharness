// The model catalog. Every model runs through OpenRouter on OPENROUTER_API_KEY. pi-ai ships a static OpenRouter list,
// so a stack model newer than that list is built from OpenRouter's live model list by cloning its closest sibling.
// TSF_PROVIDER=faux swaps in a free scripted model under the same ids.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createModels, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ModelRef } from "@earendil-works/pi-durable";
import { THINKING_LEVELS, type Thinking } from "@tsf/shared";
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

export interface ModelCatalog {
  readonly models: MutableModels;
  readonly provider: "openrouter" | "faux";
  ref(id: string): ModelRef;
  info(id: string): ModelInfo | undefined;
  /** Make every id resolvable. Returns the ids the provider doesn't offer. */
  ensure(ids: readonly string[]): Promise<string[]>;
}

const FAUX_WINDOW = 1_000_000;
/** pi-ai asks for a model's whole output limit on every call, and OpenRouter holds credit for all of it up front: a limit
 * near 1M tokens fails a capped key before any work. Every model asks for at most 64K. */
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
  fauxRules?: readonly FauxRule[];
  log: LoggerLike;
}): ModelCatalog {
  const models = createModels();
  if (options.provider === "faux") {
    const ids = new Set<string>();
    const install = () =>
      installScriptedFaux(
        models,
        [...ids].map((id) => ({ id, name: id, contextWindow: FAUX_WINDOW })),
        options.fauxRules ?? [],
      );
    const info = (id: string): ModelInfo | undefined =>
      ids.has(id)
        ? {
            id,
            name: `Faux ${id}`,
            provider: "faux",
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
      async ensure(list) {
        const before = ids.size;
        for (const id of list) ids.add(id);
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
  const all = () => [...base.getModels(), ...extras.values()].map(cap);
  models.setProvider({
    ...base,
    getModels: all,
    getAllModels: () => [...(base.getAllModels?.() ?? base.getModels()), ...extras.values()],
  } as Provider);
  const find = (id: string) => all().find((m) => m.id === id);
  return {
    models,
    provider: "openrouter",
    ref: (id) => ({ provider: "openrouter", modelId: id }),
    info: (id) => {
      const model = find(id);
      return model ? infoOf(model) : undefined;
    },
    async ensure(list) {
      let missing = list.filter((id) => !find(id));
      if (!missing.length) return [];
      for (const force of [false, true]) {
        const live = await liveModels(options.cacheFile, options.log, force);
        for (const id of missing) {
          const entry = live.find((m) => m.id === id);
          if (entry) extras.set(id, cloneLive(base.getModels(), entry));
        }
        missing = missing.filter((id) => !find(id));
        if (!missing.length) break;
      }
      if (missing.length) options.log.warn("models.missing", { missing });
      return missing;
    },
  };
}
