import { LearningStore } from "../learning-friction/store.ts";
import { LEARNING_JOB } from "@tsf/shared";
// openFactory: everything the server runs, opened in order. Settings, tsf.sqlite (pages, cron runs, traces, subagents,
// job runs, preferences, tool summaries), the model catalog, the classifier model, the extensions, the durable harness
// and its root conversation (the factory agent), the trace projector, subagents and jobs picking up where they were,
// and the cron scheduler. close() shuts it all down.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEPLOY_PENDING_JOB_ID, WORK_BOARD_JOB_ID, providerLabel, providerOf, tierLabel, toPolicy, type FactoryState, type ModelProvider } from "@tsf/shared";
import { createModelCatalog, FileCredentialStore, FileModelsStore, openHarness, type DurableHarness } from "#durable";
import { createClassifier } from "#classifier";
import { createExtensions, FAUX_RULES } from "../../harness_engineering/index.ts";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { AgentService, promptVars } from "./agent.ts";
import { AuthService } from "./auth.ts";
import { Bus } from "./bus.ts";
import { CronService } from "./cron.ts";
import { openDb } from "./db.ts";
import { DeployService, type DeployExecutor } from "./deploy.ts";
import type { ExtensionEntry, FactoryDeps } from "./deps.ts";
import { SettingsStore } from "./settings.ts";
import { SnippetService } from "./snippets.ts";
import { ThemeService } from "./themes.ts";
import { TicketStore } from "./tickets.ts";
import { TraceStore } from "./traces.ts";
import { ComponentStore, PageStore } from "./pages.ts";
import { JobService } from "./jobs.ts";
import { runText } from "../../harness_engineering/jobs/tools/jobs.ts";
import { PreferenceService } from "./preferences.ts";
import { SubagentService } from "./subagents.ts";
import { ToolSummaryService } from "./summaries.ts";
import { TelegramService, type TelegramApi } from "./telegram.ts";
import { CommandService } from "./commands.ts";
import { listProvider, type ListProvider } from "./lists.ts";
import type { MemberContext, TeamHandle } from "../team/handle.ts";

export interface Factory extends FactoryDeps {
  durable: DurableHarness;
  activate(): void;
  close(): Promise<void>;
}

export interface FactoryOptions {
  domain?: ReturnType<typeof openDb>;
  owner?: Factory;
  deployMonitor?: boolean;
  deployExecutor?: DeployExecutor;
  telegramMonitor?: boolean;
  telegramApi?: TelegramApi;
  telegramToken?: string;
  member: MemberContext;
  team: TeamHandle;
  cron?: boolean;
  jobsDir?: string;
}

/** Which catalog extensions a member installs: its team entry's ids in catalog order, or all of them for ["*"]. The
 * factory and team extensions are always in, and the subagent base whenever subagents are. */
export function selectExtensions(entries: ExtensionEntry[], wanted: readonly string[], log: Logger, member: string): ExtensionEntry[] {
  const all = wanted.includes("*");
  const names = new Set(entries.map((e) => e.extension.name));
  const unknown = wanted.filter((w) => w !== "*" && !names.has(w));
  if (unknown.length) log.warn("member.unknown_extensions", { member, unknown, catalog: [...names] });
  return entries.filter((e) => all || e.subagentOnly || e.locked || e.extension.name === "team" || wanted.includes(e.extension.name));
}

export async function openFactory(config: Config, log: Logger, options: FactoryOptions): Promise<Factory> {
  const { member, team } = options;
  const { dataDir } = member.paths;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const bus = new Bus();
  const personal = openDb(join(dataDir, "tsf.sqlite"));
  const db = options.domain ?? personal;
  const owner = options.owner;
  const monitor = member.entry().list === "kanban" && !owner;
  const settings = new SettingsStore(member.paths.settingsFile, log, { look: member.look, defaults: member.defaults });
  const pages = new PageStore(db, bus, options.domain ? member.id : undefined);
  const learning = new LearningStore(db, pages);
  const components = new ComponentStore(db, join(config.harnessDir, "pages", "components"), bus);
  const tickets = owner?.tickets ?? new TicketStore(db, bus);
  const commands = owner?.commands ?? new CommandService(config, tickets, () => deps.agent());
  const deploy = owner?.deploy ?? new DeployService(
    { rootDir: config.paths.rootDir, tsfDir: config.paths.tsfDir, dataDir: config.paths.dataDir, settings, tickets, bus, log },
    options.deployExecutor,
  );
  const telegram = owner?.telegram ?? new TelegramService({
    settings,
    tickets,
    commands,
    deploy,
    db,
    bus,
    log,
    dataDir: config.paths.dataDir,
    agent: () => deps.agent(),
    api: options.telegramApi,
    token: options.telegramToken,
  });
  if (monitor) deploy.setOnReachability((status) => {
    void telegram.notifyReachability(status);
  });
  const cron = new CronService(settings, db, bus, log, options.domain ? member.id : undefined, personal, config.importedRoute);
  const snippets = new SnippetService(settings, () => promptVars({ config, settings, member, team }));
  const themes = new ThemeService(settings);
  const traces = new TraceStore(personal, log);
  const credentials = new FileCredentialStore(join(dataDir, "auth.json"));
  const modelsStore = new FileModelsStore(join(dataDir, "models-cache.json"));
  const catalog = createModelCatalog({
    provider: config.provider,
    cacheFile: join(dataDir, "openrouter-models.json"),
    credentials,
    modelsStore,
    fauxRules: FAUX_RULES,
    log,
    // Relay providers come from settings.json; their keys from the environment loadEnv filled.
    relay: { cacheDir: join(dataDir, "relay-models"), providers: settings.get().providers },
  });
  await catalog.refreshProvider("antigravity", { allowNetwork: false });
  const classifier = createClassifier({
    offline: config.provider === "faux",
    log,
    onCall: (call) => {
      traces.recordAux({ kind: "classifier", caller: call.caller, model: call.model, cost: call.cost, ms: call.ms, detail: call.questions.join(", ") });
      bus.changed();
    },
  });
  const preferences = new PreferenceService(personal, bus, log);

  const lifecycle = new AbortController();
  let agent: AgentService | undefined;
  let applied: Promise<void> = Promise.resolve();
  function applySettings(changeCatalog?: () => Promise<void>): Promise<void> {
    applied = applied
      .catch(() => {})
      .then(async () => {
        try {
          const current = settings.get();
          // A settings change may add, change or drop relays; the catalog follows before the stack is checked.
          catalog.setRelayProviders(current.providers);
          if (changeCatalog) await changeCatalog();
        } finally {
          const current = settings.get();
          await catalog.ensure(current.models.stack);
          await auth.refresh();
          if (config.mode !== "verify" && config.mode !== "connect") await deps.agent().apply(current);
          if (config.mode === "active" && config.provider !== "faux") {
            for (const provider of current.providers) if (catalog.relayStale(provider.id)) discoverInBackground(provider.id);
          }
        }
      })
      .finally(() => bus.changed());
    return applied;
  }
  const auth = new AuthService(
    catalog,
    bus,
    log,
    config.provider === "faux",
    credentials,
    (change) => applySettings(change),
    // What the test button asks: the stack's model for that provider, else the first one discovery or an override knows.
    (provider) =>
      settings.get().models.stack.find((row) => providerOf(row) === provider)?.model ?? catalog.providerModels(provider)[0]?.id,
  );
  await auth.refresh();
  /** Probe a relay off the boot path: a slow or dead endpoint never delays the factory. */
  function discoverInBackground(provider: ModelProvider) {
    if (config.provider === "faux" || process.env.PI_OFFLINE !== undefined || lifecycle.signal.aborted) return;
    void catalog
      .refreshProvider(provider, { force: true, signal: lifecycle.signal })
      .then(async () => {
        if (lifecycle.signal.aborted) return;
        await auth.refresh();
        if (agent && !lifecycle.signal.aborted) await agent.apply();
        if (!lifecycle.signal.aborted) bus.changed();
      })
      .catch((error) => {
        if (!lifecycle.signal.aborted) log.warn("models.relay_refresh_failed", { provider, error: String(error) });
      });
  }
  if (config.mode === "active" && config.provider !== "faux") {
    for (const provider of catalog.providers()) if (provider.relay && catalog.relayStale(provider.id)) discoverInBackground(provider.id);
  }
  traces.onModelError = (provider, message) => auth.providerError(provider, message);
  await catalog.ensure(settings.get().models.stack);
  const subagents = new SubagentService({ config, log, bus, catalog, auth, settings, traces }, personal);

  const deps: FactoryDeps = {
    config,
    member,
    team,
    learningSource() {
      const { sshHost, probeIntervalSec } = (owner?.settings ?? settings).get().kanban;
      return { sshHost, probeIntervalSec };
    },
    list: undefined as unknown as ListProvider,
    log,
    bus,
    catalog,
    auth,
    settings,
    async patchSettings(patch) {
      // A provider whose probe found no chat route cannot run a model: refuse a stack row that names it, with the reason.
      const next = settings.patch(patch, {
        providerProblem: (id) => {
          const status = catalog.relayStatus(id);
          return status?.status === "not_chat" ? status.reason : undefined;
        },
      });
      await applied;
      return next;
    },
    pages,
    learning,
    components,
    tickets,
    commands,
    deploy,
    cron,
    snippets,
    themes,
    traces,
    classifier,
    subagents,
    preferences,
    jobs: undefined as unknown as JobService,
    summaries: undefined as unknown as ToolSummaryService,
    telegram,
    agent: () => {
      if (!agent) throw new Error("The agent is not open yet");
      return agent;
    },
    state: () => state(),
    ui: (command) => bus.emit({ type: "ui", command }),
  };

  deps.list = listProvider(member.entry().list, deps);
  deps.jobs = new JobService(() => deps, db, options.jobsDir ?? member.paths.jobsDir);
  deps.summaries = new ToolSummaryService(() => deps, personal);
  const jobs = deps.jobs;
  // A page shows what the run that wrote it cost: the whole job run when a job asked for it.
  pages.costOf = (origin) => (origin.jobRunId !== undefined ? (jobs.getRun(origin.jobRunId)?.cost ?? 0) : traces.runCost(origin.runId));
  await jobs.discover();
  cron.setJobs(jobs);

  const entries = selectExtensions(createExtensions(deps), member.entry().extensions, log, member.id);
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
  if (config.mode !== "verify" && config.mode !== "connect") await agent.apply();
  await agent.watch();
  // Eager preferences load into a context when it starts: a new context or a compaction refreshes the snapshot.
  const stopPreferences = durable.harness.subscribeCommits((publication) => {
    for (const change of publication.changes)
      if (change.type === "entry" && change.value.conversationId === root.id && (change.value.kind === "pi.compaction" || change.value.kind === "pi.reset"))
        preferences.load(change.value.kind === "pi.reset" ? "new context" : "compaction");
  });
  let stopSummaries = () => {};
  let stopSubagentChecks = () => {};
  let activated = false;
  function activate() {
    if (activated || config.mode === "verify" || config.mode === "connect") return;
    activated = true;
    stopSummaries = deps.summaries.start(durable.harness, root.id as number);
    subagents.attach(durable, entries, (info) => agent!.sendSubagentReport(info, subagents.reporting(info.id)));
    stopSubagentChecks = bus.onChange(() => subagents.check());
    durable.harness.resume();
    if (monitor) commands.recover();
    jobs.onReport((run) => agent!.sendJobReport(run, runText(run)));
    if (config.mode === "active" && !options.domain) jobs.resume();
    jobs.watch();
    startMonitors();
  }

  const unsubscribe = settings.subscribe(() => {
    void applySettings().catch((error) => log.error("agent.apply_failed", { error: String(error) }));
  });
  if (config.mode === "active" && config.provider !== "faux" && auth.isConfigured("antigravity") && process.env.PI_OFFLINE === undefined) {
    void applySettings(async () => {
      await catalog.refreshProvider("antigravity", { signal: lifecycle.signal });
      await auth.refresh();
    }).catch((error) => {
      if (!lifecycle.signal.aborted) log.warn("models.refresh_failed", { provider: "antigravity", error: String(error) });
    });
  }
  if (config.mode !== "verify") settings.watch();
  cron.setGate((job) => {
    if (config.cronEnabled && !config.cronEnabled.includes(member.id + "/" + job.id)) return "Schedule paused for migration";
    if (job.id === WORK_BOARD_JOB_ID) {
      if (agent && agent.info().status !== "idle") return "the agent is busy";
      return tickets.actionable().length ? undefined : "the board has no actionable tickets";
    }
    if (job.id === DEPLOY_PENDING_JOB_ID) {
      if (!job.job && agent && agent.info().status !== "idle") return "the agent is busy";
      if (!tickets.pendingDeploy().length) return "no tickets awaiting deploy";
      const st = deploy.status();
      if (st.deploying) return "a deploy is already running";
      return st.reachable ? undefined : `MacBook (${st.host}) is offline`;
    }
    return undefined;
  });
  function startMonitors() {
    if (monitor && ["deploy","active"].includes(config.mode) && config.provider !== "faux" && options.deployMonitor !== false) deploy.start();
    if (monitor && ["telegram","deploy","active"].includes(config.mode) && config.provider !== "faux" && options.telegramMonitor !== false) telegram.start();
    if (options.cron !== false)
      cron.start(
        (job, at, requestId) => agent!.sendCron(job, at, requestId),
        (job, requestId, at) => {
          if (job.job !== LEARNING_JOB) return { runId: jobs.run(job.job!, { trigger: "cron", request: requestId }).id };
          if (requestId.includes(":manual:")) return { runId: jobs.run(LEARNING_JOB, { trigger: "user", request: requestId }).id };
          if (!cron.learningAllowed(job)) throw new Error("Подтверди расписание, получателя данных и бюджет анализа в Cron.");
          return { runId: jobs.run(LEARNING_JOB, { trigger: "cron", request: requestId, input: { scheduledFor: at, cronApproved: true } }).id };
        },
        config.mode === "active",
      );
  }

  function state(): FactoryState {
    const s = settings.get();
    const a = deps.agent();
    const entry = member.entry();
    const active = a.model(s);
    const authWarnings: string[] = [];
    const envFile = join(config.paths.rootDir, ".env");
    /** What a person should do about a provider the active model needs: its own key variable, never OpenRouter's. */
    const notConnected = (provider: string): string => {
      const known = auth.providers().find((p) => p.id === provider);
      if (provider === "openai-codex") return "OpenAI Codex is not connected. Sign in under Settings > Model or run: tsf auth login openai-codex.";
      if (provider === "antigravity") return "Google Antigravity is not connected. Sign in under Settings > Model or run: tsf auth login antigravity.";
      if (provider === "openrouter")
        return `OPENROUTER_API_KEY is not set. Add it to ${envFile} and restart, or select a grade with a connected subscription in Settings > Model.`;
      if (known?.keyEnv)
        return `${known.name} is not connected: set ${known.keyEnv} in ${envFile} (and restart) or save a key under Settings > Model > Providers. Check it with: tsf auth test ${provider}.`;
      return `${known?.name ?? provider} is not connected: save an API key under Settings > Model > Providers. Check it with: tsf auth test ${provider}.`;
    };
    if (config.provider !== "faux") {
      if (!auth.isConfigured(active.provider)) {
        authWarnings.push(notConnected(active.provider));
      } else {
        const status = auth.relayProblem(active.provider);
        if (status) authWarnings.push(`${auth.providers().find((p) => p.id === active.provider)?.name ?? active.provider}: ${status}`);
      }
      if (deps.summaries.enabled()) {
        const summaryRow = s.models.stack.find((r) => r.grade === s.toolSummary.model) ?? s.models.stack.at(-1);
        const summaryProvider = summaryRow ? providerOf(summaryRow) : undefined;
        if (summaryRow && summaryProvider && summaryProvider !== active.provider && !auth.isConfigured(summaryProvider)) {
          const label = tierLabel(summaryRow.grade);
          const summaryName = auth.providers().find((p) => p.id === summaryProvider)?.name;
          authWarnings.push(
            `Tool Summary (${label}) uses ${providerLabel(summaryProvider, summaryName)}, which is not connected. ${notConnected(summaryProvider)} Pick another grade in Settings > Tool Summary or turn off Tool Summary.`,
          );
        }
      }
    }
    const providers = auth.providers();
    const models = s.models.stack.map((row) => a.modelView(row));
    const authLogin = auth.loginState();
    return {
      name: s.name,
      member: { id: member.id, role: entry.role, lead: member.lead, list: entry.list, description: entry.description },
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
      deletedEpisodes: tickets.deletedEpisodes(),
      learningPeriods: learning.periods(),
      deployTarget: deploy.status(),
      cron: cron.list(),
      subagents: subagents.list(),
      jobs: jobs.list(),
      jobRuns: jobs.visibleRuns(),
      preferences: preferences.list(),
      preferencesLoaded: preferences.loaded(),
      classifier: { backend: classifier.backend, model: classifier.model },
      spend: traces.spend(),
      today: traces.today(),
      warnings: [
        ...config.warnings,
        ...team.warnings(),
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
    member: member.id,
    provider: config.provider === "faux" ? "faux" : agent.model().provider,
    model: agent.model().model,
    workspace: agent.info().cwd,
    conversation: root.id,
    dataDir,
  });

  return {
    ...deps,
    durable,
    activate,
    async close() {
      lifecycle.abort();
      cron.stop();
      if (monitor) deploy.stop();
      if (!owner) telegram.stop();
      settings.close();
      unsubscribe();
      await auth.close();
      await applied.catch(() => {});
      if (!owner) await telegram.settle();
      if (!owner) await commands.close();
      jobs.close();
      subagents.close();
      stopSubagentChecks();
      stopPreferences();
      stopSummaries();
      await deps.summaries.settle();
      await agent?.close();
      stopTraces();
      await durable.close();
      personal.close();
      log.info("factory.closed", {});
    },
  };
}
