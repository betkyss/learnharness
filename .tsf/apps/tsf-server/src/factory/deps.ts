// What extensions, tools and routes share. Built once in factory.ts. The agent is late-bound: extensions are created
// before the harness opens, and their tools reach the agent service only when they run.
import type { Extension } from "@earendil-works/pi-durable";
import type { FactoryState, Settings, SettingsPatch, UiCommand } from "@tsf/shared";
import type { ModelCatalog } from "#durable";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import type { AgentService } from "./agent.ts";
import type { AuthService } from "./auth.ts";
import type { Bus } from "./bus.ts";
import type { CronService } from "./cron.ts";
import type { DeployService } from "./deploy.ts";
import type { SettingsStore } from "./settings.ts";
import type { SnippetService } from "./snippets.ts";
import type { ThemeService } from "./themes.ts";
import type { TicketStore } from "./tickets.ts";
import type { TraceStore } from "./traces.ts";
import type { PageStore } from "./pages.ts";

export interface FactoryDeps {
  config: Config;
  log: Logger;
  bus: Bus;
  catalog: ModelCatalog;
  auth: AuthService;
  settings: SettingsStore;
  patchSettings(patch: SettingsPatch): Promise<Settings>;
  pages: PageStore;
  tickets: TicketStore;
  deploy: DeployService;
  cron: CronService;
  snippets: SnippetService;
  themes: ThemeService;
  traces: TraceStore;
  /** The agent service; throws before the harness is open. */
  agent(): AgentService;
  /** The whole factory state, as the UI sees it. */
  state(): FactoryState;
  /** Send a command to every open interface: focus a page, change the layout, show a toast. */
  ui(command: UiCommand): void;
}

/** One extension in the catalog: Settings > Extensions lists these, and `locked` ones cannot be turned off. */
export interface ExtensionEntry {
  extension: Extension;
  title: string;
  description: string;
  locked?: boolean;
}
