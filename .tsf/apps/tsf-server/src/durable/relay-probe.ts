// A passive look at a relay provider: what it is and whether it answers, without a key being spent and without a
// message being generated. Three free requests at most: the model list with the configured key, a chat route with a
// throwaway token (a 401 or 403 there means the route exists; a 404 or 405 means this is not a chat relay), and a
// made-up path that must 404 on an API host but answers HTML on a website that serves every path. One of five verdicts
// comes back with a sentence a person can act on.
import type { RelayApi, RelayStatus } from "@tsf/shared";

export interface RelayProbeResult {
  status: RelayStatus;
  reason: string;
  /** The model ids the list endpoint returned, in its order. Empty unless the list endpoint answered with ids. */
  models: string[];
}

export interface RelayProbeOptions {
  baseUrl: string;
  /** The wire API the provider speaks; picks the chat path the probe knocks on. */
  api?: RelayApi | string;
  /** The configured key, used only for the model list. */
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The token the chat probe sends: obviously invalid, so no relay can answer it and no credit is spent. */
export const PROBE_TOKEN = "tsf-probe-invalid-key";

const DEFAULT_TIMEOUT_MS = 8_000;

const trimBase = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, "");

const timeoutSignal = (ms: number, signal?: AbortSignal): AbortSignal => {
  const timeout = AbortSignal.timeout(Math.max(1, ms));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

const describe = (error: unknown, secret?: string): string => {
  const name = (error as { name?: string })?.name;
  const message = error instanceof Error ? error.message : String(error);
  if (name === "TimeoutError" || name === "AbortError") return "timed out";
  const causeCode = (error as { cause?: { code?: unknown } })?.cause?.code;
  const base = message || "no answer";
  const full = typeof causeCode === "string" && causeCode && !base.includes(causeCode) ? `${base} (${causeCode})` : base;
  return redactSecret(full, secret);
};

/** Remove an API key or auth header token before a message is stored in status, cache or logs. */
export function redactSecret(text: string, secret?: string | readonly (string | undefined)[]): string {
  let out = text;
  const secrets = Array.isArray(secret) ? secret : [secret];
  for (const s of secrets) {
    const key = typeof s === "string" ? s.trim() : "";
    if (key) out = out.split(key).join("[redacted]");
  }
  return out
    .replace(/\bBearer\s+(?!tsf-probe-invalid-key\b)\S+/gi, "Bearer [redacted]")
    .replace(/\b(x-api-key|x-goog-api-key)\s*:\s*(?!tsf-probe-invalid-key\b)\S+/gi, "$1: [redacted]");
}

/** Accept `{ "data": [{ "id": "x" }] }` and a bare `[{ "id": "x" }]`, and nothing else. */
export function parseModelIds(text: string): string[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(body) ? body : (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(list)) return [];
  const ids = list
    .map((entry) => (typeof entry === "string" ? entry : (entry as { id?: unknown } | null)?.id))
    .filter((id): id is string => typeof id === "string" && id.trim() !== "")
    .map((id) => id.trim());
  return [...new Set(ids)];
}

function isModelListBody(text: string): boolean {
  try {
    const body = JSON.parse(text) as unknown;
    return Array.isArray(body) || Array.isArray((body as { data?: unknown } | null)?.data);
  } catch {
    return false;
  }
}

const looksHtml = (text: string, contentType: string | null): boolean =>
  /text\/html/i.test(contentType ?? "") || /^\s*<(!doctype|html|head|body)/i.test(text);

function looksJson(text: string, contentType: string | null): boolean {
  if (/json/i.test(contentType ?? "")) return true;
  try {
    const parsed = JSON.parse(text) as unknown;
    return !!parsed && typeof parsed === "object";
  } catch {
    return false;
  }
}

/** Where this API's model list lives, relative to the configured base URL. */
export function modelsPath(baseUrl: string, api: RelayApi | string = "openai-completions"): string {
  const base = trimBase(baseUrl);
  if (api === "anthropic-messages") return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
  return `${base}/models`;
}

function modelsHeaders(api: RelayApi | string, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const key = apiKey?.trim();
  if (api === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (key) headers["x-api-key"] = key;
  } else if (api === "google-generative-ai") {
    if (key) headers["x-goog-api-key"] = key;
  } else if (key) {
    headers.authorization = `Bearer ${key}`;
  }
  return headers;
}

/** Where this API's chat route lives, relative to the configured base URL. */
export function chatPath(baseUrl: string, api: RelayApi | string = "openai-completions"): string {
  const base = trimBase(baseUrl);
  if (api === "anthropic-messages") return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  if (api === "openai-responses") return `${base}/responses`;
  if (api === "google-generative-ai") return `${base}/models/tsf-probe-model:generateContent`;
  return `${base}/chat/completions`;
}

type ChatRouteVerdict =
  | { kind: "exists"; json: boolean }
  | { kind: "ok"; json: boolean }
  | { kind: "html" }
  | { kind: "missing" }
  | { kind: "unknown" };

/** Probe the chat path with an invalid throwaway token: 401/403 means the route exists; 404/405/3xx/HTML means it is not a chat relay. */
async function chatRoute(options: RelayProbeOptions, base: string, signal: AbortSignal): Promise<ChatRouteVerdict> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const api = options.api ?? "openai-completions";
  try {
    const res = await doFetch(chatPath(base, api), {
      method: "POST",
      headers: chatHeaders(api, PROBE_TOKEN),
      body: JSON.stringify(chatBody(api, "tsf-probe-nonexistent")),
      signal,
    });
    const text = await res.text().catch(() => "");
    const ct = res.headers.get("content-type");
    if (res.status === 404 || res.status === 405 || (res.status >= 300 && res.status < 400)) return { kind: "missing" };
    if (res.ok) return looksHtml(text, ct) ? { kind: "html" } : { kind: "ok", json: looksJson(text, ct) };
    if (res.status >= 500) return { kind: "unknown" };
    return { kind: "exists", json: looksJson(text, ct) };
  } catch {
    return { kind: "unknown" };
  }
}

/** A made-up path must not answer 2xx on an API host. A 200 HTML or JSON reply there reveals a catch-all host. */
async function answersAnything(options: RelayProbeOptions, base: string, signal: AbortSignal): Promise<"html" | "json" | "other" | false> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const url = `${base}/tsf-probe-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const res = await doFetch(url, { headers: { accept: "application/json" }, signal });
    const text = await res.text().catch(() => "");
    if (!res.ok) return false;
    const ct = res.headers.get("content-type");
    if (looksHtml(text, ct)) return "html";
    if (looksJson(text, ct)) return "json";
    return "other";
  } catch {
    return false;
  }
}

/** The body of the one-token test, in each API's own shape. */
function chatBody(api: RelayApi | string, model: string): Record<string, unknown> {
  if (api === "anthropic-messages") return { model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] };
  if (api === "openai-responses") return { model, input: "ping", max_output_tokens: 1, stream: false };
  if (api === "google-generative-ai") return { contents: [{ parts: [{ text: "ping" }] }], generationConfig: { maxOutputTokens: 1 } };
  return { model, max_tokens: 1, stream: false, messages: [{ role: "user", content: "ping" }] };
}

function chatHeaders(api: RelayApi | string, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const key = apiKey?.trim();
  if (!key) return headers;
  if (api === "anthropic-messages") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (api === "google-generative-ai") headers["x-goog-api-key"] = key;
  else headers.authorization = `Bearer ${key}`;
  return headers;
}

/** A readable one-line gist of an error body for the test's reason. */
function errorText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "no detail";
  try {
    const body = JSON.parse(trimmed) as { error?: { message?: unknown } | string; message?: unknown };
    const message = typeof body.error === "string" ? body.error : (body.error as { message?: unknown } | undefined)?.message;
    if (typeof message === "string" && message.trim()) return message.trim().slice(0, 200);
    if (typeof body.message === "string" && body.message.trim()) return body.message.trim().slice(0, 200);
  } catch {}
  return trimmed.replace(/\s+/g, " ").slice(0, 200);
}

export interface ChatProbeOptions {
  baseUrl: string;
  api?: RelayApi | string;
  /** The real key: this request is the one that spends a token. */
  apiKey?: string;
  /** The model to ask: the provider's first stack or discovered model. */
  model?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ChatProbeResult {
  status: RelayStatus;
  reason: string;
  model?: string;
}

/** One token through the provider's chat route with the real key: the only probe that proves the key works end to end. */
export async function probeChat(options: ChatProbeOptions): Promise<ChatProbeResult> {
  const base = trimBase(options.baseUrl);
  const api = options.api ?? "openai-completions";
  const model = options.model?.trim();
  if (!model) return { status: "no_models", reason: "No model to test: add a stack row or a models override for this provider." };
  if (!options.apiKey?.trim()) return { status: "unauthorized", reason: "No API key is set for this provider, so there is nothing to test." };
  const url =
    api === "google-generative-ai"
      ? `${base}/models/${encodeURIComponent(model)}:generateContent`
      : chatPath(base, api);
  const signal = timeoutSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal);
  let res: Response;
  let text: string;
  try {
    res = await (options.fetch ?? globalThis.fetch)(url, {
      method: "POST",
      headers: chatHeaders(api, options.apiKey),
      body: JSON.stringify(chatBody(api, model)),
      signal,
    });
    text = await res.text();
  } catch (error) {
    return { status: "unreachable", reason: `Could not reach ${url}: ${describe(error, options.apiKey)}.`, model };
  }
  if (res.ok) {
    if (looksHtml(text, res.headers.get("content-type")))
      return { status: "not_chat", reason: `${url} answered with an HTML page instead of a chat response: this is a website, not a chat relay.`, model };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { status: "not_chat", reason: `${url} answered without a JSON chat payload: this is not a chat relay.`, model };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { status: "not_chat", reason: `${url} answered without a JSON chat object: this is not a chat relay.`, model };
    return { status: "ok", reason: `${url} answered one token with ${model}.`, model };
  }
  if (res.status === 401 || res.status === 403)
    return { status: "unauthorized", reason: `${url} answered HTTP ${res.status}: the API key was refused.`, model };
  if (res.status === 404 || res.status === 405 || (res.status >= 300 && res.status < 400))
    return { status: "not_chat", reason: `${url} answered HTTP ${res.status}: the chat route is missing.`, model };
  if (res.status >= 500) return { status: "unreachable", reason: `${url} answered HTTP ${res.status}: the endpoint is not working right now.`, model };
  return { status: "no_models", reason: `${model} was refused (HTTP ${res.status}): ${redactSecret(errorText(text), options.apiKey)}.`, model };
}

export async function probeRelay(options: RelayProbeOptions): Promise<RelayProbeResult> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = trimBase(options.baseUrl);
  const api = options.api ?? "openai-completions";
  const modelsUrl = modelsPath(base, api);
  const signal = timeoutSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal);

  let res: Response;
  let text: string;
  try {
    res = await doFetch(modelsUrl, { headers: modelsHeaders(api, options.apiKey), signal });
    text = await res.text();
  } catch (error) {
    return { status: "unreachable", reason: `Could not reach ${base}: ${describe(error, options.apiKey)}.`, models: [] };
  }

  if (res.status === 401 || res.status === 403) {
    return { status: "unauthorized", reason: `${modelsUrl} answered HTTP ${res.status}: the API key was refused.`, models: [] };
  }
  if (res.status >= 500) {
    return { status: "unreachable", reason: `${modelsUrl} answered HTTP ${res.status}: the endpoint is not working right now.`, models: [] };
  }

  const models = res.status === 200 ? parseModelIds(text) : [];
  const chat = await chatRoute(options, base, signal);

  if (chat.kind === "missing") {
    return {
      status: "not_chat",
      reason: models.length
        ? `${modelsUrl} lists models, but the chat route (${chatPath(base, api)}) is missing (404/405): this is not a chat relay.`
        : looksHtml(text, res.headers.get("content-type"))
          ? `${modelsUrl} answered with an HTML page and the chat route (${chatPath(base, api)}) is missing (404/405): this is a website, not a chat relay.`
          : `The chat route (${chatPath(base, api)}) is missing (404/405): this is not a chat relay.`,
      models,
    };
  }

  if (chat.kind === "html") {
    const catchAll = await answersAnything(options, base, signal);
    return {
      status: "not_chat",
      reason:
        catchAll === "html"
          ? `${base} answers an HTML page for any path, including a made-up one: this is a website, not a chat relay.`
          : `The chat route (${chatPath(base, api)}) answered with an HTML page: this is a website, not a chat relay.`,
      models: [],
    };
  }

  let catchAll: "html" | "json" | "other" | false | undefined;
  if (chat.kind === "ok") {
    // A real relay with auth rejects the throwaway token; a 2xx here may be a catch-all host.
    catchAll = await answersAnything(options, base, signal);
    if (catchAll) {
      return {
        status: "not_chat",
        reason:
          catchAll === "html"
            ? `${base} answers an HTML page for any path, including a made-up one: this is a website, not a chat relay.`
            : `${base} answers HTTP 200 for a made-up path as well as an invalid chat token: this is a catch-all endpoint, not a chat relay.`,
        models: [],
      };
    }
  }

  if (models.length) {
    return { status: "ok", reason: `${models.length} model${models.length === 1 ? "" : "s"} listed at ${modelsUrl}.`, models };
  }

  if (chat.kind === "unknown") {
    return {
      status: "unreachable",
      reason: `Could not verify the chat route (${chatPath(base, api)}): the endpoint did not answer.`,
      models: [],
    };
  }

  if (res.status === 200) {
    // A relay with an empty list is fine; a catch-all host answering 200 to made-up paths is not.
    if (catchAll === undefined) catchAll = await answersAnything(options, base, signal);
    if (catchAll) {
      const realEmptyRelayWithSpa = isModelListBody(text) && chat.kind === "exists" && chat.json && catchAll === "html";
      if (!realEmptyRelayWithSpa) {
        return {
          status: "not_chat",
          reason:
            catchAll === "html"
              ? `${base} answers an HTML page for any path, including a made-up one: this is a website, not a chat relay.`
              : `${base} answers HTTP 200 for a made-up path: this is a catch-all endpoint, not a chat relay.`,
          models: [],
        };
      }
    }
    return {
      status: "no_models",
      reason: looksHtml(text, res.headers.get("content-type"))
        ? `${modelsUrl} answered with an HTML page: the chat route exists, but there is no model list to read.`
        : `${modelsUrl} listed no models. The chat route exists, so the provider works; add models in settings.json or refresh later.`,
      models: [],
    };
  }

  return {
    status: "no_models",
    reason: `The chat route exists, but ${modelsUrl} answered HTTP ${res.status}. Add models in settings.json or refresh later.`,
    models: [],
  };
}
