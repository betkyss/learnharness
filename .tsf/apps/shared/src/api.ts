// The TSF API contract: settings, factory state, pages, cron, traces and stream frames. The server, the browser and
// the CLI all import these, so a change here is a change everywhere.
import type { CompactionPoints } from "./compaction.ts";
import type { DeployTargetStatus, KanbanSettings, Ticket, TicketMeta } from "./kanban.ts";
import type { TelegramSettings } from "./telegram.ts";
import type { Grade, ModelProvider, ModelView, StackModel, Thinking } from "./models.ts";
import type { NavBarId, NavBars, NavItemId, NavWidth } from "./nav-bars.ts";
import type { JobInfo, JobRunInfo } from "./jobs.ts";
import type { Preference } from "./preferences.ts";
import type { SubagentDefaults, SubagentInfo } from "./subagents.ts";
import type { ToolSummary, ToolSummarySettings } from "./summaries.ts";
import type { ListKind } from "./team.ts";
import type { CustomTheme } from "./themes.ts";
import type { WireAgentEvent, WireSnapshotEvent } from "./wire.ts";

export const API_VERSION = 1;

// ------------------------------------------------------------------ settings (.tsf/settings.json)

export type WhenBusy = "followUp" | "steer";
/** Where the agent works: the codebase root (the folder that holds .tsf/) or .tsf/ itself. */
export type Workspace = "root" | "tsf";

/** A cron entry. A cron prompt sends `prompt` to the agent on every run: quick, free form agent work. A cron job runs the
 * durable job `job` (apps/tsf-server/jobs/<job>.ts): code based work that calls the classifier, subagents or the agent
 * only where it needs them. */
export interface CronJob {
  /** Kebab-case, unique. */
  id: string;
  name: string;
  /** Five-field cron expression in the server's time zone. */
  schedule: string;
  /** Cron prompts: the user prompt sent to the agent on every run. Empty for a cron job. */
  prompt: string;
  /** Cron jobs: the durable job to run. */
  job?: string;
  enabled: boolean;
}

export type CronKind = "prompt" | "job";
export const cronKind = (job: Pick<CronJob, "job">): CronKind => (job.job ? "job" : "prompt");

/** A piece of the system prompt, appended after SYSTEM_PROMPT.md while enabled. Takes the same {{variables}}. */
export interface Snippet {
  /** Kebab-case, unique. */
  id: string;
  title: string;
  /** Markdown, appended as is. */
  text: string;
  enabled: boolean;
}

export interface AgentSettings {
  /** The grade the agent runs on; the stack maps it to a model. */
  model: Grade;
  thinking: Thinking;
  /** What a message does while the agent is working: queue after the run, or join the current run. */
  whenBusy: WhenBusy;
  disabledTools: string[];
  disabledExtensions: string[];
  compaction: CompactionPoints & { enabled: boolean };
}

export interface Settings {
  /** Shown in the top bar. */
  name: string;
  workspace: Workspace;
  theme: string;
  agent: AgentSettings;
  models: {
    /** Show models as tier and grade (default) instead of their real names. */
    showAsTiers: boolean;
    /** How the agent's thinking shows in the chat: full (every block open), entry (a closed Thinking entry, the default) or hide. */
    thinkingDisplay: ThinkingDisplay;
    stack: StackModel[];
  };
  cron: CronJob[];
  /** Show every scheduled run in the agent panel, the ones a gate skips too. Off by default. */
  showCronRuns: boolean;
  /** System prompt snippets, appended in this order. */
  snippets: Snippet[];
  /** Themes made in Settings > Theme or by the agent; `theme` may name one. */
  customThemes: CustomTheme[];
  /** Hotkey overrides by action id (see hotkeys.ts): "cron": "shift+c". Actions not listed keep their default. */
  hotkeys: Record<string, string>;
  animations: Animations;
  /** What sits in each nav bar after its title (see nav-bars.ts). */
  navBars: NavBars;
  /** Agent identity: the factory agent's own name. Empty until it is named. */
  agentName: string;
  /** Defaults for specialized subagents. */
  subagents: SubagentDefaults;
  /** The Tool Summary extension: how often and on which grade. */
  toolSummary: ToolSummarySettings;
  /** What the list on the left is called ("Reports" in a running factory), and whether it has folders. */
  pages: PagesSettings;
  /** The product the factory works on: its icon next to the factory's mark, and the browser tab's icon. */
  brand: BrandSettings;
  /** Level 3: this member's subtle variant of the team theme. Kept in the team settings, like the rest of the look. */
  memberTheme: { accent: string; tint: number };
  /** Relay providers: OpenAI/Anthropic/Google-compatible endpoints the stack may name. Empty by default. */
  providers: ProviderConfig[];
  /** Kanban SDLC git worktree and MacBook deploy settings. */
  kanban: KanbanSettings;
  /** The Telegram bridge: the allowlisted engineer and whether the bot polls. */
  telegram: TelegramSettings;
}

export interface PagesSettings {
  /** The list's name, plural: "Pages", "Reports", "Briefs". */
  label: string;
  folders: boolean;
}

export interface BrandSettings {
  /** The product's icon as SVG markup, shown after the factory's mark in the top bar. Empty shows none. */
  icon: string;
  /** The browser tab's icon as SVG markup. Empty keeps the factory's own. */
  favicon: string;
  /** The browser tab's title. Empty shows the factory's (or the team's) name. */
  title?: string;
}

export const DEFAULT_PAGES: PagesSettings = { label: "Pages", folders: true };
export const DEFAULT_BRAND: BrandSettings = { icon: "", favicon: "" };
/** "Reports" reads "Report" for one. */
export const singular = (label: string): string => label.replace(/ies$/i, "y").replace(/s$/i, "");

export const THINKING_DISPLAYS = ["full", "entry", "hide"] as const;
export type ThinkingDisplay = (typeof THINKING_DISPLAYS)[number];

/** How a panel's header shows that the panel updated: the list, the open page or the agent. */
export const BAR_PULSES = [
  { id: "off", label: "Off", description: "Headers stay still." },
  { id: "waterDrop", label: "Water drop", description: "A drop falls on the title and its color floods the header, then fades." },
  { id: "pulse", label: "Background pulse", description: "The whole header tints with the accent color and fades back." },
  { id: "sweep", label: "Sweep", description: "A soft band of light sweeps across the header." },
  { id: "underline", label: "Underline", description: "An accent line grows along the header's bottom edge, then fades." },
  { id: "glow", label: "Glow", description: "The header's edges glow from inside and settle." },
  { id: "rings", label: "Rings", description: "Thin rings ripple out from the title across the header." },
  { id: "titleGlow", label: "Title glow", description: "Only the title lights up in the accent color, then dims." },
] as const;
export type BarPulse = (typeof BAR_PULSES)[number]["id"];

/** The on and off animations in Settings > Animations, in the order it lists them. All on by default. */
export const ANIMATION_SWITCHES = [
  { id: "sliding", label: "Sliding panels", description: "The list and the agent slide open and closed. Off, they show and hide at once." },
  { id: "caret", label: "Typing caret", description: "A blinking caret at the end of the agent's text while it writes." },
  { id: "thinking", label: "Thinking shimmer", description: "While the agent thinks, its Thinking entry shimmers. Off, the entry still turns the accent color." },
  { id: "press", label: "Press feedback", description: "Buttons give a little when pressed, and switches spring." },
  { id: "toolPop", label: "Tool check pop", description: "A tool call's check pops in when it finishes; a failed one shakes." },
  { id: "unread", label: "Unread dot", description: "A page that changed while you looked elsewhere shows a dot until you open it; on, the dot breathes." },
  { id: "countUp", label: "Counting numbers", description: "Spend and usage in the nav bars count up to their new values." },
] as const;
export type AnimationSwitch = (typeof ANIMATION_SWITCHES)[number]["id"];

/** Settings > Animations: each switch, and the bar pulse style (the water drop by default). */
export type Animations = Record<AnimationSwitch, boolean> & {
  /** The bar pulse style; see BAR_PULSES. */
  barPulse: BarPulse;
};

/** A deep partial for PATCH /v1/settings. Arrays replace; objects merge. */
export interface SettingsPatch {
  name?: string;
  workspace?: Workspace;
  theme?: string;
  showCronRuns?: boolean;
  agent?: Partial<Omit<AgentSettings, "compaction">> & { compaction?: Partial<AgentSettings["compaction"]> };
  models?: { showAsTiers?: boolean; thinkingDisplay?: ThinkingDisplay; stack?: StackModel[] };
  /** Merges into the overrides. null, or the default combo, puts an action back on its default. */
  hotkeys?: Record<string, string | null>;
  animations?: Partial<Animations>;
  /** Replaces the bars given, in order. An item in a given bar leaves the bars not given; an item in no bar goes back
   * to its home bar, hidden. Width defaults to small and visible to true. */
  navBars?: Partial<Record<NavBarId, { id: NavItemId; width?: NavWidth; visible?: boolean }[]>>;
  agentName?: string;
  subagents?: Partial<SubagentDefaults>;
  toolSummary?: Partial<ToolSummarySettings>;
  pages?: Partial<PagesSettings>;
  brand?: Partial<BrandSettings>;
  /** Level 3: this member's accent (hex or slot-1 to slot-4) and tint (0 to 0.1), written to the team settings. */
  memberTheme?: Partial<Settings["memberTheme"]>;
  /** Replaces the relay providers list; the stack rows that name one must still name a configured provider. */
  providers?: ProviderConfig[];
  kanban?: Partial<KanbanSettings>;
  telegram?: Partial<TelegramSettings>;
}

// ------------------------------------------------------------------ relay providers

/** The wire APIs a configured relay can speak, as pi-ai names them. */
export const RELAY_APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] as const;
export type RelayApi = (typeof RELAY_APIS)[number];

/** What a passive endpoint probe can conclude. */
export const RELAY_STATUSES = ["ok", "unauthorized", "unreachable", "not_chat", "no_models"] as const;
export type RelayStatus = (typeof RELAY_STATUSES)[number];

/** Metadata a provider entry may fix for one model, when discovery's id alone is not enough. */
export interface ProviderModelOverride {
  id: string;
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  reasoning?: boolean;
  input?: ("text" | "image")[];
  thinkingLevelMap?: Record<string, string | null>;
}

/** One relay provider in settings.json `providers`: an OpenAI/Anthropic/Google-compatible endpoint. */
export interface ProviderConfig {
  /** Kebab-case id, unique, and not one of the built-in providers. */
  id: string;
  /** Display name, as the UI and traces show it. */
  name: string;
  api: RelayApi;
  baseUrl: string;
  /** Optional environment variable the key is read from (loadEnv fills it from .env); if unset, .data/auth.json is checked by provider id. */
  apiKeyEnv?: string;
  /** GET {baseUrl}/models for the model list. Default true. */
  discoverModels?: boolean;
  models?: ProviderModelOverride[];
  /** Extra pi-ai compat fields, merged over the relay defaults. */
  compat?: Record<string, unknown>;
}

/** The outcome of sending one tiny message through a provider. */
export interface ProviderTestResult {
  id: ModelProvider;
  ok: boolean;
  status: RelayStatus;
  reason: string;
  model?: string;
}

// ------------------------------------------------------------------ factory state

export interface ToolInfo {
  name: string;
  extension: string;
  enabled: boolean;
  description: string;
  /** TypeScript-like parameter list, for people reading the tool list. */
  signature: string;
  /** The tool's parameters as JSON schema: Settings > Tools renders them as minimal JSON, TypeScript or Python. */
  parameters: unknown;
}

export interface ExtensionInfo {
  name: string;
  title: string;
  description: string;
  enabled: boolean;
  tools: string[];
  /** Always on: the factory's own system prompt. */
  locked?: boolean;
}

/** A folder in the list on the left. Folders hold pages and other folders. */
export interface Folder {
  /** Kebab-case, unique across folders and pages. */
  id: string;
  title: string;
  /** The folder it sits in, or null at the top of the list. */
  parent: string | null;
  /** Order among the folders in the same parent. */
  position: number;
  createdAt: number;
  updatedAt: number;
  /** Who made the last change. */
  by: "agent" | "user";
}

export interface PageMeta {
  /** Kebab-case, unique across folders and pages. */
  id: string;
  title: string;
  /** The folder it sits in, or null at the top of the list. */
  folder: string | null;
  /** Order among the pages in the same folder. */
  position: number;
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Who made the last change. */
  by: "agent" | "user";
  /** A short chip in the list, such as "daily" or "question". */
  tag?: string;
  /** One line under the title in the list: the page's main finding. */
  headline?: string;
  /** The run that last wrote it and what that run cost (the whole job run when a job asked for it). */
  made?: { runId: number; jobRunId?: number; cost: number };
}

/** A page-kit snippet the agent reuses across pages: built in (shipped with the pages extension) or stashed by the agent. */
export interface PageComponent {
  name: string;
  description: string;
  /** Page-kit HTML with [[slot]] placeholders. */
  html: string;
  builtIn: boolean;
  updatedAt: number;
}

export interface Page extends PageMeta {
  /** Body HTML. The client renders it in a sandboxed frame with the theme and the TSF kit stylesheet. */
  html: string;
}

/** The list on the left: every folder and page, each sorted by position. */
export interface PageTree {
  folders: Folder[];
  pages: PageMeta[];
}

export interface CronStatus extends CronJob {
  kind: CronKind;
  description: string;
  /** Cron jobs: the job's name and what it does. */
  jobInfo?: { name: string; description: string };
  /** A job file's suggested schedule, not in settings.json yet. It is off; turning it on saves it. */
  suggested?: boolean;
  nextRun?: number;
  lastRun?: { at: number; status: "sent" | "queued" | "failed"; error?: string; jobRunId?: number };
  /** The scheduled runs a gate skipped since the last run that fired: the latest one's time and reason, and how many. */
  skipped?: { at: number; reason: string; count: number };
  /** Why the schedule cannot run, when it is invalid. */
  error?: string;
}

export type AgentStatus = "idle" | "working" | "compacting";

export interface AgentInfo {
  conversationId: number;
  status: AgentStatus;
  /** What the agent is doing now, for the top bar: "Answering you", "Cron: Daily brief". */
  activity?: string;
  model: ModelView;
  thinking: Thinking;
  cwd: string;
  queued: number;
  context: { tokens: number; window: number } & CompactionPoints & { enabled: boolean };
}

export type AuthLoginMethod = "browser" | "device_code";
export type AuthLoginStatus = "starting" | "pending" | "completed" | "failed" | "cancelled";

export interface ProviderModelOption {
  id: string;
  name: string;
  contextWindow: number;
  reasoning: boolean;
  vision: boolean;
  /** True when no built-in entry matched, so the numbers are the conservative defaults. */
  estimated?: boolean;
}

export interface ProviderStatus {
  id: ModelProvider;
  name: string;
  authType: "api_key" | "oauth";
  isSubscription: boolean;
  configured: boolean;
  /** Human-readable auth source, e.g. "OPENROUTER_API_KEY", "ChatGPT Plus/Pro", or "Google Antigravity". */
  source?: string;
  /** The environment variable a provider reads its key from, when configured. */
  keyEnv?: string;
  /** True for a relay provider configured in settings.json. */
  isRelay?: boolean;
  /** True when .data/auth.json stores an API key for this provider; the key itself is never returned. */
  hasStoredKey?: boolean;
  /** The relay probe's verdict; absent for built-in providers and before the first probe. */
  status?: RelayStatus;
  /** Why the probe said so, in one sentence a person can act on. */
  reason?: string;
  /** Known models for this provider (populated for openai-codex and antigravity so pickers can offer choices). */
  models?: ProviderModelOption[];
}

export interface AuthLoginState {
  provider: ModelProvider;
  method: AuthLoginMethod;
  status: AuthLoginStatus;
  url?: string;
  instructions?: string;
  userCode?: string;
  verificationUri?: string;
  /** True while a manual redirect URL or authorization code can be submitted. */
  acceptsCode?: boolean;
  error?: string;
}

export interface AuthState {
  providers: ProviderStatus[];
  login?: AuthLoginState;
}

export interface FactoryState {
  name: string;
  /** Level 3: which member of the team this factory is. */
  member: { id: string; role: string; lead: boolean; list: ListKind; description: string };
  version: string;
  provider: ModelProvider | "faux";
  /** Configured providers and their auth status. */
  providers: ProviderStatus[];
  /** Active or recently settled interactive OAuth login, if any. */
  authLogin?: AuthLoginState;
  /** The server's IANA time zone; cron schedules run in it. */
  timeZone: string;
  settings: Settings;
  agent: AgentInfo;
  models: ModelView[];
  tools: ToolInfo[];
  extensions: ExtensionInfo[];
  folders: Folder[];
  pages: PageMeta[];
  tickets: TicketMeta[];
  deletedEpisodes?: string[];
  learningPeriods?: { id: number; run?: number; legacyMetrics?: Record<string,number>; source: string; start: number; end: number }[];
  deployTarget: DeployTargetStatus;
  cron: CronStatus[];
  /** The newest specialized subagents, newest first. */
  subagents: SubagentInfo[];
  /** Every job file the factory found. */
  jobs: JobInfo[];
  /** The newest job runs, newest first. */
  jobRuns: JobRunInfo[];
  /** Every user preference, newest first. */
  preferences: Preference[];
  /** Eager preferences loaded into the agent's current context, and when. */
  preferencesLoaded: { ids: string[]; at: number };
  /** The classifier model: where it answers from and which model. */
  classifier: { backend: "openrouter" | "typesafe" | "mock" | "off"; model: string };
  /** Spend across agent runs, subagents, classifier calls and tool summaries. */
  spend: { today: number; total: number };
  /** Usage since midnight, from traces: for the nav bars' usage items. */
  today: UsageToday;
  /** Problems to fix, such as a missing API key or an invalid settings.json field. */
  warnings: string[];
}

// ------------------------------------------------------------------ agent

export interface SendBody {
  content: string;
  /** Default: settings.agent.whenBusy. */
  mode?: WhenBusy;
  /** A retry with the same id never sends twice. */
  requestId?: string;
  /** Wait up to this long for the answer (0 to 300000). */
  waitMs?: number;
  /** Set by the page bridge: the message came from a button in this page. */
  pageId?: string;
  /** The frame's title when it shows something other than a page (a report, say): pages use their own title. */
  pageTitle?: string;
  /** Images from POST /v1/uploads (their file names) attached to a chat message: the agent opens each with read. */
  images?: string[];
}

/** An image dropped on the message box, saved where the factory serves it, ready to attach to a message. */
export interface UploadResult {
  /** The file name in .data/images: what SendBody.images takes. */
  file: string;
  /** Where the UI shows it: /images/<file>. */
  url: string;
  /** Absolute path on the server: what the agent opens with read. */
  path: string;
}

export interface SendResult {
  submissionId: number;
  status: "queued" | "pending" | "done" | "unanswered";
  answer?: { entryId: number; text: string };
  reason?: string;
}

/** One part of the system prompt and its origin: the engineer's own text, or an extension's. */
export interface PromptSection {
  key: string;
  /** custom: SYSTEM_PROMPT.md or a snippet, written for this factory. extension: an extension's prompt.md. */
  kind: "custom" | "extension";
  /** "System prompt", "Snippet: Release rules", or the extension's title. */
  source: string;
  /** Where to change it, relative to .tsf/: a file, or settings.json for a snippet. */
  origin: string;
  text: string;
}

export interface PromptInfo {
  /** The editable file: prompt_engineering/agents/factory/SYSTEM_PROMPT.md. */
  path: string;
  template: string;
  /** Every section the model gets, rendered as of now. */
  rendered: string;
  /** Each part of the prompt with where it comes from. */
  sections: PromptSection[];
  tokens: number;
}

// ------------------------------------------------------------------ traces

export type TraceSource = "chat" | "cron" | "page" | "subagent" | "job" | "answer" | "team";
export type TraceStatus = "running" | "done" | "error" | "aborted";

/** Usage since midnight. Thinking tokens count inside output: traces do not record them apart. */
export interface UsageToday {
  runs: number;
  toolCalls: number;
  tokens: TraceTokens;
  /** Mean length of the runs that finished today. */
  avgDurationMs: number;
}

export interface TraceTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface TraceRun {
  id: number;
  conversationId: number;
  source: TraceSource;
  /** "You", the cron job's name, or the page's title. */
  label: string;
  prompt: string;
  startedAt: number;
  endedAt: number;
  status: TraceStatus;
  turns: number;
  toolCalls: number;
  errors: number;
  tokens: TraceTokens;
  cost: number;
  models: string[];
}

export interface TraceStep {
  id: number;
  runId: number;
  kind: "model" | "tool";
  /** Model id or tool name. */
  name: string;
  at: number;
  durationMs?: number;
  tokens?: TraceTokens;
  cost: number;
  isError: boolean;
  /** Answer text or tool result, clipped. */
  preview: string;
  /** Tool arguments, clipped JSON. */
  args?: string;
  thinkingChars?: number;
  stopReason?: string;
}

export interface TraceStats {
  runs: number;
  cost: number;
  tokens: TraceTokens;
  toolCalls: number;
  errors: number;
  avgDurationMs: number;
  byModel: { model: string; runs: number; cost: number; tokens: number }[];
  byTool: { name: string; calls: number; errors: number; avgMs: number }[];
  bySource: { source: TraceSource; runs: number; cost: number }[];
  /** Model calls outside agent runs: the classifier model and tool summaries. */
  aux: { calls: number; cost: number; byKind: { kind: string; calls: number; cost: number }[] };
}

export interface TracesQuery {
  /** Hours back; 0 is all time. */
  hours?: number;
  source?: TraceSource;
  status?: TraceStatus;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface TracesPage {
  stats: TraceStats;
  runs: TraceRun[];
  total: number;
}

export interface TraceDetail {
  run: TraceRun;
  steps: TraceStep[];
}

// ------------------------------------------------------------------ the stream

/** The three panels: the list on the left, the open page in the center, the agent on the right. */
export type Panel = "list" | "page" | "agent";

/** Commands the agent sends to the interface with tsf_ui, and the hotkeys send locally. */
export type UiCommand =
  /** A ticket id opens the ticket in Board mode; a page or folder id opens it in Pages mode. */
  | { action: "focus"; id: string }
  /** Close the open ticket or page. */
  | { action: "unfocus" }
  /** Switch the left and center panels between Kanban Board and generative Pages. */
  | { action: "mode"; mode: "board" | "pages" }
  | { action: "layout"; panels: Panel[] }
  | { action: "toast"; text: string; tone?: "info" | "ok" | "warn" | "bad" }
  | { action: "settings"; tab?: string }
  /** Level 3: bring a member of the team to the front. Travels on the team stream. */
  | { action: "member"; id: string };

export type Frame =
  | { type: "hello"; apiVersion: number; serverTime: number; conversationId: number }
  | { type: "agent.snapshot"; conversationId: number; snapshot: WireSnapshotEvent }
  | { type: "agent.batch"; conversationId: number; events: WireAgentEvent[] }
  | { type: "state"; state: FactoryState }
  | { type: "page"; page: Page }
  | { type: "page.deleted"; id: string }
  | { type: "ticket"; ticket: Ticket }
  | { type: "ticket.deleted"; id: string }
  | { type: "toolSummary"; summary: ToolSummary }
  | { type: "ui"; command: UiCommand };

export interface ApiErrorBody {
  error: { code: string; message: string };
}
