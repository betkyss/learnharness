// Bridge for pi-antigravity (Rahularya01/pi-antigravity) into pi-ai's Provider interface.
// pi-antigravity publishes erasable TypeScript under node_modules/pi-antigravity/src/ with .js relative specifiers, so a
// small scoped node:module hook resolves .js -> .ts and strips types only inside that directory.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  Api,
  AssistantMessageEventStream,
  Model,
  OAuthCredential,
  OAuthCredentials,
  OAuthLoginCallbacks,
  Provider,
  RefreshModelsContext,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";

interface AntigravityModelConfig {
  id: string;
  name: string;
  reasoning: boolean;
  input: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
  thinkingLevelMap?: Record<string, string | null>;
}

interface AntigravityOAuthModule {
  loginAntigravity(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials & { projectId?: string; email?: string }>;
  refreshAntigravityToken(credentials: OAuthCredentials): Promise<OAuthCredentials & { projectId?: string; email?: string }>;
  getApiKey(credentials: OAuthCredentials): string;
}

interface AntigravityModelsModule {
  ANTIGRAVITY_MODELS: AntigravityModelConfig[];
  ANTIGRAVITY_ROUTING: Record<string, unknown>;
  getCurrentAntigravityCatalog(): { models: AntigravityModelConfig[]; routing: Record<string, unknown> };
  applyAntigravityCatalog(catalog: { models: AntigravityModelConfig[]; routing: Record<string, unknown> }): void;
  getAntigravityModelCost(id: string): AntigravityModelConfig["cost"] | undefined;
  clearModelEnumCache(): void;
}

interface AntigravityDiscoveryModule {
  refreshAntigravityModels(context: RefreshModelsContext): Promise<AntigravityModelConfig[]>;
}

interface AntigravityStreamModule {
  ANTIGRAVITY_API: string;
  streamAntigravity(
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions & { reasoning?: string },
  ): AssistantMessageEventStream;
}

interface AntigravityClientModule {
  DEFAULT_ENDPOINT: string;
}

const require = createRequire(import.meta.url);
const srcDir = resolve(dirname(require.resolve("pi-antigravity/package.json")), "src");
const srcPrefix = pathToFileURL(`${srcDir}/`).href;

// The upstream package keeps routing and model enums in module globals. Scope its
// module graph to a catalog so factories opened in one process cannot share them.
// Node's synchronous ESM loader caches require() by filename, ignoring URL queries.
// Give each instance its own virtual directory, but read the pinned package files.
let catalogId = 0;
const packagePath = (url: string) => fileURLToPath(url.replace(/\/\.tsf-catalog-\d+\//, "/"));
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(srcPrefix)) return { url: specifier, shortCircuit: true };
    if (context.parentURL?.startsWith(srcPrefix) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      const url = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
      if (url.href.startsWith(srcPrefix) && existsSync(packagePath(url.href))) {
        return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith(srcPrefix)) return nextLoad(url, context);
    const path = packagePath(url);
    if (!path.endsWith(".ts")) return nextLoad(url, context);
    let source: string;
    if (path === join(srcDir, "auth/accounts.ts")) {
      // pi-ai owns all credential persistence. A hard quota error must reach its caller.
      source = `
        export const failoverToNextAccount = async () => undefined;
        export const listAccounts = () => [];
        export const rememberAccount = () => {};
        export const syncCurrentAuth = () => {};
        export const updateRememberedAccount = () => {};
        export const removeAccount = () => {};
        export const activateAccount = () => { throw new Error("Sign in through the factory"); };
      `;
    } else if (path === join(srcDir, "utils/credits.ts")) {
      // The upstream credit check reads Pi settings on every stream.
      source = `
        import { antigravityEnv } from "./util.js";
        export const isCreditsEnabled = () => {
          const value = antigravityEnv("USE_CREDITS") ?? antigravityEnv("USE_G1_CREDITS") ?? process.env.USE_G1_CREDITS;
          return ["1", "true", "yes", "on", "enable", "enabled"].includes(value?.trim().toLowerCase());
        };
      `;
    } else {
      source = stripTypeScriptTypes(readFileSync(path, "utf8"), { mode: "strip", sourceUrl: path });
    }
    return { format: "module", shortCircuit: true, source };
  },
});

export interface AntigravityCatalogHandle {
  readonly provider: Provider;
  all(): Model<Api>[];
  find(id: string): Model<Api> | undefined;
  resetCatalog(): void;
}

export function buildAntigravityCatalog(): AntigravityCatalogHandle {
  const scope = ++catalogId;
  const load = <T>(path: string): T => require(`${srcPrefix}.tsf-catalog-${scope}/${path}`) as T;
  const oauthMod = load<AntigravityOAuthModule>("auth/oauth.ts");
  const modelsMod = load<AntigravityModelsModule>("models/models.ts");
  const discoveryMod = load<AntigravityDiscoveryModule>("models/discovery.ts");
  const streamMod = load<AntigravityStreamModule>("stream/stream.ts");
  const clientMod = load<AntigravityClientModule>("client/client.ts");
  const bootstrap = [
    ["gemini-4-neon", "Gemini 4 Neon", "gemini-3.1-pro"],
    ["gemini-4-hydrogen", "Gemini 4 Hydrogen", "gemini-3.8-flash"],
    ["claude-opus-5-5", "Claude Opus 5.5", "claude-opus-4-6"],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5", "claude-sonnet-4-6"],
  ] as const;
  const resetCatalog = () => {
    const models = bootstrap.map(([id, name, template]) => {
      const base = modelsMod.ANTIGRAVITY_MODELS.find((m) => m.id === template) ?? modelsMod.ANTIGRAVITY_MODELS[0];
      return {
        ...base, id, name, contextWindow: 1_048_576,
        maxTokens: id.startsWith("gemini") ? 262_144 : 128_000,
        cost: modelsMod.getAntigravityModelCost(id) ?? base.cost,
        thinkingLevelMap: {
          off: null, minimal: null, low: "low", medium: "medium", high: "high",
          xhigh: id.startsWith("gemini") ? "xhigh" : null, max: null,
        },
      };
    });
    modelsMod.applyAntigravityCatalog({
      models: [...models, ...modelsMod.ANTIGRAVITY_MODELS],
      routing: { ...modelsMod.ANTIGRAVITY_ROUTING },
    });
    modelsMod.clearModelEnumCache();
  };
  resetCatalog();
  const all = (): Model<Api>[] => modelsMod.getCurrentAntigravityCatalog().models.map((config) => ({
    ...config, api: streamMod.ANTIGRAVITY_API, provider: "antigravity", baseUrl: clientMod.DEFAULT_ENDPOINT,
  } as Model<Api>));

  const runStream = (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const reasoning = options?.reasoning === "max" ? "xhigh" : options?.reasoning;
    return streamMod.streamAntigravity(model, context, {
      ...options,
      ...(reasoning !== undefined ? { reasoning } : {}),
    });
  };

  const provider: Provider = {
    id: "antigravity",
    name: "Google Antigravity",
    baseUrl: clientMod.DEFAULT_ENDPOINT,
    auth: {
      oauth: {
        name: "Google Antigravity",
        isSubscription: true,
        login: async (interaction) => {
          const promptCtrl = new AbortController();
          const onAbort = () => promptCtrl.abort(interaction.signal.reason);
          if (interaction.signal.aborted) promptCtrl.abort(interaction.signal.reason);
          else interaction.signal.addEventListener("abort", onAbort, { once: true });
          try {
            const creds = await oauthMod.loginAntigravity({
              signal: interaction.signal,
              onAuth: ({ url, instructions }) => {
                interaction.notify({ type: "auth_url", url, instructions });
              },
              onDeviceCode: (info) => {
                interaction.notify({ type: "device_code", ...info });
              },
              onProgress: (message) => {
                interaction.notify({ type: "progress", message });
              },
              onSelect: (prompt) =>
                interaction.prompt({
                  type: "select",
                  message: prompt.message,
                  options: prompt.options,
                  signal: interaction.signal,
                }),
              onPrompt: async (prompt) => {
                if (prompt.message.startsWith("Invalid callback")) {
                  interaction.notify({ type: "info", message: prompt.message });
                }
                return interaction.prompt({
                  type: "manual_code",
                  message: prompt.message,
                  placeholder: prompt.placeholder,
                  signal: promptCtrl.signal,
                });
              },
            });
            return { type: "oauth", ...creds } as OAuthCredential;
          } finally {
            promptCtrl.abort();
            interaction.signal.removeEventListener("abort", onAbort);
          }
        },
        refresh: async (credential) => {
          const refreshed = await oauthMod.refreshAntigravityToken(credential);
          return { type: "oauth", ...refreshed } as OAuthCredential;
        },
        toAuth: async (credential) => ({
          apiKey: oauthMod.getApiKey(credential),
        }),
      },
    },
    getModels: all,
    getAllModels: all,
    refreshModels: async (context) => {
      if (!context.allowNetwork && !context.stored) {
        resetCatalog();
      }
      await discoveryMod.refreshAntigravityModels(context);
    },
    stream: (model, context, options) => runStream(model, context, options as SimpleStreamOptions | undefined),
    streamSimple: runStream,
  };

  return {
    provider,
    all,
    find: (id) => all().find((m) => m.id === id),
    resetCatalog,
  };
}
