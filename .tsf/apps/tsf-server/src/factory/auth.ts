// Provider authentication service: reports auth status for OpenRouter, OpenAI Codex, and Google Antigravity, and
// orchestrates interactive OAuth login/logout (plus dynamic model catalog refresh for Antigravity).
import type { AuthEvent, AuthInteraction, AuthPrompt, CredentialStore } from "@earendil-works/pi-ai";
import type { AuthLoginMethod, AuthLoginState, AuthState, ModelProvider, ProviderModelOption, ProviderStatus } from "@tsf/shared";
import type { LoggerLike, ModelCatalog, ModelInfo } from "#durable";
import type { Bus } from "./bus.ts";

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

interface ActiveLogin {
  provider: ModelProvider;
  ctrl: AbortController;
  state: AuthLoginState;
  done: Promise<void>;
  submitCode?: (code: string) => void;
}

const LOGIN_READY_TIMEOUT_MS = 20_000;

const OAUTH_PROVIDERS = new Set<ModelProvider>(["openai-codex", "antigravity"]);

const PROVIDER_LABEL: Record<ModelProvider, string> = {
  openrouter: "OpenRouter",
  "openai-codex": "OpenAI Codex",
  antigravity: "Google Antigravity",
};

const toOption = (m: ModelInfo): ProviderModelOption => ({
  id: m.id,
  name: m.name,
  contextWindow: m.contextWindow,
  reasoning: m.reasoning,
  vision: m.vision,
});

export class AuthService {
  private readonly catalog: ModelCatalog;
  private readonly bus: Bus;
  private readonly log: LoggerLike;
  private readonly faux: boolean;
  private readonly credentials: CredentialStore;
  private statuses: ProviderStatus[] = [];
  private active?: ActiveLogin;

  private readonly changeCatalog: (change: () => Promise<void>) => Promise<void>;

  constructor(catalog: ModelCatalog, bus: Bus, log: LoggerLike, faux: boolean, credentials: CredentialStore, changeCatalog: (change: () => Promise<void>) => Promise<void>) {
    this.changeCatalog = changeCatalog;
    this.catalog = catalog;
    this.bus = bus;
    this.log = log;
    this.faux = faux;
    this.credentials = credentials;
  }

  /** Re-check provider auth without triggering network token refreshes. */
  async refresh(): Promise<ProviderStatus[]> {
    const codexModels = this.catalog.providerModels("openai-codex").map(toOption);
    const antigravityModels = this.catalog.providerModels("antigravity").map(toOption);
    if (this.faux) {
      this.statuses = [
        { id: "openrouter", name: "OpenRouter", authType: "api_key", isSubscription: false, configured: false },
        { id: "openai-codex", name: "OpenAI Codex", authType: "oauth", isSubscription: true, configured: false, models: codexModels },
        { id: "antigravity", name: "Google Antigravity", authType: "oauth", isSubscription: true, configured: false, models: antigravityModels },
      ];
      return this.providers();
    }
    const [orCheck, codexCheck, agCheck, agCred] = await Promise.all([
      this.catalog.models.checkAuth("openrouter").catch(() => undefined),
      this.catalog.models.checkAuth("openai-codex").catch(() => undefined),
      this.catalog.models.checkAuth("antigravity").catch(() => undefined),
      this.credentials.read("antigravity").catch(() => undefined),
    ]);
    const agEmail = agCred?.type === "oauth" && typeof agCred.email === "string" && agCred.email ? agCred.email : undefined;
    this.statuses = [
      {
        id: "openrouter",
        name: "OpenRouter",
        authType: "api_key",
        isSubscription: false,
        configured: !!orCheck,
        ...(orCheck?.source ? { source: orCheck.source } : {}),
      },
      {
        id: "openai-codex",
        name: "OpenAI Codex",
        authType: "oauth",
        isSubscription: true,
        configured: !!codexCheck,
        ...(codexCheck ? { source: "ChatGPT Plus/Pro" } : {}),
        models: codexModels,
      },
      {
        id: "antigravity",
        name: "Google Antigravity",
        authType: "oauth",
        isSubscription: true,
        configured: !!agCheck,
        ...(agCheck ? { source: agEmail ? `Google (${agEmail})` : "Google Antigravity" } : {}),
        models: antigravityModels,
      },
    ];
    return this.providers();
  }

  providers(): ProviderStatus[] {
    return structuredClone(this.statuses);
  }

  isConfigured(provider: ModelProvider): boolean {
    return !!this.statuses.find((p) => p.id === provider)?.configured;
  }

  loginState(): AuthLoginState | undefined {
    return this.active ? { ...this.active.state } : undefined;
  }

  state(): AuthState {
    const login = this.loginState();
    return { providers: this.providers(), ...(login ? { login } : {}) };
  }

  async startLogin(provider: ModelProvider, method: AuthLoginMethod = "browser"): Promise<AuthLoginState> {
    if (!OAUTH_PROVIDERS.has(provider)) {
      throw new AuthError(`OAuth login is only supported for openai-codex and antigravity (got ${provider}).`);
    }
    if (this.faux) throw new AuthError("OAuth login is not available while running on the faux model.");
    if (method !== "browser" && method !== "device_code") throw new AuthError('method must be "browser" or "device_code".');
    if (provider === "antigravity" && method !== "browser") {
      throw new AuthError('Google Antigravity OAuth only supports the "browser" login method.');
    }

    if (this.active && (this.active.state.status === "starting" || this.active.state.status === "pending")) {
      throw new AuthError("A sign-in is already in progress. Cancel it before starting another.");
    }

    const ctrl = new AbortController();
    const state: AuthLoginState = { provider, method, status: "starting" };
    let resolveReady!: () => void;
    const ready = new Promise<void>((r) => (resolveReady = r));

    const entry: ActiveLogin = {
      provider,
      ctrl,
      state,
      done: Promise.resolve(),
    };
    this.active = entry;

    const interaction: AuthInteraction = {
      signal: ctrl.signal,
      prompt: async (prompt: AuthPrompt): Promise<string> => {
        if (prompt.type === "select") {
          // Yield one tick so pi-ai's lazy crypto import in openai-codex OAuth finishes initializing before createState().
          await new Promise<void>((r) => setImmediate(r));
          return method;
        }
        if (prompt.type === "manual_code") {
          return new Promise<string>((resolve, reject) => {
            const sig = prompt.signal ?? ctrl.signal;
            const cleanup = () => {
              if (entry.submitCode === deliver) entry.submitCode = undefined;
              state.acceptsCode = false;
              sig.removeEventListener("abort", onAbort);
            };
            const onAbort = () => {
              cleanup();
              reject(new Error("Cancelled"));
            };
            const deliver = (code: string) => {
              cleanup();
              resolve(code);
            };
            if (sig.aborted) {
              reject(new Error("Cancelled"));
              return;
            }
            entry.submitCode = deliver;
            state.acceptsCode = true;
            sig.addEventListener("abort", onAbort, { once: true });
            this.bus.changed();
          });
        }
        throw new Error(`Unsupported OAuth prompt type: ${prompt.type}`);
      },
      notify: (event: AuthEvent) => {
        if (event.type === "auth_url") {
          state.status = "pending";
          state.url = event.url;
          state.instructions = event.instructions;
          resolveReady();
          this.bus.changed();
        } else if (event.type === "device_code") {
          state.status = "pending";
          state.userCode = event.userCode;
          state.verificationUri = event.verificationUri;
          resolveReady();
          this.bus.changed();
        } else if (event.type === "progress" || event.type === "info") {
          state.instructions = event.message;
          this.bus.changed();
        }
      },
    };

    entry.done = (async () => {
      try {
        await this.catalog.models.login(provider, "oauth", interaction, { agentName: "tsf" });
        if (provider === "antigravity") {
          await this.changeCatalog(async () => {
            // A new login can select another Google account. Drop the old catalog even if discovery fails.
            await this.catalog.resetProviderCatalog("antigravity");
            await this.catalog.refreshProvider("antigravity", { force: true, signal: ctrl.signal });
          }).catch((error) => {
            this.log.warn("auth.models_refresh_failed", { provider, error: String(error) });
          });
        }
        await this.refresh();
        state.status = "completed";
        state.acceptsCode = false;
        delete state.error;
        this.log.info("auth.login_completed", { provider, method });
      } catch (error) {
        state.acceptsCode = false;
        if (ctrl.signal.aborted) {
          state.status = "cancelled";
          delete state.error;
          this.log.info("auth.login_cancelled", { provider, method });
        } else {
          state.status = "failed";
          state.error = error instanceof Error ? error.message : String(error);
          this.log.warn("auth.login_failed", { provider, method, error: state.error });
        }
      } finally {
        entry.submitCode = undefined;
        delete state.url;
        delete state.verificationUri;
        delete state.userCode;
        delete state.instructions;
        resolveReady();
        this.bus.changed();
      }
    })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((r) => {
      timer = setTimeout(r, LOGIN_READY_TIMEOUT_MS);
    });
    try {
      await Promise.race([ready, timeout]);
    } finally {
      clearTimeout(timer);
    }
    return { ...state };
  }

  submitCode(provider: ModelProvider, raw: string): AuthLoginState {
    if (!OAUTH_PROVIDERS.has(provider)) {
      throw new AuthError(`OAuth login is only supported for openai-codex and antigravity (got ${provider}).`);
    }
    const code = raw.trim();
    if (!code) throw new AuthError("Paste the authorization code or full callback URL.");
    if (!this.active || this.active.provider !== provider || !this.active.submitCode) {
      throw new AuthError(`No active ${PROVIDER_LABEL[provider]} login is waiting for a code.`);
    }
    this.active.state.instructions = "Exchanging authorization code...";
    this.active.submitCode(code);
    this.bus.changed();
    return { ...this.active.state };
  }

  async cancelLogin(provider?: ModelProvider): Promise<void> {
    if (!this.active) return;
    if (provider && this.active.provider !== provider) return;
    const current = this.active;
    if (current.state.status === "starting" || current.state.status === "pending") {
      current.ctrl.abort();
      await current.done.catch(() => {});
    }
    if (this.active === current) this.active = undefined;
    this.bus.changed();
  }

  async refreshModels(provider: ModelProvider): Promise<AuthState> {
    if (provider !== "antigravity") {
      throw new AuthError(`Dynamic model refresh is only supported for antigravity (got ${provider}).`);
    }
    if (this.faux) throw new AuthError("Model refresh is not available while running on the faux model.");
    await this.refresh();
    if (!this.isConfigured(provider)) {
      throw new AuthError("Google Antigravity is not connected. Sign in first.");
    }
    try {
      await this.changeCatalog(() => this.catalog.refreshProvider(provider, { force: true }));
    } catch (error) {
      throw new AuthError(error instanceof Error ? error.message : String(error));
    }
    await this.refresh();
    this.log.info("auth.models_refreshed", {
      provider,
      models: this.statuses.find((p) => p.id === provider)?.models?.length ?? 0,
    });
    this.bus.changed();
    return this.state();
  }

  async logout(provider: ModelProvider): Promise<AuthState> {
    if (!OAUTH_PROVIDERS.has(provider)) {
      throw new AuthError(`OAuth logout is only supported for openai-codex and antigravity (got ${provider}).`);
    }
    await this.cancelLogin(provider);
    if (!this.faux) {
      await this.catalog.models.logout(provider);
      if (provider === "antigravity") await this.changeCatalog(() => this.catalog.resetProviderCatalog("antigravity"));
    }
    await this.refresh();
    this.log.info("auth.logged_out", { provider });
    this.bus.changed();
    return this.state();
  }

  async close(): Promise<void> {
    if (!this.active) return;
    const current = this.active;
    current.ctrl.abort();
    await current.done.catch(() => {});
    this.active = undefined;
  }
}
