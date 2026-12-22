import type { LearningStore } from "../learning-friction/store.ts";
// What extensions, tools and routes share. Built once in factory.ts. The agent is late-bound: extensions are created
// before the harness opens, and their tools reach the agent service only when they run.
import type { Extension } from "@earendil-works/pi-durable";
import type { FactoryState, Settings, SettingsPatch, UiCommand } from "@tsf/shared";
import type { ModelCatalog } from "#durable";
import type { ClassifierModel } from "#classifier";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import type { AgentService } from "./agent.ts";
import type { AuthService } from "./auth.ts";
import type { Bus } from "./bus.ts";
import type { CommandService } from "./commands.ts";
import type { CronService } from "./cron.ts";
import type { DeployService } from "./deploy.ts";
import type { SettingsStore } from "./settings.ts";
import type { SnippetService } from "./snippets.ts";
import type { ThemeService } from "./themes.ts";
import type { TicketStore } from "./tickets.ts";
import type { TraceStore } from "./traces.ts";
import type { ComponentStore, PageStore } from "./pages.ts";
import type { JobService } from "./jobs.ts";
import type { PreferenceService } from "./preferences.ts";
import type { SubagentService } from "./subagents.ts";
import type { ToolSummaryService } from "./summaries.ts";
import type { TelegramService } from "./telegram.ts";
import type { ListProvider } from "./lists.ts";
import type { MemberContext, TeamHandle } from "../team/handle.ts";

export interface FactoryDeps {
  /** The team's config: one port, one token, the team data dir (generated images stay team-wide there). */
  config: Config;
  /** Level 3: which member this factory is, and where its own files are. */
  member: MemberContext;
  /** Level 3: the team: conversations, team messages, status lines, and every other member read-only. */
  team: TeamHandle;
  learningSource(): { sshHost: string; probeIntervalSec: number };
  /** Level 3: this member's list, read without knowing its kind. */
  list: ListProvider;
  log: Logger;
  bus: Bus;
  catalog: ModelCatalog;
  auth: AuthService;
  settings: SettingsStore;
  /** Patch settings and wait until the model catalog and agent have applied them. */
  patchSettings(patch: SettingsPatch): Promise<Settings>;
  pages: PageStore;
  /** Page-kit components the agent reuses: built in, or stashed with components_stash. */
  components: ComponentStore;
  tickets: TicketStore;
  commands: CommandService;
  deploy: DeployService;
  cron: CronService;
  snippets: SnippetService;
  themes: ThemeService;
  traces: TraceStore;
  /** The classifier model: typed judgments for a fraction of a cent, from tools, jobs and gates. */
  classifier: ClassifierModel;
  /** One-off specialized subagents with their own tier, tools and budget. */
  subagents: SubagentService;
  /** Durable jobs: code plus agents, one file each in jobs/. */
  jobs: JobService;
  learning: LearningStore;
  /** What the engineer wants more or less of, loaded into the agent's context. */
  preferences: PreferenceService;
  /** One-line summaries of the agent's tool calls. */
  summaries: ToolSummaryService;
  /** The single-user Telegram bot: board commands, gate buttons, deploy and reachability notifications. */
  telegram: TelegramService;
  /** The agent service; throws before the harness is open. */
  agent(): AgentService;
  /** The whole factory state, as the UI sees it. */
  state(): FactoryState;
  /** Send a command to every open interface: focus a page, change the layout, show a toast. */
  ui(command: UiCommand): void;
}

/** One extension in the catalog: Settings > Harness lists these, and `locked` ones cannot be turned off. A
 * `subagentOnly` extension is installed for subagents and never selected for the factory agent or listed. */
export interface ExtensionEntry {
  extension: Extension;
  title: string;
  description: string;
  locked?: boolean;
  subagentOnly?: boolean;
}
