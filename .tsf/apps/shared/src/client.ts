// Typed client for one TSF server. Works in browsers (session cookie) and Node (bearer token).
import type { Frame } from "./api.ts";
import type { TeamFrame } from "./team.ts";
import { ROUTES, routePath, type RouteId } from "./routes.ts";

export class TsfError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "TsfError";
    this.code = code;
    this.status = status;
  }
}

export interface CallOptions {
  params?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export const newRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export class TsfClient {
  readonly baseUrl: string;
  private readonly token?: string;

  /** `baseUrl` "" means same origin (the browser). Without a token the browser's session cookie authenticates. */
  constructor(baseUrl: string, token?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
  }

  private headers(json: boolean): Record<string, string> {
    return {
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  async call<T>(id: RouteId, options: CallOptions = {}): Promise<T> {
    const route = ROUTES[id];
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let reply: Response;
    try {
      reply = await fetch(this.baseUrl + routePath(id, options.params, options.query), {
        method: route.method,
        signal,
        credentials: "same-origin",
        headers: this.headers(options.body !== undefined),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch (cause) {
      if (options.signal?.aborted) throw cause;
      throw new TsfError("offline", `Cannot reach the factory at ${this.baseUrl || "this origin"}`);
    }
    const txt = await reply.text();
    let payload: unknown;
    try {
      payload = txt ? JSON.parse(txt) : undefined;
    } catch {
      payload = txt;
    }
    if (!reply.ok) {
      const exc = (payload as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new TsfError(exc?.code ?? `http_${reply.status}`, exc?.message ?? `${reply.status} ${reply.statusText}`, reply.status);
    }
    return payload as T;
  }

  /** Open GET /v1/stream and yield frames until it ends or `signal` aborts. */
  stream(signal: AbortSignal, idleMs = 45_000): AsyncGenerator<Frame> {
    return this.frames<Frame>(ROUTES.stream.path, signal, idleMs);
  }

  /** Level 3: GET /v1/team/stream, the team's cards and conversations. */
  teamStream(signal: AbortSignal, idleMs = 45_000): AsyncGenerator<TeamFrame> {
    return this.frames<TeamFrame>(ROUTES.teamStream.path, signal, idleMs);
  }

  private async *frames<T>(path: string, signal: AbortSignal, idleMs: number): AsyncGenerator<T> {
    const response = await fetch(this.baseUrl + path, {
      signal,
      credentials: "same-origin",
      headers: { ...this.headers(false), accept: "text/event-stream" },
    });
    if (!response.ok || !response.body) throw new TsfError(`http_${response.status}`, `Stream failed: ${response.status}`, response.status);
    for await (const message of readSse(response.body, idleMs)) {
      if (!message.data) continue;
      yield JSON.parse(message.data) as T;
    }
  }
}

export interface SseMessage {
  event: string;
  data: string;
}

/** Parse a Server-Sent Events body. The server pings every 15 s, so `idleMs` of silence means a dead socket. */
export async function* readSse(body: ReadableStream<Uint8Array>, idleMs = 45_000): AsyncGenerator<SseMessage> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  let buffer = "";
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TsfError("offline", `No data for ${idleMs / 1000}s`)), idleMs);
      });
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (chunk.done) return;
      buffer += chunk.value.replaceAll("\r\n", "\n");
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let event = "message";
        const payload: string[] = [];
        for (const row of block.split("\n")) {
          if (!row || row.startsWith(":")) continue;
          const colon = row.indexOf(":");
          const field = colon < 0 ? row : row.slice(0, colon);
          const v = colon < 0 ? "" : row.slice(colon + 1).replace(/^ /, "");
          if (field === "event") event = v;
          else if (field === "data") payload.push(v);
        }
        if (payload.length) yield { event, data: payload.join("\n") };
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
