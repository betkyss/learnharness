// Model metadata for relay providers. pi-ai's built-in catalog knows the window, output limit, price and thinking map
// of the models OpenAI, Anthropic and Google publish; a relay lists ids, so each id is matched against that catalog in
// widening steps: exactly, without its vendor prefix, with dots and dashes swapped and date or -latest suffixes
// dropped, and finally the engineer's own override in settings.json. A model nothing matches is shown anyway, marked
// estimated, with conservative numbers and no thinking promise.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { RELAY_STATUSES, type ProviderConfig, type ProviderModelOverride, type RelayApi, type RelayStatus } from "@tsf/shared";

/** A day of model discovery, like OpenRouter's list. */
export const RELAY_CACHE_TTL_MS = 24 * 3600_000;

export const ESTIMATED_CONTEXT_WINDOW = 128_000;
export const ESTIMATED_MAX_TOKENS = 16_384;

/** What an unknown OpenAI-compatible proxy gets: no strict schemas, the older token field, reasoning and usage on. */
export const RELAY_COMPAT_DEFAULTS = {
  supportsStrictMode: false,
  maxTokensField: "max_tokens",
  supportsReasoningEffort: true,
  supportsUsageInStreaming: true,
} as const;

export interface RelayCache {
  fetchedAt: number;
  status: RelayStatus;
  reason: string;
  models: string[];
  baseUrl?: string;
  api?: RelayApi;
}

export interface RelayModelSpec {
  model: Model<Api>;
  /** True when no built-in entry matched and no override filled the gap: the numbers are the conservative defaults. */
  estimated: boolean;
}

const SAFE_PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function relayCacheFile(dir: string, id: string): string {
  if (!SAFE_PROVIDER_ID.test(id)) throw new Error(`Invalid relay cache id "${id}".`);
  const base = resolve(dir);
  const file = resolve(base, `${id}.json`);
  if (!file.startsWith(base + sep)) throw new Error(`Relay cache path escapes cache directory for "${id}".`);
  return file;
}

export function readRelayCache(dir: string, id: string): RelayCache | undefined {
  const file = relayCacheFile(dir, id);
  try {
    if (!existsSync(file)) return undefined;
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<RelayCache> | null;
    if (!raw || typeof raw !== "object" || typeof raw.fetchedAt !== "number" || !Number.isFinite(raw.fetchedAt) || !Array.isArray(raw.models))
      return undefined;
    const status = raw.status === undefined ? "ok" : (RELAY_STATUSES as readonly string[]).includes(raw.status) ? raw.status : undefined;
    if (!status) return undefined;
    return {
      fetchedAt: raw.fetchedAt,
      status: status as RelayStatus,
      reason: typeof raw.reason === "string" ? raw.reason : "",
      models: raw.models.filter((m): m is string => typeof m === "string"),
      ...(typeof raw.baseUrl === "string" ? { baseUrl: raw.baseUrl } : {}),
      ...(typeof raw.api === "string" ? { api: raw.api as RelayApi } : {}),
    };
  } catch {
    return undefined;
  }
}

export function writeRelayCache(dir: string, id: string, cache: RelayCache): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = relayCacheFile(dir, id);
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(cache, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export const relayCacheFresh = (cache: RelayCache | undefined, now = Date.now()): boolean =>
  !!cache && now - cache.fetchedAt >= 0 && now - cache.fetchedAt < RELAY_CACHE_TTL_MS;

const stripVendor = (id: string): string => {
  const lower = id.trim().toLowerCase();
  const slash = lower.lastIndexOf("/");
  return slash >= 0 ? lower.slice(slash + 1) : lower;
};

/** The matching key for an id: lowercase, no vendor prefix, no date or channel suffix, dots read as dashes. */
export function normalizeModelId(id: string): string {
  let key = stripVendor(id);
  key = key.replace(/@\d{4}-\d{2}-\d{2}$/, "");
  key = key.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  key = key.replace(/-\d{8}$/, "");
  key = key.replace(/[.:@](free|nitro|extended|thinking|latest|preview|beta|alpha)$/, "");
  key = key.replace(/-(latest|preview|beta|alpha)$/, "");
  key = key.replace(/\./g, "-");
  return key.replace(/-+/g, "-").replace(/^-|-$/g, "");
}

const PREFERRED_PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "deepseek",
  "xai",
  "mistral",
  "moonshotai",
  "zai",
  "minimax",
  "openrouter",
];

const MODEL_ALIASES: Record<string, string> = {
  "chatgpt-4o-latest": "gpt-4o",
  "chatgpt-4o": "gpt-4o",
  "deepseek-reasoner": "deepseek-r1",
};

interface BuiltinIndex {
  exact: Map<string, Model<Api>>;
  normalized: Map<string, Model<Api>>;
}

let index: BuiltinIndex | undefined;

/** Every built-in chat model, indexed in two maps (exact id and normalized key) with first-party providers first. */
function builtinIndex(): BuiltinIndex {
  if (index) return index;
  const exact = new Map<string, Model<Api>>();
  const normalized = new Map<string, Model<Api>>();
  const rank = (p: string) => {
    const i = PREFERRED_PROVIDERS.indexOf(p);
    return i >= 0 ? i : PREFERRED_PROVIDERS.length;
  };
  const ordered = [...getBuiltinProviders()].sort((a, b) => rank(a) - rank(b));
  for (const provider of ordered) {
    for (const model of getBuiltinModels(provider)) {
      const entry = model as Model<Api>;
      if (!exact.has(model.id)) exact.set(model.id, entry);
      const lower = model.id.toLowerCase();
      if (!exact.has(lower)) exact.set(lower, entry);
      const key = normalizeModelId(model.id);
      if (!normalized.has(key)) normalized.set(key, entry);
    }
  }
  index = { exact, normalized };
  return index;
}

function aliasCandidates(normalized: string): string[] {
  const out: string[] = [];
  const direct = MODEL_ALIASES[normalized];
  if (direct) out.push(direct);
  // Relays sometimes list claude-4-5-sonnet instead of claude-sonnet-4-5.
  const swapped = /^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku)(.*)$/.exec(normalized);
  if (swapped) out.push(`claude-${swapped[2]}-${swapped[1]}${swapped[3]}`);
  // Relays sometimes append -thinking or -extended with a hyphen (e.g. claude-sonnet-4-5-thinking).
  const strippedChannel = normalized.replace(/-(thinking|extended)$/, "");
  if (strippedChannel !== normalized) {
    out.push(strippedChannel);
    const swappedChannel = /^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku)(.*)$/.exec(strippedChannel);
    if (swappedChannel) out.push(`claude-${swappedChannel[2]}-${swappedChannel[1]}${swappedChannel[3]}`);
  }
  return out;
}

/** The built-in model an id stands for, or undefined when none is close enough. */
export function matchBuiltinModel(id: string): Model<Api> | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  const idx = builtinIndex();
  const lower = trimmed.toLowerCase();
  // Tier 1: exact id
  const exactHit = idx.exact.get(trimmed) ?? idx.exact.get(lower);
  if (exactHit) return exactHit;
  // Tier 2: strip vendor prefix against exact built-in ids
  const bare = stripVendor(lower);
  if (bare !== lower) {
    const strippedHit = idx.exact.get(bare);
    if (strippedHit) return strippedHit;
  }
  // Tier 3: normalize dots/dashes, date suffixes and channel tags
  const norm = normalizeModelId(trimmed);
  const normHit = idx.normalized.get(norm);
  if (normHit) return normHit;
  // Tier 4: aliases
  for (const alias of aliasCandidates(norm)) {
    const hit = idx.exact.get(alias) ?? idx.normalized.get(alias);
    if (hit) return hit;
  }
  return undefined;
}

function hasOverrideMetadata(override: ProviderModelOverride | undefined): boolean {
  if (!override) return false;
  return (
    override.contextWindow !== undefined ||
    override.maxTokens !== undefined ||
    override.cost !== undefined ||
    override.reasoning !== undefined ||
    override.input !== undefined ||
    override.thinkingLevelMap !== undefined
  );
}

function buildModel(config: ProviderConfig, id: string, override: ProviderModelOverride | undefined): RelayModelSpec {
  const builtin = matchBuiltinModel(id);
  const model: Model<Api> = builtin
    ? ({
        id,
        name: builtin.name,
        api: config.api,
        provider: config.id,
        baseUrl: config.baseUrl,
        input: [...builtin.input],
        cost: { ...builtin.cost },
        contextWindow: builtin.contextWindow,
        maxTokens: builtin.maxTokens,
        reasoning: builtin.reasoning,
        ...(builtin.thinkingLevelMap ? { thinkingLevelMap: { ...builtin.thinkingLevelMap } } : {}),
      } as Model<Api>)
    : ({
        id,
        name: id,
        api: config.api,
        provider: config.id,
        baseUrl: config.baseUrl,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: ESTIMATED_CONTEXT_WINDOW,
        maxTokens: ESTIMATED_MAX_TOKENS,
        reasoning: false,
      } as Model<Api>);

  if (override) {
    if (override.contextWindow !== undefined) model.contextWindow = override.contextWindow;
    if (override.maxTokens !== undefined) model.maxTokens = override.maxTokens;
    if (override.cost) {
      model.cost = {
        input: override.cost.input,
        output: override.cost.output,
        cacheRead: override.cost.cacheRead ?? 0,
        cacheWrite: override.cost.cacheWrite ?? 0,
      };
    }
    if (override.reasoning !== undefined) model.reasoning = override.reasoning;
    if (override.input) model.input = [...override.input];
    if (override.thinkingLevelMap) model.thinkingLevelMap = { ...override.thinkingLevelMap };
  }

  if (model.maxTokens > model.contextWindow) model.maxTokens = model.contextWindow;

  const extraCompat = config.compat
    ? Object.fromEntries(Object.entries(config.compat).filter(([, v]) => v !== undefined))
    : {};
  // OpenAI-compatible proxies get the conservative wire defaults; native APIs (Anthropic, Responses, Google) keep their
  // matched built-in compat flags (such as forceAdaptiveThinking on newer Claude models) so requests match the protocol.
  const baseCompat =
    config.api === "openai-completions"
      ? RELAY_COMPAT_DEFAULTS
      : builtin?.api === config.api && builtin.compat
        ? { ...(builtin.compat as Record<string, unknown>) }
        : {};
  model.compat = { ...baseCompat, ...extraCompat } as Model<Api>["compat"];
  return { model, estimated: !builtin && !hasOverrideMetadata(override) };
}

/** The pi-ai models a relay provider lists, metadata borrowed from the built-in catalog where it can be. */
export function relayModelsFor(config: ProviderConfig, ids: readonly string[]): RelayModelSpec[] {
  const overrides = new Map((config.models ?? []).map((m) => [m.id, m]));
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  return unique.map((id) => buildModel(config, id, overrides.get(id)));
}

/** The ids a relay knows about before any network call: its own overrides, then whatever discovery cached. */
export function relayCachedIds(config: ProviderConfig, cacheDir: string): string[] {
  const cache = readRelayCache(cacheDir, config.id);
  return [...new Set([...(config.models ?? []).map((m) => m.id), ...(cache?.models ?? [])])];
}
