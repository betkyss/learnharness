// openFactory: everything the server runs, opened in order. Settings, tsf.sqlite (pages, cron runs, traces), the model
// catalog, the extensions, the durable harness and its root conversation (the factory agent), the trace projector and
// the cron scheduler. close() shuts it all down.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEPLOY_PENDING_JOB_ID, WORK_BOARD_JOB_ID, tierLabel, toPolicy, type FactoryState } from "@tsf/shared";
import { createModelCatalog, FileCredentialStore, FileModelsStore, openHarness, type DurableHarness } from "#durable";
import { createExtensions, FAUX_RULES } from "../../harness_engineering/index.ts";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { AgentService, promptVars } from "./agent.ts";
import { AuthService } from "./auth.ts";
import { Bus } from "./bus.ts";
import { CronService } from "./cron.ts";
import { openDb } from "./db.ts";
import { DeployService, type DeployExecutor } from "./deploy.ts";
import type { FactoryDeps } from "./deps.ts";
import { SettingsStore } from "./settings.ts";
import { SnippetService } from "./snippets.ts";
import { ThemeService } from "./themes.ts";
import { TicketStore } from "./tickets.ts";
import { TraceStore } from "./traces.ts";
import { PageStore } from "./pages.ts";

export interface Factory extends FactoryDeps {
  durable: DurableHarness;
  close(): Promise<void>;
}

export async function openFactory(
  config: Config,
  log: Logger,
  options: { cron?: boolean; deployMonitor?: boolean; deployExecutor?: DeployExecutor } = {},
): Promise<Factory> {
  const { dataDir } = config.paths;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const bus = new Bus();
  const db = openDb(join(dataDir, "tsf.sqlite"));
  const settings = new SettingsStore(config.paths.settingsFile, log);
  const pages = new PageStore(db, bus);
  const tickets = new TicketStore(db, bus);
  const deploy = new DeployService(
    { rootDir: config.paths.rootDir, tsfDir: config.paths.tsfDir, dataDir, settings, tickets, bus, log },
    options.deployExecutor,
  );
  const cron = new CronService(settings, db, bus, log);
  const snippets = new SnippetService(settings, () => promptVars({ config, settings }));
  const themes = new ThemeService(settings);
  const traces = new TraceStore(db, log);
  const credentials = new FileCredentialStore(join(dataDir, "auth.json"));
  const modelsStore = new FileModelsStore(join(dataDir, "models-cache.json"));
  const catalog = createModelCatalog({
    provider: config.provider,
    cacheFile: join(dataDir, "openrouter-models.json"),
    credentials,
    modelsStore,
    fauxRules: FAUX_RULES,
    log,
  });
  await catalog.refreshProvider("antigravity", { allowNetwork: false });
  let agent: AgentService | undefined;
  let applied: Promise<void> = Promise.resolve();
  function applySettings(changeCatalog?: () => Promise<void>): Promise<void> {
    applied = applied.catch(() => {}).then(async () => {
      try {
        if (changeCatalog) await changeCatalog();
      } finally {
        const current = settings.get();
        await catalog.ensure(current.models.stack);
        await deps.agent().apply(current);
      }
    }).finally(() => bus.changed());
    return applied;
  }
  const auth = new AuthService(catalog, bus, log, config.provider === "faux", credentials,
    (change) => applySettings(change));
  await auth.refresh();
  const lifecycle = new AbortController();
  await catalog.ensure(settings.get().models.stack);

  const deps: FactoryDeps = {
    config,
    log,
    bus,
    catalog,
    auth,
    settings,
    async patchSettings(patch) {
      const next = settings.patch(patch);
      await applied;
      return next;
    },
    pages,
    tickets,
    deploy,
    cron,
    snippets,
    themes,
    traces,
    agent: () => {
      if (!agent) throw new Error("The agent is not open yet");
      return agent;
    },
    state: () => state(),
    ui: (command) => bus.emit({ type: "ui", command }),
  };

  const entries = createExtensions(deps);
  const durable = await openHarness({
    dbPath: join(dataDir, "agent.sqlite"),
    catalog,
    extensions: entries.map((e) => e.extension),
    compaction: () => agent?.compactionPolicy() ?? toPolicy(128_000, settings.get().agent.compaction),
    defaultCwd: config.paths.rootDir,
    log,
  });
  const stopTraces = traces.start(durable.harness, () => bus.changed());
  const root = await durable.harness.root(durable.ctx);
  agent = new AgentService(deps, durable, entries, root);
  await agent.apply();
  await agent.watch();
  durable.harness.resume();

  const unsubscribe = settings.subscribe(() => {
    void applySettings().catch((error) => log.error("agent.apply_failed", { error: String(error) }));
  });
  if (config.provider !== "faux" && auth.isConfigured("antigravity") && process.env.PI_OFFLINE === undefined) {
    void applySettings(async () => {
      await catalog.refreshProvider("antigravity", { signal: lifecycle.signal });
      await auth.refresh();
    }).catch((error) => {
      if (!lifecycle.signal.aborted) log.warn("models.refresh_failed", { provider: "antigravity", error: String(error) });
    });
  }
  settings.watch();
  cron.setGate((job) => {
    if (job.id === WORK_BOARD_JOB_ID) {
      if (agent && agent.info().status !== "idle") return "the agent is busy";
      return tickets.actionable().length ? undefined : "the board has no actionable tickets";
    }
    if (job.id === DEPLOY_PENDING_JOB_ID) {
      if (agent && agent.info().status !== "idle") return "the agent is busy";
      if (!tickets.pendingDeploy().length) return "no tickets awaiting deploy";
      const st = deploy.status();
      if (st.deploying) return "a deploy is already running";
      return st.reachable ? undefined : `MacBook (${st.host}) is offline`;
    }
    return undefined;
  });
  if (options.deployMonitor !== false) deploy.start();
  if (options.cron !== false) cron.start((job, at, requestId) => agent!.sendCron(job, at, requestId));

  function state(): FactoryState {
    const s = settings.get();
    const a = deps.agent();
    const active = a.model(s);
    const authWarnings: string[] = [];
    if (config.provider !== "faux") {
      if (active.provider === "openrouter" && !auth.isConfigured("openrouter")) {
        authWarnings.push(
          `OPENROUTER_API_KEY is not set. Add it to ${join(config.paths.rootDir, ".env")} and restart, or select a grade with a connected subscription in Settings > Model.`,
        );
      } else if (active.provider === "openai-codex" && !auth.isConfigured("openai-codex")) {
        authWarnings.push("OpenAI Codex is not connected. Sign in under Settings > Model or run: tsf auth login openai-codex.");
      } else if (active.provider === "antigravity" && !auth.isConfigured("antigravity")) {
        authWarnings.push("Google Antigravity is not connected. Sign in under Settings > Model or run: tsf auth login antigravity.");
      }
    }
    const providers = auth.providers();
    const models = s.models.stack.map((row) => a.modelView(row));
    const authLogin = auth.loginState();
    return {
      name: s.name,
      version: config.version,
      provider: config.provider === "faux" ? "faux" : active.provider,
      providers,
      ...(authLogin ? { authLogin } : {}),
      timeZone: config.timeZone,
      settings: s,
      agent: a.info(),
      models,
      tools: a.tools(s),
      extensions: a.extensions(s),
      ...pages.tree(),
      tickets: tickets.list(),
      deployTarget: deploy.status(),
      cron: cron.list(),
      spend: traces.spend(),
      today: traces.today(),
      warnings: [
        ...config.warnings,
        ...authWarnings,
        ...settings.warnings,
        ...models.filter((m) => !m.available).map((m) => {
          const label = s.models.showAsTiers ? tierLabel(m.grade) : m.model;
          const provider = providers.find((p) => p.id === m.provider)?.name ?? m.provider;
          return `${label} is unavailable on ${provider}. Pick another model in Settings > Model.`;
        }),
      ],
    };
  }

  log.info("factory.opened", {
    provider: config.provider === "faux" ? "faux" : agent.model().provider,
    model: agent.model().model,
    workspace: agent.info().cwd,
    conversation: root.id,
    dataDir,
  });

  return {
    ...deps,
    durable,
    async close() {
      lifecycle.abort();
      cron.stop();
      deploy.stop();
      settings.close();
      unsubscribe();
      await auth.close();
      await applied.catch(() => {});
      await agent?.close();
      stopTraces();
      await durable.close();
      db.close();
      log.info("factory.closed", {});
    },
  };
}
