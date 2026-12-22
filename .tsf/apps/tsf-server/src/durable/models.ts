// The model catalog: OpenRouter (OPENROUTER_API_KEY), OpenAI Codex (ChatGPT Plus/Pro OAuth) and Google Antigravity
// (pi-antigravity OAuth) run side by side in one pi-ai Models collection. pi-ai ships static lists, so newer OpenRouter
// models are built from OpenRouter's live model list (with optional per-row OpenRouter endpoint pinning via
// openrouterProvider), newer/custom OpenAI Codex models are cloned from their closest Codex sibling, and Antigravity
// models come from pi-antigravity (with live discovery once signed in).
// TSF_PROVIDER=faux swaps in a free scripted model under the same ids.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Api, CredentialStore, Model, ModelsStore } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createModels, createProvider, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ModelRef } from "@earendil-works/pi-durable";
import {
  DEFAULT_MODEL_PROVIDER,
  THINKING_LEVELS,
  type ModelProvider,
  type ProviderConfig,
  type ProviderTestResult,
  type RelayApi,
  type RelayStatus,
  type Thinking,
} from "@tsf/shared";
import { buildAntigravityCatalog } from "./antigravity.ts";
import { installScriptedFaux, type FauxRule } from "./faux.ts";
import type { LoggerLike } from "./log.ts";
import { probeChat, probeRelay, redactSecret } from "./relay-probe.ts";
import { readRelayCache, relayCacheFresh, relayModelsFor, writeRelayCache, type RelayModelSpec } from "./relay-models.ts";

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
  /** True when no built-in entry matched and no override filled the gap: the numbers are conservative defaults. */
  estimated?: boolean;
}

export type ModelTarget = string | { provider?: ModelProvider; model: string; openrouterProvider?: string };

/** One provider the factory knows about, built in or configured in settings.json. */
export interface ProviderDescriptor {
  id: ModelProvider;
  name: string;
  kind: "api_key" | "oauth";
  /** The environment variable an api-key provider reads; absent for OAuth providers. */
  keyEnv?: string;
  /** True for a relay configured in settings.json. */
  relay: boolean;
}

export interface RelayStatusInfo {
  status: RelayStatus;
  reason: string;
  /** When the probe ran, in ms since the epoch. */
  at: number;
}

export interface ModelCatalog {
  readonly models: MutableModels;
  readonly provider: "openrouter" | "faux";
  /** Every provider the factory knows: the built-in three, then the configured relays. */
  providers(): ProviderDescriptor[];
  /** Install the configured relays, replacing the previous set; a removed provider stops existing. */
  setRelayProviders(providers: readonly ProviderConfig[]): void;
  /** The last passive probe verdict for a relay provider. */
  relayStatus(id: ModelProvider): RelayStatusInfo | undefined;
  /** True when a relay's model cache is missing or older than a day, so its discovery should run in the background. */
  relayStale(id: ModelProvider): boolean;
  /** One token through a provider's chat route with the real key; also records the verdict as its status. */
  testProvider(id: ModelProvider, model?: string, options?: { signal?: AbortSignal }): Promise<ProviderTestResult | undefined>;
  /** A runtime 401/403 says the key is wrong now: record it until the next probe or a passing test. */
  markProviderUnauthorized(id: ModelProvider, reason: string): boolean;
  /** Notify the catalog that a provider's stored key in auth.json was saved or removed. */
  notifyProviderKeyChange(id: ModelProvider, storedKey?: string): void;
  ref(id: string, provider?: ModelProvider): ModelRef;
  info(id: string, provider?: ModelProvider): ModelInfo | undefined;
  /** The pi-ai model for a one-off call outside a conversation (tool summaries): catalog.models.completeSimple(model, ...). */
  model(id: string, provider?: ModelProvider): Model<Api> | undefined;
  /** Known models for a given provider (used by pickers). */
  providerModels(provider: ModelProvider): ModelInfo[];
  /** Refresh a dynamic provider's catalog (e.g. antigravity live model discovery). */
  refreshProvider(
    provider: ModelProvider,
    options?: { allowNetwork?: boolean; force?: boolean; signal?: AbortSignal },
  ): Promise<void>;
  /** Clear a dynamic provider's cached catalog and restore bootstrap defaults. */
  resetProviderCatalog(provider: ModelProvider): Promise<void>;
  /** Register known targets, pin OpenRouter endpoints where requested, and report ids missing from their provider catalog. */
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
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    template: "gpt-6-astra",
    contextWindow: 272_000,
    cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  },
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
  "gpt-6.3-astra",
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

function infoOf(model: Model<Api>, options?: { estimated?: boolean }): ModelInfo {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    contextWindow: model.contextWindow,
    reasoning: model.reasoning,
    vision: model.input.includes("image"),
    cost: { input: model.cost.input, output: model.cost.output },
    thinkingLevels: thinkingLevels(model),
    estimated: !!options?.estimated,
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

function normalizeTarget(target: ModelTarget): { provider: ModelProvider; model: string; openrouterProvider?: string } {
  if (typeof target === "string") return { provider: DEFAULT_MODEL_PROVIDER, model: target };
  const provider = target.provider ?? DEFAULT_MODEL_PROVIDER;
  return {
    provider,
    model: target.model,
    ...(provider === "openrouter" && target.openrouterProvider ? { openrouterProvider: target.openrouterProvider } : {}),
  };
}

async function liveModels(cacheFile: string, log: LoggerLike, force = false): Promise<LiveModel[]> {
  let cached: { fetchedAt: number; data: LiveModel[] } | undefined;
  try {
    if (existsSync(cacheFile)) cached = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {}
  if (process.env.PI_OFFLINE !== undefined) return cached?.data ?? [];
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

export interface RelayOptions {
  /** Where each relay's model discovery is cached: `<id>.json`, a day's worth. */
  cacheDir: string;
  /** The relays settings.json configures. */
  providers?: readonly ProviderConfig[];
  /** Where keys come from; defaults to process.env, which loadEnv fills from .env. */
  env?: NodeJS.ProcessEnv;
  /** For tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const relayApiImpl = (api: RelayApi) =>
  api === "openai-responses"
    ? openAIResponsesApi()
    : api === "anthropic-messages"
      ? anthropicMessagesApi()
      : api === "google-generative-ai"
        ? googleGenerativeAIApi()
        : openAICompletionsApi();

export function createModelCatalog(options: {
  provider: "openrouter" | "faux";
  /** Where OpenRouter's live list is cached. */
  cacheFile: string;
  credentials?: CredentialStore;
  modelsStore?: ModelsStore;
  fauxRules?: readonly FauxRule[];
  log: LoggerLike;
  /** Relay providers from settings.json `providers`. */
  relay?: RelayOptions;
}): ModelCatalog {
  const models = createModels({ credentials: options.credentials, modelsStore: options.modelsStore });
  const codex = buildCodexCatalog();
  const antigravity = buildAntigravityCatalog();

  const relayOption = options.relay;
  const relayEnv = relayOption?.env ?? process.env;
  const relays = new Map<string, ProviderConfig>();
  const relaySpecs = new Map<string, RelayModelSpec[]>();
  /** The last verdict per provider: from the cache at boot, a probe, a test, or a runtime 401. */
  const statuses = new Map<string, RelayStatusInfo>();
  /** Active refresh probes per relay id, so concurrent refreshes coalesce and never race. */
  const inFlight = new Map<string, { config: ProviderConfig; promise: Promise<void> }>();
  /** Stored keys seen for each provider (for synchronous redaction and stale-cache checks; never logged or returned). */
  const storedSecrets = new Map<string, string>();

  /** The one built-in provider with a plain API key: it can be tested like a relay, but discovery stays OpenRouter's. */
  const OPENROUTER_TEST: Pick<ProviderConfig, "baseUrl" | "api" | "apiKeyEnv"> = {
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    apiKeyEnv: "OPENROUTER_API_KEY",
  };

  const testConfig = (id: ModelProvider): Pick<ProviderConfig, "baseUrl" | "api" | "apiKeyEnv"> | undefined =>
    id === DEFAULT_MODEL_PROVIDER ? OPENROUTER_TEST : relays.get(id);

  const envKeyFor = (config: Pick<ProviderConfig, "apiKeyEnv">): string | undefined =>
    config.apiKeyEnv ? relayEnv[config.apiKeyEnv]?.trim() || undefined : undefined;

  /** Match runtime key selection: OpenRouter prefers the member credential, relays prefer their named variable. */
  const resolveApiKey = async (id: ModelProvider, config: Pick<ProviderConfig, "apiKeyEnv">): Promise<string | undefined> => {
    const envKey = envKeyFor(config);
    if (envKey && id !== DEFAULT_MODEL_PROVIDER) return envKey;
    const cred = await options.credentials?.read(id).catch(() => undefined);
    const stored = cred?.type === "api_key" && typeof cred.key === "string" ? cred.key.trim() : "";
    if (stored) {
      storedSecrets.set(id, stored);
      return stored;
    }
    storedSecrets.delete(id);
    return envKey;
  };

  const secretsFor = (id: ModelProvider, config: Pick<ProviderConfig, "apiKeyEnv">): (string | undefined)[] => [
    envKeyFor(config),
    storedSecrets.get(id),
  ];

  const matchingCache = (config: ProviderConfig) => {
    if (!relayOption) return undefined;
    const cache = readRelayCache(relayOption.cacheDir, config.id);
    if (!cache) return undefined;
    if (cache.baseUrl && cache.baseUrl !== config.baseUrl) return undefined;
    if (cache.api && cache.api !== config.api) return undefined;
    return cache;
  };

  const relayProviderFor = (config: ProviderConfig, specs: readonly RelayModelSpec[]): Provider =>
    createProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      auth: {
        apiKey: {
          name: `${config.name} API key`,
          resolve: async ({ credential, signal }) => {
            signal.throwIfAborted();
            const envKey = envKeyFor(config);
            if (envKey) return { auth: { apiKey: envKey }, source: config.apiKeyEnv! };
            const stored = credential?.type === "api_key" && typeof credential.key === "string" ? credential.key.trim() : "";
            if (stored) {
              storedSecrets.set(config.id, stored);
              return { auth: { apiKey: stored }, env: credential?.env, source: "auth.json" };
            }
            storedSecrets.delete(config.id);
            return undefined;
          },
        },
      },
      models: specs.map((s) => s.model),
      api: relayApiImpl(config.api) as Parameters<typeof createProvider>[0]["api"],
    }) as Provider;

  /** A relay's discovered ids: its own overrides first, then what discovery cached. Declaration-only providers never adopt
   * the relay's own list. */
  const relayIds = (config: ProviderConfig, cache: ReturnType<typeof readRelayCache>): string[] => [
    ...new Set([...(config.models ?? []).map((m) => m.id), ...(config.discoverModels === false ? [] : (cache?.models ?? []))]),
  ];

  const installRelay = (config: ProviderConfig) => {
    const cache = matchingCache(config);
    const specs = relayModelsFor(config, relayIds(config, cache));
    relaySpecs.set(config.id, specs);
    relays.set(config.id, config);
    if (cache) statuses.set(config.id, { status: cache.status, reason: cache.reason, at: cache.fetchedAt });
    else statuses.delete(config.id);
    if (options.provider !== "faux") models.setProvider(relayProviderFor(config, specs));
  };
  for (const config of relayOption?.providers ?? []) installRelay(config);

  const setRelayProviders = (list: readonly ProviderConfig[]) => {
    const next = new Map(list.map((p) => [p.id, p]));
    for (const id of [...relays.keys()]) {
      if (next.has(id)) continue;
      relays.delete(id);
      relaySpecs.delete(id);
      statuses.delete(id);
      inFlight.delete(id);
      storedSecrets.delete(id);
      if (options.provider !== "faux") models.deleteProvider(id);
    }
    for (const [id, config] of next) {
      const current = relays.get(id);
      if (!current || JSON.stringify(current) !== JSON.stringify(config)) {
        const endpointChanged =
          !!current && (current.baseUrl !== config.baseUrl || current.api !== config.api || current.apiKeyEnv !== config.apiKeyEnv);
        if (endpointChanged) inFlight.delete(id);
        installRelay(config);
        if (endpointChanged) statuses.delete(id);
      }
    }
  };

  const descriptors = (): ProviderDescriptor[] => [
    { id: "openrouter", name: "OpenRouter", kind: "api_key", keyEnv: "OPENROUTER_API_KEY", relay: false },
    { id: "openai-codex", name: "OpenAI Codex", kind: "oauth", relay: false },
    { id: "antigravity", name: "Google Antigravity", kind: "oauth", relay: false },
    ...[...relays.values()].map((config) => ({
      id: config.id,
      name: config.name,
      kind: "api_key" as const,
      ...(config.apiKeyEnv ? { keyEnv: config.apiKeyEnv } : {}),
      relay: true,
    })),
  ];
  const relayStatus = (id: ModelProvider): RelayStatusInfo | undefined => statuses.get(id);
  const relayStale = (id: ModelProvider): boolean => {
    const config = relays.get(id);
    if (!config || !relayOption) return false;
    if (!statuses.has(id)) return true;
    const cache = matchingCache(config);
    if (!cache) return true;
    if (cache.status === "unreachable") return true;
    if (cache.status === "unauthorized" && (!!envKeyFor(config) || storedSecrets.has(id))) return true;
    if (config.discoverModels === false) return false;
    return !relayCacheFresh(cache);
  };

  /** Probe a relay and reload its models. A manual refresh always fetches; a refused key keeps the models already known. */
  const refreshRelay = async (id: ModelProvider, opts?: { signal?: AbortSignal }) => {
    const config = relays.get(id);
    if (!config || !relayOption) return;
    const active = inFlight.get(id);
    if (active && active.config === config && !opts?.signal?.aborted) {
      await active.promise;
      return;
    }
    const run = (async () => {
      const apiKey = await resolveApiKey(id, config);
      const result = await probeRelay({
        baseUrl: config.baseUrl,
        api: config.api,
        apiKey,
        fetch: relayOption.fetch,
        timeoutMs: relayOption.timeoutMs,
        signal: opts?.signal,
      });
      if (opts?.signal?.aborted || relays.get(id) !== config) return;
      const safeReason = redactSecret(result.reason, secretsFor(id, config));
      const at = Date.now();
      statuses.set(id, { status: result.status, reason: safeReason, at });
      const discovering = config.discoverModels !== false;
      const discovered = discovering ? (result.status === "ok" ? result.models : (matchingCache(config)?.models ?? [])) : [];
      const specs = relayModelsFor(config, [...(config.models ?? []).map((m) => m.id), ...discovered]);
      relaySpecs.set(id, specs);
      if (options.provider !== "faux") models.setProvider(relayProviderFor(config, specs));
      try {
        writeRelayCache(relayOption.cacheDir, id, {
          fetchedAt: at,
          status: result.status,
          reason: safeReason,
          models: discovered,
          baseUrl: config.baseUrl,
          api: config.api,
        });
      } catch (error) {
        options.log.warn("models.relay_cache_failed", { provider: id, error: redactSecret(String(error), secretsFor(id, config)) });
      }
    })();
    inFlight.set(id, { config, promise: run });
    try {
      await run;
    } finally {
      if (inFlight.get(id)?.promise === run) inFlight.delete(id);
    }
  };

  const testProvider = async (id: ModelProvider, model?: string, opts?: { signal?: AbortSignal }): Promise<ProviderTestResult | undefined> => {
    const config = testConfig(id);
    if (!config) return undefined;
    const apiKey = await resolveApiKey(id, config);
    const result = await probeChat({
      baseUrl: config.baseUrl,
      api: config.api,
      apiKey,
      model,
      fetch: relayOption?.fetch,
      timeoutMs: relayOption?.timeoutMs,
      signal: opts?.signal,
    });
    const safeReason = redactSecret(result.reason, secretsFor(id, config));
    if (!opts?.signal?.aborted && (id === DEFAULT_MODEL_PROVIDER || relays.get(id) === config)) {
      statuses.set(id, { status: result.status, reason: safeReason, at: Date.now() });
    }
    return { id, ok: result.status === "ok", status: result.status, reason: safeReason, ...(result.model ? { model: result.model } : {}) };
  };

  const markProviderUnauthorized = (id: ModelProvider, reason: string): boolean => {
    const config = testConfig(id);
    if (!config) return false;
    const safeReason = redactSecret(reason, secretsFor(id, config));
    statuses.set(id, { status: "unauthorized", reason: safeReason, at: Date.now() });
    return true;
  };

  const notifyProviderKeyChange = (id: ModelProvider, storedKey?: string): void => {
    const trimmed = storedKey?.trim();
    if (trimmed) storedSecrets.set(id, trimmed);
    else storedSecrets.delete(id);
    // Cancel any in-flight refresh coalescing so the next probe uses the updated key immediately.
    inFlight.delete(id);
    if (statuses.get(id)?.status === "unauthorized") statuses.delete(id);
  };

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
      providers: descriptors,
      relayStatus,
      relayStale,
      setRelayProviders,
      testProvider,
      markProviderUnauthorized,
      notifyProviderKeyChange,
      ref: (id) => ({ provider: "faux", modelId: id }),
      info,
      model: (id) => (ids.has(id) ? models.getModel("faux", id) : undefined),
      providerModels: (provider) =>
        provider === "openai-codex"
          ? codex.sorted().map((m) => infoOf(m))
          : provider === "antigravity"
            ? antigravity.all().map((m) => infoOf(m))
            : (relaySpecs.get(provider) ?? []).map((s) => infoOf(s.model, { estimated: s.estimated })),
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
  // A stack row's openrouterProvider pins one OpenRouter endpoint: pi-ai sends compat.openRouterRouting.
  const routes = new Map<string, string>();
  const routed = new Map<string, Model<Api>>();
  const route = (m: Model<Api>) => {
    const tag = routes.get(m.id);
    if (!tag) return m;
    const key = `${m.id}@${tag}`;
    if (!routed.has(key))
      routed.set(key, { ...m, compat: { ...(m.compat ?? {}), openRouterRouting: { order: [tag], allow_fallbacks: false } } } as Model<Api>);
    return routed.get(key)!;
  };
  const allOpenRouter = () => [...base.getModels(), ...extras.values()].map(cap).map(route);
  models.setProvider({
    ...base,
    getModels: allOpenRouter,
    getAllModels: () => [...(base.getAllModels?.() ?? base.getModels()), ...extras.values()],
  } as Provider);
  models.setProvider(codex.provider);
  models.setProvider(antigravity.provider);

  const findOpenRouter = (id: string) => allOpenRouter().find((m) => m.id === id);
  const relayFind = (id: string, provider: ModelProvider) => relaySpecs.get(provider)?.find((s) => s.model.id === id)?.model;
  const find = (id: string, provider: ModelProvider = DEFAULT_MODEL_PROVIDER) =>
    provider === "openai-codex"
      ? codex.find(id)
      : provider === "antigravity"
        ? antigravity.find(id)
        : provider === DEFAULT_MODEL_PROVIDER
          ? findOpenRouter(id)
          : relayFind(id, provider);

  return {
    models,
    provider: "openrouter",
    providers: descriptors,
    relayStatus,
    relayStale,
    setRelayProviders,
    testProvider,
    markProviderUnauthorized,
    notifyProviderKeyChange,
    ref: (id, provider = DEFAULT_MODEL_PROVIDER) => ({ provider, modelId: id }),
    model: (id, provider = DEFAULT_MODEL_PROVIDER) => find(id, provider),
    info: (id, provider = DEFAULT_MODEL_PROVIDER) => {
      const spec = relaySpecs.get(provider)?.find((s) => s.model.id === id);
      if (spec) return infoOf(spec.model, { estimated: spec.estimated });
      const m = find(id, provider);
      return m ? infoOf(m) : undefined;
    },
    providerModels: (provider) =>
      provider === "openai-codex"
        ? codex.sorted().map((m) => infoOf(m))
        : provider === "antigravity"
          ? antigravity.all().map((m) => infoOf(m))
          : provider === DEFAULT_MODEL_PROVIDER
            ? allOpenRouter().map((m) => infoOf(m))
            : (relaySpecs.get(provider) ?? []).map((s) => infoOf(s.model, { estimated: s.estimated })),
    async refreshProvider(provider, opts) {
      if (relaySpecs.has(provider)) {
        await refreshRelay(provider, { signal: opts?.signal });
        return;
      }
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
      routes.clear();
      routed.clear();
      for (const t of normalized) {
        if (t.provider === "openai-codex") codex.ensureCustom(t.model);
        else if (t.provider === "openrouter" && t.openrouterProvider) routes.set(t.model, t.openrouterProvider);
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
      missing.push(...normalized.filter((t) => relaySpecs.has(t.provider) && !relayFind(t.model, t.provider)).map((t) => t.model));
      if (missing.length) options.log.warn("models.missing", { missing });
      return missing;
    },
  };
}
