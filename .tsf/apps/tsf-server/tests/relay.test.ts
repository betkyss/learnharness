// Relay providers: settings entries, the passive probe, model discovery and metadata, and the catalog registration.
// Free and offline: every request goes through a fake fetch, no key is sent anywhere and no money is spent.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ProviderConfig, RelayStatus } from "@tsf/shared";
import {
  RELAY_CACHE_TTL_MS,
  matchBuiltinModel,
  probeChat,
  probeRelay,
  readRelayCache,
  relayCacheFile,
  relayCacheFresh,
  relayModelsFor,
  writeRelayCache,
} from "#durable";
import { DEFAULT_SETTINGS, applyPatch, normalize } from "../src/factory/settings.ts";
import { AuthService } from "../src/factory/auth.ts";
import { Bus } from "../src/factory/bus.ts";
import { FileCredentialStore, createModelCatalog, silentLogger } from "#durable";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "tsf-relay-"));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const CODEKEY: ProviderConfig = {
  id: "codekey",
  name: "Code Key",
  api: "openai-completions",
  baseUrl: "https://codekey.ai/v1",
  apiKeyEnv: "CODEKEY_API_KEY",
};

const providerError = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected the provider entry to be refused");
};

// ---------------------------------------------------------------- settings

test("providers is optional: old settings load, and one bad entry does not take the good ones with it", () => {
  const legacyWarnings: string[] = [];
  const legacy = normalize({ models: { stack: DEFAULT_SETTINGS.models.stack } }, (m) => legacyWarnings.push(m));
  assert.deepEqual(legacy.providers, [], "settings written before providers existed stay valid");
  assert.deepEqual(legacyWarnings, []);

  const warnings: string[] = [];
  const loaded = normalize(
    { providers: [CODEKEY, { ...CODEKEY, id: "Bad Id" }, { ...CODEKEY, name: "Second Code Key" }, { ...CODEKEY, id: "grpc-provider", api: "grpc" }] },
    (m) => warnings.push(m),
  );
  assert.deepEqual(loaded.providers.map((p) => p.id), ["codekey"], "the valid one is kept, the invalid and the duplicate are not");
  assert.match(warnings.join("\n"), /Bad Id/);
  assert.match(warnings.join("\n"), /codekey/);
  assert.match(warnings.join("\n"), /grpc/);
});

test("every provider field is checked, and each message names the provider", () => {
  const message = (change: Record<string, unknown>) =>
    providerError(() => applyPatch(DEFAULT_SETTINGS, { providers: [{ ...CODEKEY, ...change } as ProviderConfig] }));

  assert.match(message({ id: "OpenRouter" }), /Provider "OpenRouter": id/);
  assert.match(message({ id: "openrouter" }), /Provider "openrouter": .*built-in/);
  assert.match(message({ name: "" }), /Provider "codekey": name/);
  assert.match(message({ api: "grpc" }), /Provider "codekey": api must be one of: openai-completions, openai-responses, anthropic-messages, google-generative-ai/);
  assert.match(message({ baseUrl: "ftp://codekey.ai" }), /Provider "codekey": baseUrl/);
  assert.match(message({ apiKeyEnv: "1BAD" }), /Provider "codekey": apiKeyEnv/);
  assert.match(message({ discoverModels: "yes" }), /Provider "codekey": discoverModels/);
  assert.match(message({ compat: [] }), /Provider "codekey": compat/);
  assert.match(message({ models: [{ contextWindow: 1 }] }), /Provider "codekey": models\[0\]/);
  assert.match(
    providerError(() =>
      applyPatch(DEFAULT_SETTINGS, { providers: [CODEKEY, { ...CODEKEY, name: "Other" }] }),
    ),
    /Provider "codekey" is listed twice/,
  );

  const kept = applyPatch(DEFAULT_SETTINGS, { providers: [{ ...CODEKEY, models: [{ id: "m", contextWindow: 128000, maxTokens: 4096, reasoning: true, input: ["text"] }] }] });
  assert.deepEqual(kept.providers[0].models, [{ id: "m", contextWindow: 128000, maxTokens: 4096, reasoning: true, input: ["text"] }]);
});

test("a stack row may name a configured provider; unknown and non-chat ones are refused", () => {
  const withProvider = applyPatch(DEFAULT_SETTINGS, { providers: [CODEKEY] });
  const stack = withProvider.models.stack.map((row) =>
    row.grade === "C" ? { ...row, provider: "codekey", model: "claude-sonnet-4-5" } : row,
  );
  const next = applyPatch(withProvider, { models: { stack } });
  assert.equal(next.models.stack.find((r) => r.grade === "C")?.provider, "codekey");

  assert.match(
    providerError(() =>
      applyPatch(withProvider, { models: { stack: stack.map((r) => (r.grade === "C" ? { ...r, provider: "nope" } : r)) } }),
    ),
    /Grade C provider "nope" is not configured/,
  );

  assert.match(
    providerError(() =>
      applyPatch(
        withProvider,
        { models: { stack } },
        { providerProblem: (id) => (id === "codekey" ? "it answered with an HTML page instead of a model list" : undefined) },
      ),
    ),
    /Grade C provider "codekey" is not a chat relay: it answered with an HTML page/,
  );
});

// ---------------------------------------------------------------- metadata

test("relay models borrow built-in metadata: exact, vendor prefix, dots, dates and -latest", () => {
  assert.equal(matchBuiltinModel("claude-sonnet-4-5")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("anthropic/claude-sonnet-4-5")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("claude-sonnet-4.5")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("claude-sonnet-4-5-20301231")?.id, "claude-sonnet-4-5", "an unknown date suffix is stripped");
  assert.equal(matchBuiltinModel("claude-sonnet-4-5-latest")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("anthropic/claude-sonnet-4.5@latest")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("gpt-4o:free")?.id, "gpt-4o");
  assert.equal(matchBuiltinModel("no-such-model-xyz"), undefined);
});

test("a known model copies pi-ai's numbers exactly; an unknown one is estimated and shown anyway", () => {
  const [known] = relayModelsFor(CODEKEY, ["anthropic/claude-sonnet-4-5"]);
  assert.equal(known.estimated, false);
  assert.equal(known.model.id, "anthropic/claude-sonnet-4-5", "the id stays as the relay lists it");
  assert.equal(known.model.contextWindow, 200_000);
  assert.equal(known.model.maxTokens, 64_000);
  assert.deepEqual(known.model.cost, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, "exact USD per million, unrelabelled");
  assert.deepEqual(known.model.input, ["text", "image"]);
  assert.equal(known.model.reasoning, true);
  assert.equal(known.model.provider, "codekey");
  assert.equal(known.model.baseUrl, "https://codekey.ai/v1");

  const [unknown] = relayModelsFor(CODEKEY, ["brand-new-model"]);
  assert.equal(unknown.estimated, true);
  assert.equal(unknown.model.contextWindow, 128_000);
  assert.equal(unknown.model.maxTokens, 16_384);
  assert.deepEqual(unknown.model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(unknown.model.reasoning, false);
  assert.deepEqual(unknown.model.input, ["text"]);
  assert.equal(unknown.model.thinkingLevelMap, undefined, "no thinking promise for an unknown model");

  const overridden: ProviderConfig = {
    ...CODEKEY,
    models: [{ id: "brand-new-model", contextWindow: 32_000, maxTokens: 4_096, reasoning: true, cost: { input: 1, output: 2 } }],
  };
  const [manual] = relayModelsFor(overridden, ["brand-new-model"]);
  assert.equal(manual.estimated, false, "a manual override is the engineer's word, not an estimate");
  assert.equal(manual.model.contextWindow, 32_000);
  assert.equal(manual.model.maxTokens, 4_096);
  assert.equal(manual.model.reasoning, true);
  assert.deepEqual(manual.model.cost, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
});

test("relay models get the unknown-proxy compat defaults, and a provider override merges over them", () => {
  const [plain] = relayModelsFor(CODEKEY, ["claude-sonnet-4-5"]);
  assert.deepEqual(plain.model.compat, {
    supportsStrictMode: false,
    maxTokensField: "max_tokens",
    supportsReasoningEffort: true,
    supportsUsageInStreaming: true,
  });

  const [merged] = relayModelsFor({ ...CODEKEY, compat: { maxTokensField: "max_completion_tokens", requiresToolResultName: true } }, ["claude-sonnet-4-5"]);
  assert.deepEqual(merged.model.compat, {
    supportsStrictMode: false,
    maxTokensField: "max_completion_tokens",
    supportsReasoningEffort: true,
    supportsUsageInStreaming: true,
    requiresToolResultName: true,
  });
});

// ---------------------------------------------------------------- probe

type Route = (init: RequestInit) => Response;
const reply = (status: number, body: string, type = "application/json") =>
  new Response(body, { status, headers: { "content-type": type } });

function fakeFetch(routes: Record<string, Route>, seen: { method: string; path: string; auth?: string }[] = []) {
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname;
    seen.push({ method, path, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    const handler = routes[`${method} ${path}`] ?? routes[`${method} *`];
    if (!handler) throw new TypeError(`unexpected ${method} ${path}`);
    return handler(init ?? {});
  }) as typeof fetch;
  return Object.assign(fn, { seen });
}

const MODELS_OK: Route = () =>
  reply(200, JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }, { id: "gpt-4o" }], object: "list" }));
const CHAT_EXISTS: Route = () => reply(401, JSON.stringify({ error: { message: "invalid api key", type: "new_api_error" } }));

test("the probe says: ok, with the model ids it found", async () => {
  const fetch = fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": CHAT_EXISTS });
  const result = await probeRelay({ baseUrl: "https://codekey.ai/v1/", apiKey: "sk-secret", fetch });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.models, ["claude-sonnet-4-5", "gpt-4o"]);
  assert.match(result.reason, /2 models/);
  assert.equal(fetch.seen[0].auth, "Bearer sk-secret", "the model list is read with the real key");
  assert.equal(fetch.seen[1].auth, "Bearer tsf-probe-invalid-key", "the chat route is tried with a throwaway token, never the real key");
});

test("a catch-all website is not a chat relay, even when every path answers 200", async () => {
  // An SPA host answers 200 HTML for /models, for any made-up path and even for the chat POST; only the random
  // nonexistent path tells it apart from a relay that simply lists no models.
  const page: Route = () => reply(200, "<!doctype html><html><body>app shell</body></html>", "text/html");
  const fetch = fakeFetch({ "GET /v1/models": page, "POST /v1/chat/completions": page, "GET *": page });
  const result = await probeRelay({ baseUrl: "https://codekey.ai/v1", fetch });
  assert.equal(result.status, "not_chat");
  assert.match(result.reason, /website|HTML/i);
  assert.equal(fetch.seen.some((entry) => entry.method === "GET" && entry.path.startsWith("/v1/tsf-probe-")), true);
});

test("the probe tolerates a bare array of models", async () => {
  const fetch = fakeFetch({ "GET /v1/models": () => reply(200, JSON.stringify([{ id: "solo-model" }])), "POST /v1/chat/completions": CHAT_EXISTS });
  const result = await probeRelay({ baseUrl: "https://codekey.ai/v1", fetch });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.models, ["solo-model"]);
});

test("the probe says: unauthorized, unreachable, not_chat and no_models", async () => {
  const cases: { name: RelayStatus; routes: Record<string, Route>; reason: RegExp; fetch?: "throw" | "hang" }[] = [
    {
      name: "unauthorized",
      routes: { "GET /v1/models": () => reply(401, JSON.stringify({ error: { message: "无效的令牌", type: "new_api_error" } })) },
      reason: /401/,
    },
    { name: "unreachable", routes: {}, reason: /fetch failed|reach/i, fetch: "throw" },
    { name: "unreachable", routes: {}, reason: /timed out/i, fetch: "hang" },
    {
      name: "not_chat",
      routes: { "GET /v1/models": () => reply(200, "<!doctype html><html><body>a relay's website</body></html>", "text/html"), "POST /v1/chat/completions": () => reply(404, "not found", "text/plain") },
      reason: /HTML|not a chat relay/i,
    },
    {
      name: "not_chat",
      routes: { "GET /v1/models": () => reply(404, "not found", "text/plain"), "POST /v1/chat/completions": () => reply(405, "method not allowed", "text/plain") },
      reason: /chat/i,
    },
    {
      name: "no_models",
      routes: {
        "GET /v1/models": () => reply(200, JSON.stringify({ data: [] })),
        "POST /v1/chat/completions": CHAT_EXISTS,
        "GET *": () => reply(404, "not found", "text/plain"),
      },
      reason: /no models/i,
    },
  ];
  for (const entry of cases) {
    let fetch: typeof globalThis.fetch;
    if (entry.fetch === "throw") fetch = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof globalThis.fetch;
    else if (entry.fetch === "hang")
      fetch = ((_input: string | URL | Request, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))))) as typeof globalThis.fetch;
    else fetch = fakeFetch(entry.routes);
    const result = await probeRelay({ baseUrl: "https://codekey.ai/v1", fetch, timeoutMs: 25 });
    assert.equal(result.status, entry.name, JSON.stringify(entry.routes));
    assert.match(result.reason, entry.reason);
  }
});

// ---------------------------------------------------------------- cache

test("the model cache carries a timestamp, and a day makes it stale", () => {
  const dir = tempDir();
  const cache = { fetchedAt: Date.now(), status: "ok" as RelayStatus, reason: "2 models", models: ["a", "b"] };
  writeRelayCache(dir, "codekey", cache);
  assert.deepEqual(readRelayCache(dir, "codekey"), cache);
  assert.equal(relayCacheFresh(cache), true);
  assert.equal(relayCacheFresh({ ...cache, fetchedAt: Date.now() - 25 * 3600_000 }), false);
  assert.equal(relayCacheFresh(undefined), false);
  assert.equal(readRelayCache(dir, "never-fetched"), undefined);
});

// ---------------------------------------------------------------- catalog

function relayCatalog(routes: Record<string, Route>, cacheDir?: string) {
  const dir = tempDir();
  const relayCacheDir = cacheDir ?? join(dir, "relay-models");
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir: relayCacheDir, providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch: fakeFetch(routes), timeoutMs: 500 },
  });
  return { catalog, relayCacheDir };
}

test("the catalog registers a relay from its cache and shows its models, estimated or not", () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey", { fetchedAt: Date.now(), status: "ok", reason: "2 models", models: ["claude-sonnet-4-5", "mystery-model"] });
  const { catalog } = relayCatalog({}, cacheDir);

  assert.deepEqual(catalog.providerModels("codekey").map((m) => m.id), ["claude-sonnet-4-5", "mystery-model"]);
  assert.equal(catalog.info("claude-sonnet-4-5", "codekey")?.estimated, false);
  assert.equal(catalog.info("mystery-model", "codekey")?.estimated, true);
  assert.equal(catalog.model("claude-sonnet-4-5", "codekey")?.baseUrl, "https://codekey.ai/v1");
  assert.equal(catalog.ref("claude-sonnet-4-5", "codekey").provider, "codekey");

  const descriptor = catalog.providers().find((p) => p.id === "codekey");
  assert.deepEqual(descriptor && { kind: descriptor.kind, keyEnv: descriptor.keyEnv, relay: descriptor.relay }, { kind: "api_key", keyEnv: "CODEKEY_API_KEY", relay: true });
  assert.deepEqual(catalog.providers().map((p) => p.id), ["openrouter", "openai-codex", "antigravity", "codekey"]);
  assert.equal(catalog.relayStatus("codekey")?.status, "ok");
  assert.equal(catalog.relayStatus("openrouter"), undefined);

  catalog.setRelayProviders([]);
  assert.deepEqual(catalog.providerModels("codekey"), []);
  assert.equal(catalog.model("claude-sonnet-4-5", "codekey"), undefined);
});

test("a manual refresh fetches discovery, writes the cache, and keeps cached models when the key is refused", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey", { fetchedAt: 1, status: "ok", reason: "old", models: ["old-model"] });
  let authorized = true;
  const fetch = fakeFetch({
    "GET /v1/models": () => (authorized ? reply(200, JSON.stringify({ data: [{ id: "fresh-model" }] })) : reply(401, JSON.stringify({ error: { message: "bad key" } }))),
    "POST /v1/chat/completions": CHAT_EXISTS,
  });
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir, providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch },
  });

  await catalog.refreshProvider("codekey", { force: true });
  assert.deepEqual(catalog.providerModels("codekey").map((m) => m.id), ["fresh-model"]);
  assert.equal(readRelayCache(cacheDir, "codekey")?.status, "ok");
  assert.deepEqual(readRelayCache(cacheDir, "codekey")?.models, ["fresh-model"]);

  authorized = false;
  await catalog.refreshProvider("codekey", { force: true });
  assert.equal(catalog.relayStatus("codekey")?.status, "unauthorized");
  assert.match(catalog.relayStatus("codekey")?.reason ?? "", /401/);
  assert.deepEqual(catalog.providerModels("codekey").map((m) => m.id), ["fresh-model"], "a refused refresh keeps the models the cache has");
});

// ---------------------------------------------------------------- the one-token test

test("the test sends one token with the real key and says ok, unauthorized, not_chat, unreachable or no_models", async () => {
  const seen: { method: string; path: string; auth?: string; body?: string }[] = [];
  const chat = (status: number, body: unknown) => (init: RequestInit) => {
    seen.push({ method: init.method ?? "GET", path: "/v1/chat/completions", auth: (init.headers as Record<string, string>).authorization, body: String(init.body) });
    return reply(status, JSON.stringify(body));
  };
  const fetchFor = (route: Route) => fakeFetch({ "POST /v1/chat/completions": route }, seen);

  const ok = await probeChat({ baseUrl: "https://codekey.ai/v1", apiKey: "sk-live", model: "claude-sonnet-4-5", fetch: fetchFor(chat(200, { choices: [{ message: { role: "assistant", content: "pong" } }] })) });
  assert.equal(ok.status, "ok");
  assert.equal(ok.model, "claude-sonnet-4-5");
  const sent = seen.at(-1)!;
  assert.equal(sent.auth, "Bearer sk-live", "the test spends the real key, unlike the passive probe");
  assert.deepEqual(JSON.parse(sent.body!), { model: "claude-sonnet-4-5", max_tokens: 1, stream: false, messages: [{ role: "user", content: "ping" }] });

  const unauthorized = await probeChat({ baseUrl: "https://codekey.ai/v1", apiKey: "sk-dead", model: "m", fetch: fetchFor(chat(401, { error: { message: "invalid api key" } })) });
  assert.equal(unauthorized.status, "unauthorized");
  assert.match(unauthorized.reason, /401/);

  const notChat = await probeChat({ baseUrl: "https://codekey.ai/v1", apiKey: "sk-live", model: "m", fetch: fetchFor(() => reply(404, "not found", "text/plain")) });
  assert.equal(notChat.status, "not_chat");

  const unreachable = await probeChat({ baseUrl: "https://codekey.ai/v1", apiKey: "sk-live", model: "m", fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
  assert.equal(unreachable.status, "unreachable");

  const noModels = await probeChat({ baseUrl: "https://codekey.ai/v1", apiKey: "sk-live", model: "gone", fetch: fetchFor(chat(400, { error: { message: "model gone does not exist" } })) });
  assert.equal(noModels.status, "no_models");
  assert.match(noModels.reason, /gone/);
});

test("a provider test and a runtime 401 flip the relay status; a refresh brings it back", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  let probe: "ok" | "401" = "ok";
  const fetch = fakeFetch({
    "GET /v1/models": () => (probe === "ok" ? reply(200, JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }] })) : reply(401, JSON.stringify({ error: { message: "bad key" } }))),
    "POST /v1/chat/completions": () => (probe === "ok" ? reply(200, JSON.stringify({ choices: [] })) : reply(401, JSON.stringify({ error: { message: "invalid api key" } }))),
  });
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir, providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch },
  });

  const result = await catalog.testProvider("codekey", "claude-sonnet-4-5");
  assert.equal(result?.status, "ok");
  assert.equal(result?.model, "claude-sonnet-4-5");
  assert.equal(catalog.relayStatus("codekey")?.status, "ok", "a passing test records ok");

  catalog.markProviderUnauthorized("codekey", "the provider answered 401 (invalid api key)");
  assert.equal(catalog.relayStatus("codekey")?.status, "unauthorized");
  assert.match(catalog.relayStatus("codekey")?.reason ?? "", /401/);

  await catalog.refreshProvider("codekey", { force: true });
  assert.equal(catalog.relayStatus("codekey")?.status, "ok", "the next refresh recovers");

  probe = "401";
  const refused = await catalog.testProvider("codekey", "claude-sonnet-4-5");
  assert.equal(refused?.status, "unauthorized");
  assert.equal(catalog.relayStatus("codekey")?.status, "unauthorized", "a refused test records unauthorized");
  assert.equal((await catalog.testProvider("openrouter", "x"))?.status, "unauthorized", "OpenRouter is testable too; this env has no key");
  assert.equal(await catalog.testProvider("openai-codex", "x"), undefined, "an OAuth provider has no key to test");
  assert.equal(catalog.markProviderUnauthorized("openai-codex", "401"), false, "nothing to flip on an OAuth provider");
});

test("discoverModels false keeps the declared models and never adopts discovery output", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey", { fetchedAt: 1, status: "ok", reason: "old", models: ["cached-model"] });
  const config: ProviderConfig = { ...CODEKEY, discoverModels: false, models: [{ id: "declared-model" }] };
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir, providers: [config], env: { CODEKEY_API_KEY: "sk-test" }, fetch: fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": CHAT_EXISTS }) },
  });
  assert.deepEqual(catalog.providerModels("codekey").map((m) => m.id), ["declared-model"], "the cache and the relay's list are ignored");
  await catalog.refreshProvider("codekey", { force: true });
  assert.deepEqual(catalog.providerModels("codekey").map((m) => m.id), ["declared-model"]);
  assert.equal(catalog.relayStatus("codekey")?.status, "ok", "the probe still reports the endpoint's health");
});

// ---------------------------------------------------------------- the auth service

test("auth status is registry-driven: built-ins plus relays, with the probe's reason and models", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey", { fetchedAt: Date.now(), status: "ok", reason: "2 models listed", models: ["claude-sonnet-4-5"] });
  let authorized = true;
  const fetch = fakeFetch({
    "GET /v1/models": () =>
      authorized
        ? reply(200, JSON.stringify({ data: [{ id: "fresh-model" }] }))
        : reply(401, JSON.stringify({ error: { message: "bad key" } })),
    "POST /v1/chat/completions": () => (authorized ? reply(200, JSON.stringify({ choices: [] })) : reply(401, JSON.stringify({ error: { message: "invalid api key" } }))),
  });
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir, providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch },
  });
  const auth = new AuthService(catalog, new Bus(), silentLogger, false, new FileCredentialStore(join(dir, "auth.json")), async (change) => void (await change?.()), (provider) =>
    catalog.providerModels(provider)[0]?.id,
  );

  const state = await auth.refresh();
  assert.deepEqual(state.map((p) => p.id), ["openrouter", "openai-codex", "antigravity", "codekey"]);
  const relay = state.find((p) => p.id === "codekey")!;
  assert.equal(relay.name, "Code Key");
  assert.equal(relay.authType, "api_key");
  assert.equal(relay.configured, true, "the key resolves from the environment");
  assert.equal(relay.keyEnv, "CODEKEY_API_KEY");
  assert.equal(relay.status, "ok");
  assert.match(relay.reason ?? "", /models listed/);
  assert.deepEqual(relay.models?.map((m) => m.id), ["claude-sonnet-4-5"]);

  const tested = await auth.test("codekey");
  assert.equal(tested.ok, true);
  assert.equal(tested.model, "claude-sonnet-4-5", "the test asks the provider's first known model");
  await assert.rejects(() => auth.test("openai-codex"), /OAuth/);
  await assert.rejects(() => auth.test("nope"), /Unknown provider/);

  auth.providerError("codekey", "401 Unauthorized: invalid api key");
  assert.equal(catalog.relayStatus("codekey")?.status, "unauthorized", "a runtime refusal flips the provider");
  assert.match(catalog.relayStatus("codekey")?.reason ?? "", /refused a model call/);
  auth.providerError("codekey", "500 something else");
  assert.equal(catalog.relayStatus("codekey")?.status, "unauthorized", "an unrelated error changes nothing");

  authorized = true;
  const after = await auth.refreshModels("codekey");
  assert.equal(after.providers.find((p) => p.id === "codekey")?.status, "ok", "a refresh recovers");
  await assert.rejects(() => auth.refreshModels("openrouter"), /relay/);
  await assert.rejects(() => auth.refreshModels("openai-codex"), /antigravity and configured relay/);
});

// ---------------------------------------------------------------- adversarial probe, security, cache & metadata edge cases

test("hostile probe cases: JSON catch-all, static models + SPA HTML, 403 chat body, SPA-hosted empty relay, redirects and ECONNREFUSED", async () => {
  // 1. JSON 200 catch-all on every path (even echoing fake models) can never be ok or no_models.
  const jsonCatchAll: Route = () => reply(200, JSON.stringify({ status: "ok" }));
  const r1 = await probeRelay({
    baseUrl: "https://catchall.test/v1",
    fetch: fakeFetch({ "GET /v1/models": jsonCatchAll, "POST /v1/chat/completions": jsonCatchAll, "GET *": jsonCatchAll }),
  });
  assert.equal(r1.status, "not_chat");

  const fakeModelsCatchAll: Route = () => reply(200, JSON.stringify({ data: [{ id: "fake-model" }] }));
  const r2 = await probeRelay({
    baseUrl: "https://catchall.test/v1",
    fetch: fakeFetch({ "GET /v1/models": fakeModelsCatchAll, "POST /v1/chat/completions": fakeModelsCatchAll, "GET *": fakeModelsCatchAll }),
  });
  assert.equal(r2.status, "not_chat", "a JSON catch-all echoing models on every path is never ok");

  // 2. Static /models JSON + HTML SPA on POST /chat/completions -> not_chat.
  const htmlPage: Route = () => reply(200, "<!doctype html><html><body>app</body></html>", "text/html");
  const r3 = await probeRelay({
    baseUrl: "https://dir.test/v1",
    fetch: fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": htmlPage, "GET *": htmlPage }),
  });
  assert.equal(r3.status, "not_chat");

  // 3. 403 with chat-style JSON body on POST /chat/completions -> route exists (ok with models, no_models when empty).
  const chat403: Route = () => reply(403, JSON.stringify({ error: { message: "Forbidden: invalid api key" } }));
  const r4 = await probeRelay({
    baseUrl: "https://relay.test/v1",
    fetch: fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": chat403 }),
  });
  assert.equal(r4.status, "ok");

  // 4. Real new-api/one-api relay with empty models list whose web UI serves index.html on unknown GETs -> no_models (never not_chat).
  const r5 = await probeRelay({
    baseUrl: "https://newapi.test/v1",
    fetch: fakeFetch({
      "GET /v1/models": () => reply(200, JSON.stringify({ data: [] })),
      "POST /v1/chat/completions": CHAT_EXISTS,
      "GET *": htmlPage,
    }),
  });
  assert.equal(r5.status, "no_models", "a real relay with empty models and a web UI SPA fallback is not misclassified not_chat");

  // 5. Unfollowed 302 redirect on POST /chat/completions -> not_chat in both probeRelay and probeChat.
  const redirect302: Route = () => new Response(null, { status: 302, headers: { location: "https://site.test/login" } });
  const r6 = await probeRelay({
    baseUrl: "https://site.test/v1",
    fetch: fakeFetch({ "GET /v1/models": redirect302, "POST /v1/chat/completions": redirect302 }),
  });
  assert.equal(r6.status, "not_chat");

  const c1 = await probeChat({
    baseUrl: "https://site.test/v1",
    apiKey: "sk-live",
    model: "m",
    fetch: fakeFetch({ "POST /v1/chat/completions": redirect302 }),
  });
  assert.equal(c1.status, "not_chat");

  // 6. probeChat getting 200 HTML from a catch-all site -> not_chat, never ok.
  const c2 = await probeChat({
    baseUrl: "https://site.test/v1",
    apiKey: "sk-live",
    model: "m",
    fetch: fakeFetch({ "POST /v1/chat/completions": htmlPage }),
  });
  assert.equal(c2.status, "not_chat");

  // 7. ECONNREFUSED cause surfaces in unreachable reason.
  const refusedFetch = (async () => {
    const err = new TypeError("fetch failed") as TypeError & { cause?: unknown };
    err.cause = { code: "ECONNREFUSED" };
    throw err;
  }) as unknown as typeof fetch;
  const r7 = await probeRelay({ baseUrl: "http://127.0.0.1:1/v1", fetch: refusedFetch });
  assert.equal(r7.status, "unreachable");
  assert.match(r7.reason, /ECONNREFUSED/);

  // 8. anthropic-messages baseUrl without /v1 probes /v1/models and /v1/messages with x-api-key and anthropic-version.
  const seenAnthropic: { path: string; headers: Record<string, string> }[] = [];
  const anthropicFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenAnthropic.push({ path: url.pathname, headers });
    if (url.pathname === "/v1/models") return reply(200, JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }] }));
    if (url.pathname === "/v1/messages") return reply(401, JSON.stringify({ error: { type: "authentication_error", message: "invalid x-api-key" } }));
    throw new TypeError(`unexpected ${url.pathname}`);
  }) as typeof fetch;
  const r8 = await probeRelay({ baseUrl: "https://321ai.test", api: "anthropic-messages", fetch: anthropicFetch });
  assert.equal(r8.status, "ok");
  assert.equal(seenAnthropic[0].path, "/v1/models");
  assert.equal(seenAnthropic[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(seenAnthropic[1].path, "/v1/messages");
  assert.equal(seenAnthropic[1].headers["x-api-key"], "tsf-probe-invalid-key");
});

test("security: API keys are redacted from probeChat reasons, runtime 401 status and logs, and cache files are 0600", async () => {
  const secret = "sk-super-secret-relay-key-9999";
  const c = await probeChat({
    baseUrl: "https://codekey.test/v1",
    apiKey: secret,
    model: "bad-model",
    fetch: fakeFetch({
      "POST /v1/chat/completions": () => reply(400, JSON.stringify({ error: { message: `Incorrect API key provided: ${secret}` } })),
    }),
  });
  assert.equal(c.reason.includes(secret), false, "probeChat must redact echoed API keys");

  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  const logs: unknown[] = [];
  const log = {
    info: (event: string, data?: Record<string, unknown>) => logs.push({ level: "info", event, data }),
    warn: (event: string, data?: Record<string, unknown>) => logs.push({ level: "warn", event, data }),
    error: (event: string, data?: Record<string, unknown>) => logs.push({ level: "error", event, data }),
    debug: (event: string, data?: Record<string, unknown>) => logs.push({ level: "debug", event, data }),
  };
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log,
    relay: {
      cacheDir,
      providers: [CODEKEY],
      env: { CODEKEY_API_KEY: secret },
      fetch: fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": CHAT_EXISTS }),
    },
  });
  await catalog.refreshProvider("codekey", { force: true });
  const cacheFile = relayCacheFile(cacheDir, "codekey");
  assert.equal(statSync(cacheFile).mode & 0o777, 0o600, "relay cache file must have 0600 permissions");
  assert.equal(readFileSync(cacheFile, "utf8").includes(secret), false, "cache file must never contain API key");

  const auth = new AuthService(catalog, new Bus(), log, false, new FileCredentialStore(join(dir, "auth.json")), async (fn) => void (await fn?.()));
  auth.providerError("codekey", `401 Unauthorized: Incorrect API key provided: ${secret} (Authorization: Bearer ${secret})`);
  await auth.refresh();
  const serializedState = JSON.stringify(auth.state());
  assert.equal(serializedState.includes(secret), false, "auth status payload must never contain API key");
  assert.equal(JSON.stringify(logs).includes(secret), false, "logs must never contain API key");
});

test("cache: path traversal is rejected, corrupt JSON is tolerated, TTL boundary is exact, and concurrent refreshes coalesce", async () => {
  const dir = tempDir();
  for (const bad of ["../escape", "a/b", "..", ".hidden", "Upper"]) {
    assert.throws(() => relayCacheFile(dir, bad), /Invalid relay cache id/);
    assert.throws(() => readRelayCache(dir, bad), /Invalid relay cache id/);
    assert.throws(() => writeRelayCache(dir, bad, { fetchedAt: Date.now(), status: "ok", reason: "", models: [] }), /Invalid relay cache id/);
  }

  // Corrupt / partial / invalid-field JSON tolerated.
  const file = relayCacheFile(dir, "corrupt");
  writeFileSync(file, "{ truncated");
  assert.equal(readRelayCache(dir, "corrupt"), undefined);
  writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), status: "bogus", reason: "", models: [] }));
  assert.equal(readRelayCache(dir, "corrupt"), undefined);

  // Exact TTL boundary: TTL - 1 fresh, TTL stale, future timestamp stale.
  const t0 = 1_700_000_000_000;
  const cache = { fetchedAt: t0, status: "ok" as RelayStatus, reason: "ok", models: ["m"] };
  assert.equal(relayCacheFresh(cache, t0), true);
  assert.equal(relayCacheFresh(cache, t0 + RELAY_CACHE_TTL_MS - 1), true);
  assert.equal(relayCacheFresh(cache, t0 + RELAY_CACHE_TTL_MS), false);
  assert.equal(relayCacheFresh(cache, t0 - 1), false);

  // Concurrent writes do not collide on temp file.
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      Promise.resolve().then(() => writeRelayCache(dir, "codekey", { fetchedAt: t0 + i, status: "ok", reason: `r${i}`, models: [`m${i}`] })),
    ),
  );
  assert.ok(readRelayCache(dir, "codekey"));

  // Concurrent refreshProvider coalesces into one fetch, and removing the provider mid-flight does not resurrect it.
  let hits = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slowFetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/models") {
      hits++;
      await gate;
      return MODELS_OK({});
    }
    return CHAT_EXISTS({});
  }) as typeof fetch;

  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir: join(dir, "relay-models"), providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch: slowFetch },
  });
  const p1 = catalog.refreshProvider("codekey", { force: true });
  const p2 = catalog.refreshProvider("codekey", { force: true });
  release();
  await Promise.all([p1, p2]);
  assert.equal(hits, 1, "concurrent refreshes for the same provider coalesce into one probe");

  // Removing a provider while a probe is in flight does not resurrect it.
  let releaseRemoved!: () => void;
  const gate2 = new Promise<void>((r) => (releaseRemoved = r));
  const slowFetch2 = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/models") {
      await gate2;
      return MODELS_OK({});
    }
    return CHAT_EXISTS({});
  }) as typeof fetch;
  const catalog2 = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models-2.json"),
    log: silentLogger,
    relay: { cacheDir: join(dir, "relay-models-2"), providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-test" }, fetch: slowFetch2 },
  });
  const inflight = catalog2.refreshProvider("codekey", { force: true });
  catalog2.setRelayProviders([]);
  releaseRemoved();
  await inflight;
  assert.equal(catalog2.relayStatus("codekey"), undefined, "a removed provider is not resurrected by an in-flight probe");
  assert.deepEqual(catalog2.providerModels("codekey"), []);
});

test("metadata: canonical provider priority, aliases, declaration-only estimated flag, maxTokens clamping, and removing a referenced provider", () => {
  // Canonical provider priority over third-party resellers (google over github-copilot, deepseek over azure).
  assert.equal(matchBuiltinModel("gemini-3.5-flash")?.contextWindow, 1_048_576, "prefers google over github-copilot");
  assert.equal(matchBuiltinModel("deepseek-v4-pro")?.cost.input, 1.32, "prefers deepseek over azure");
  assert.equal(matchBuiltinModel("openai/gpt-oss-20b")?.provider, "openrouter", "exact openrouter id beats normalized cloudflare-workers-ai");

  // Aliases and hyphenated -thinking suffix.
  assert.equal(matchBuiltinModel("claude-4.5-sonnet")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("claude-sonnet-4-5-thinking")?.id, "claude-sonnet-4-5");
  assert.equal(matchBuiltinModel("chatgpt-4o-latest")?.id, "gpt-4o");

  // Declaration-only override keeps estimated=true and reasoning=false.
  const [declaredOnly] = relayModelsFor({ ...CODEKEY, models: [{ id: "declared-only-model" }] }, ["declared-only-model"]);
  assert.equal(declaredOnly.estimated, true);
  assert.equal(declaredOnly.model.reasoning, false);

  // maxTokens is clamped when an override narrows contextWindow below catalog maxTokens.
  const [clamped] = relayModelsFor({ ...CODEKEY, models: [{ id: "claude-sonnet-4-5", contextWindow: 32_000 }] }, ["claude-sonnet-4-5"]);
  assert.equal(clamped.model.contextWindow, 32_000);
  assert.equal(clamped.model.maxTokens, 32_000);

  // Removing a provider from settings while a stack row still references it is refused.
  const withRelay = applyPatch(DEFAULT_SETTINGS, { providers: [CODEKEY] });
  const stack = withRelay.models.stack.map((r) => (r.grade === "C" ? { ...r, provider: "codekey", model: "claude-sonnet-4-5" } : r));
  const usingRelay = applyPatch(withRelay, { models: { stack } });
  assert.match(
    providerError(() => applyPatch(usingRelay, { providers: [] })),
    /Grade C provider "codekey" is not configured/,
  );
});

test("endpoint change clears stale not_chat status and negative caches retry on boot when a key is set", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey", {
    fetchedAt: Date.now(),
    status: "not_chat",
    reason: "old website",
    models: [],
    baseUrl: "https://broken.test/v1",
    api: "openai-completions",
  });
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: {
      cacheDir,
      providers: [{ ...CODEKEY, baseUrl: "https://broken.test/v1" }],
      env: { CODEKEY_API_KEY: "sk-test" },
      fetch: fakeFetch({ "GET /v1/models": MODELS_OK, "POST /v1/chat/completions": CHAT_EXISTS }),
    },
  });
  assert.equal(catalog.relayStatus("codekey")?.status, "not_chat");
  assert.equal(catalog.relayStale("codekey"), false);

  // Fixing baseUrl invalidates the old not_chat status and marks the relay stale for re-probe.
  catalog.setRelayProviders([{ ...CODEKEY, baseUrl: "https://codekey.ai/v1" }]);
  assert.equal(catalog.relayStatus("codekey"), undefined);
  assert.equal(catalog.relayStale("codekey"), true);

  // A cached unauthorized status becomes stale once the key is present in env.
  const dir2 = tempDir();
  const cacheDir2 = join(dir2, "relay-models");
  writeRelayCache(cacheDir2, "codekey", { fetchedAt: Date.now(), status: "unauthorized", reason: "401", models: [] });
  const withKey = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir2, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir: cacheDir2, providers: [CODEKEY], env: { CODEKEY_API_KEY: "sk-now-set" } },
  });
  assert.equal(withKey.relayStale("codekey"), true, "unauthorized cache retries once key is configured");
  const withoutKey = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir2, "openrouter-models.json"),
    log: silentLogger,
    relay: { cacheDir: cacheDir2, providers: [CODEKEY], env: {} },
  });
  assert.equal(withoutKey.relayStale("codekey"), false, "unauthorized cache does not hammer endpoint when still no key");
});

test("relay pi-ai auth resolves auth.apiKey for real requests and native APIs keep built-in compat flags", async () => {
  const dir = tempDir();
  const cacheDir = join(dir, "relay-models");
  writeRelayCache(cacheDir, "codekey-claude", {
    fetchedAt: Date.now(),
    status: "ok",
    reason: "cached",
    models: ["claude-opus-4-6"],
    baseUrl: "https://codekey.ai",
    api: "anthropic-messages",
  });
  const ANTH_RELAY: ProviderConfig = {
    id: "codekey-claude",
    name: "Code Key Claude",
    api: "anthropic-messages",
    baseUrl: "https://codekey.ai",
    apiKeyEnv: "CODEKEY_API_KEY",
  };
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    log: silentLogger,
    relay: {
      cacheDir,
      providers: [ANTH_RELAY],
      env: { CODEKEY_API_KEY: "sk-real-relay-key" },
    },
  });
  const model = catalog.model("claude-opus-4-6", "codekey-claude");
  assert.ok(model);
  const auth = await catalog.models.getAuth(model);
  assert.equal(auth?.auth.apiKey, "sk-real-relay-key");
  assert.equal(auth?.source, "CODEKEY_API_KEY");
  // Native Anthropic relays inherit built-in compat flags like forceAdaptiveThinking instead of OpenAI-completions defaults.
  assert.equal((model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking, true);
  assert.equal((model.compat as { maxTokensField?: string } | undefined)?.maxTokensField, undefined);
});

test("relay keys read from auth.json when env is unset, env wins when set, settings.json refuses raw keys, and stored keys are redacted", async () => {
  // settings.json accepts omitted apiKeyEnv and refuses embedded secrets.
  const noEnv = applyPatch(DEFAULT_SETTINGS, {
    providers: [{ id: "myrelay", name: "My Relay", api: "openai-completions", baseUrl: "https://myrelay.test/v1" }],
  });
  assert.equal(noEnv.providers[0].apiKeyEnv, undefined);
  assert.match(
    providerError(() =>
      applyPatch(DEFAULT_SETTINGS, {
        providers: [{ id: "myrelay", name: "My Relay", api: "openai-completions", baseUrl: "https://myrelay.test/v1", apiKey: "sk-leak" } as unknown as ProviderConfig],
      }),
    ),
    /never put an API key in settings\.json/i,
  );

  const dir = tempDir();
  const authFile = join(dir, "auth.json");
  const creds = new FileCredentialStore(authFile);
  const storedSecret = "sk-stored-auth-json-987654321";
  const envSecret = "sk-env-override-123456789";
  const seenAuthHeaders: string[] = [];
  const logs: { level: string; event: string; data?: unknown }[] = [];
  const log = {
    debug: (event: string, data?: unknown) => { logs.push({ level: "debug", event, data }); },
    info: (event: string, data?: unknown) => { logs.push({ level: "info", event, data }); },
    warn: (event: string, data?: unknown) => { logs.push({ level: "warn", event, data }); },
    error: (event: string, data?: unknown) => { logs.push({ level: "error", event, data }); },
  };

  const env: NodeJS.ProcessEnv = {};
  const providerCfg: ProviderConfig = {
    id: "myrelay",
    name: "My Relay",
    api: "openai-completions",
    baseUrl: "https://myrelay.test/v1",
    apiKeyEnv: "MYRELAY_API_KEY",
  };
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "openrouter-models.json"),
    credentials: creds,
    log,
    relay: {
      cacheDir: join(dir, "relay-models"),
      providers: [providerCfg],
      env,
      fetch: async (url, init) => {
        const href = String(url);
        const headers = new Headers(init?.headers);
        const authHeader = headers.get("authorization") ?? "";
        if (authHeader && !authHeader.includes("tsf-probe-invalid-key")) seenAuthHeaders.push(authHeader);
        if (href === "https://myrelay.test/v1/models") {
          if (authHeader === `Bearer ${storedSecret}` || authHeader === `Bearer ${envSecret}`)
            return Response.json({ data: [{ id: "claude-sonnet-4-5" }] });
          return new Response("unauthorized", { status: 401 });
        }
        if (href === "https://myrelay.test/v1/chat/completions") {
          if (authHeader.includes("tsf-probe-invalid-key")) return new Response("unauthorized", { status: 401 });
          if (authHeader === `Bearer ${storedSecret}`) {
            // Echo back the stored secret in a 400 error to prove redaction.
            return new Response(JSON.stringify({ error: { message: `bad request for ${storedSecret}` } }), { status: 400 });
          }
          if (authHeader === `Bearer ${envSecret}`) {
            return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
          }
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("not found", { status: 404 });
      },
    },
  });

  const bus = new Bus();
  const auth = new AuthService(catalog, bus, log, false, creds, async (fn) => fn(), () => "claude-sonnet-4-5");
  await auth.refresh();
  assert.equal(auth.isConfigured("myrelay"), false);
  assert.equal(auth.providers().find((p) => p.id === "myrelay")?.hasStoredKey, undefined);

  // Save key via AuthService: stored only in auth.json (mode 0600), never returned or logged.
  const savedState = await auth.setApiKey("myrelay", `  ${storedSecret}  `);
  assert.equal(JSON.stringify(savedState).includes(storedSecret), false, "setApiKey response must never contain the key");
  assert.equal(JSON.stringify(logs).includes(storedSecret), false, "logs must never contain the key");
  assert.equal(statSync(authFile).mode & 0o777, 0o600, "auth.json must be mode 0600");
  const entry = savedState.providers.find((p) => p.id === "myrelay");
  assert.equal(entry?.configured, true);
  assert.equal(entry?.hasStoredKey, true);
  assert.equal(entry?.isRelay, true);
  assert.equal(entry?.source, "auth.json");

  // Discovery, getAuth, testProvider and runtime 401 all use the stored key and redact it.
  await auth.refreshModels("myrelay");
  const model = catalog.model("claude-sonnet-4-5", "myrelay");
  assert.ok(model);
  const resolvedStored = await catalog.models.getAuth(model);
  assert.equal(resolvedStored?.auth.apiKey, storedSecret);
  assert.equal(resolvedStored?.source, "auth.json");

  const testRes = await auth.test("myrelay");
  assert.equal(testRes.ok, false);
  assert.equal(testRes.reason.includes(storedSecret), false, "stored key must be redacted from probeChat error");
  assert.match(testRes.reason, /\[redacted\]/);

  auth.providerError("myrelay", `401 invalid token ${storedSecret}`);
  const after401 = catalog.relayStatus("myrelay");
  assert.equal(after401?.status, "unauthorized");
  assert.equal(after401?.reason.includes(storedSecret), false, "stored key must be redacted from runtime 401 status");
  assert.equal(JSON.stringify(logs).includes(storedSecret), false, "stored key must never leak into logs");

  // Env var takes precedence over auth.json when set.
  env.MYRELAY_API_KEY = envSecret;
  await auth.refresh();
  assert.equal(auth.providers().find((p) => p.id === "myrelay")?.source, "MYRELAY_API_KEY");
  const resolvedEnv = await catalog.models.getAuth(model);
  assert.equal(resolvedEnv?.auth.apiKey, envSecret);
  assert.equal(resolvedEnv?.source, "MYRELAY_API_KEY");
  const envTest = await auth.test("myrelay");
  assert.equal(envTest.ok, true);

  // Removing env falls back to auth.json; deleting the stored key disconnects the provider.
  delete env.MYRELAY_API_KEY;
  const deletedState = await auth.deleteApiKey("myrelay");
  const afterDelete = deletedState.providers.find((p) => p.id === "myrelay");
  assert.equal(afterDelete?.configured, false);
  assert.equal(afterDelete?.hasStoredKey, undefined);
  assert.equal(await creds.read("myrelay"), undefined);

  // OAuth providers and empty/multiline keys are refused.
  await assert.rejects(auth.setApiKey("openai-codex", "sk-nope"), /OAuth/i);
  await assert.rejects(auth.deleteApiKey("antigravity"), /OAuth/i);
  await assert.rejects(auth.setApiKey("myrelay", "   "), /empty/i);
  await assert.rejects(auth.setApiKey("myrelay", "sk-line1\nsk-line2"), /single line/i);
});

test("a legacy endpoint pin survives loading and a stack with a different active grade can be reloaded", () => {
  const agent = { model: "A" };
  const models = { stack: [{ grade: "A", provider: "azure/eu", model: "vendor/model", thinking: "low" }] };
  const settings = normalize({ agent, models }, (message) => assert.fail(message));
  assert.deepEqual(settings.models.stack, [{ grade: "A", model: "vendor/model", thinking: "low", openrouterProvider: "azure/eu" }]);
  assert.deepEqual(normalize(settings, (message) => assert.fail(message)).models, settings.models);
});

test("OpenRouter tests use the member's saved key before the team environment", async () => {
  const dir = tempDir();
  const credentials = new FileCredentialStore(join(dir, "auth.json"));
  const used: string[] = [];
  const catalog = createModelCatalog({
    provider: "openrouter",
    cacheFile: join(dir, "catalog.json"),
    credentials,
    log: silentLogger,
    relay: {
      cacheDir: dir,
      env: { OPENROUTER_API_KEY: "team-fixture" },
      fetch: async (_url, init) => {
        used.push(new Headers(init?.headers).get("authorization") ?? "");
        return Response.json({ choices: [] });
      },
    },
  });
  await credentials.modify("openrouter", async () => ({ type: "api_key", key: "member-fixture" }));
  await catalog.testProvider("openrouter", "vendor/model");
  await credentials.delete("openrouter");
  await catalog.testProvider("openrouter", "vendor/model");
  assert.deepEqual(used, ["Bearer member-fixture", "Bearer team-fixture"]);
});
