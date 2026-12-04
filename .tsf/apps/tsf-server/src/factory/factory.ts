// openFactory: everything the server runs, opened in order. Settings, tsf.sqlite (pages, cron runs, traces), the model
// catalog, the extensions, the durable harness and its root conversation (the factory agent), the trace projector and
// the cron scheduler. close() shuts it all down.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tierLabel, toPolicy, type FactoryState } from "@tsf/shared";
import { createModelCatalog, openHarness, type DurableHarness } from "#durable";
import { createExtensions, FAUX_RULES } from "../../harness_engineering/index.ts";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { AgentService, promptVars } from "./agent.ts";
import { Bus } from "./bus.ts";
import { CronService } from "./cron.ts";
import { openDb } from "./db.ts";
import type { FactoryDeps } from "./deps.ts";
import { SettingsStore } from "./settings.ts";
import { SnippetService } from "./snippets.ts";
import { ThemeService } from "./themes.ts";
import { TraceStore } from "./traces.ts";
import { PageStore } from "./pages.ts";

export interface Factory extends FactoryDeps {
  durable: DurableHarness;
  close(): Promise<void>;
}

export async function openFactory(config: Config, log: Logger, options: { cron?: boolean } = {}): Promise<Factory> {
  const { dataDir } = config.paths;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const bus = new Bus();
  const db = openDb(join(dataDir, "tsf.sqlite"));
  const settings = new SettingsStore(config.paths.settingsFile, log);
  const pages = new PageStore(db, bus);
  const cron = new CronService(settings, db, bus, log);
  const snippets = new SnippetService(settings, () => promptVars({ config, settings }));
  const themes = new ThemeService(settings);
  const traces = new TraceStore(db, log);
  const catalog = createModelCatalog({ provider: config.provider, cacheFile: join(dataDir, "openrouter-models.json"), fauxRules: FAUX_RULES, log });
  let missing = await catalog.ensure(settings.get().models.stack.map((s) => s.model));

  let agent: AgentService | undefined;
  const deps: FactoryDeps = {
    config,
    log,
    bus,
    catalog,
    settings,
    pages,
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

  const unsubscribe = settings.subscribe((next) => {
    void (async () => {
      missing = await catalog.ensure(next.models.stack.map((s) => s.model));
      await agent!.apply(next);
    })()
      .catch((error) => log.error("agent.apply_failed", { error: String(error) }))
      .finally(() => bus.changed());
  });
  settings.watch();
  if (options.cron !== false) cron.start((job, at, requestId) => agent!.sendCron(job, at, requestId));

  function state(): FactoryState {
    const s = settings.get();
    const a = deps.agent();
    return {
      name: s.name,
      version: config.version,
      provider: config.provider,
      timeZone: config.timeZone,
      settings: s,
      agent: a.info(),
      models: s.models.stack.map((row) => a.modelView(row)),
      tools: a.tools(s),
      extensions: a.extensions(s),
      ...pages.tree(),
      cron: cron.list(),
      spend: traces.spend(),
      today: traces.today(),
      warnings: [
        ...config.warnings,
        ...settings.warnings,
        ...missing.map((id) => {
          const grade = s.models.stack.find((r) => r.model === id)?.grade;
          return `${grade ? tierLabel(grade) : id} points at ${id}, which OpenRouter does not list. Pick another model in Settings > Models.`;
        }),
      ],
    };
  }

  log.info("factory.opened", {
    provider: config.provider,
    model: agent.model().model,
    workspace: agent.info().cwd,
    conversation: root.id,
    dataDir,
  });

  return {
    ...deps,
    durable,
    async close() {
      cron.stop();
      settings.close();
      unsubscribe();
      await agent?.close();
      stopTraces();
      await durable.close();
      db.close();
      log.info("factory.closed", {});
    },
  };
}
