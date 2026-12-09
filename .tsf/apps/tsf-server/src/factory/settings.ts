// .tsf/settings.json: the factory's whole configuration (agent core four, model stack, theme, cron). The UI, the agent's
// tsf tools, the CLI and a person with an editor all change the same file. The server writes it atomically and watches
// it, so a hand edit applies within a second.
import { existsSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { Cron } from "croner";
import {
  ANIMATION_SWITCHES,
  BAR_PULSES,
  DEFAULT_GRADE,
  DEFAULT_KANBAN_SETTINGS,
  DEFAULT_MODEL_PROVIDER,
  DEFAULT_NAV_BARS,
  DEFAULT_POINTS,
  DEFAULT_STACK,
  DEFAULT_SUBAGENTS,
  DEFAULT_TELEGRAM_SETTINGS,
  DEFAULT_THEME,
  DEFAULT_TOOL_SUMMARY,
  DEFAULT_PAGES,
  DEFAULT_BRAND,
  THINKING_LEVELS,
  TOOL_SUMMARY_PROMPT_MAX,
  TOOL_SUMMARY_LINES_MAX,
  GAP,
  GRADES,
  HOTKEY_ACTIONS,
  MAX_SPACERS,
  MIN_BACKGROUND,
  MODEL_PROVIDERS,
  RELAY_APIS,
  NAV_BARS,
  NAV_ITEMS,
  NAV_WIDTHS,
  THINKING_DISPLAYS,
  allThemes,
  completeNavBars,
  customThemeError,
  hotkeyError,
  hotkeyMap,
  isGrade,
  isHotkeyId,
  isNavBarId,
  isNavItemId,
  isThinking,
  providerLabel,
  navItemInfo,
  type CronJob,
  type CustomTheme,
  type KanbanSettings,
  type NavBarId,
  type NavBars,
  type NavWidth,
  type Settings,
  type Snippet,
  type SettingsPatch,
  type ProviderConfig,
  type ProviderModelOverride,
  type AnimationSwitch,
  type BarPulse,
  type StackModel,
  type TelegramSettings,
  type ThinkingDisplay,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

export const DEFAULT_SETTINGS: Settings = {
  name: "Tiny Software Factory",
  workspace: "root",
  theme: DEFAULT_THEME,
  agent: {
    model: DEFAULT_GRADE,
    thinking: "xhigh",
    whenBusy: "steer",
    disabledTools: [],
    disabledExtensions: [],
    compaction: { enabled: true, ...DEFAULT_POINTS },
  },
  models: { showAsTiers: true, thinkingDisplay: "entry", stack: DEFAULT_STACK.map((s) => ({ ...s })) },
  cron: [],
  showCronRuns: false,
  snippets: [],
  customThemes: [],
  hotkeys: {},
  animations: { ...(Object.fromEntries(ANIMATION_SWITCHES.map((a) => [a.id, true])) as Record<AnimationSwitch, boolean>), barPulse: "waterDrop" },
  navBars: structuredClone(DEFAULT_NAV_BARS),
  agentName: "",
  subagents: { ...DEFAULT_SUBAGENTS },
  toolSummary: { ...DEFAULT_TOOL_SUMMARY },
  pages: { ...DEFAULT_PAGES },
  brand: { ...DEFAULT_BRAND },
  providers: [],
  kanban: { ...DEFAULT_KANBAN_SETTINGS },
  telegram: { ...DEFAULT_TELEGRAM_SETTINGS },
};

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : undefined);

export function cronError(schedule: string): string | undefined {
  if (schedule.trim().split(/\s+/).length !== 5) return "A schedule has five fields: minute hour day-of-month month day-of-week.";
  try {
    new Cron(schedule, { paused: true });
    return undefined;
  } catch (exc) {
    return `Invalid schedule "${schedule}": ${(exc as Error).message}`;
  }
}

/** Check one cron entry, a cron prompt or a cron job; throws SettingsError with the fix. Whether the job file exists is
 * the cron service's to say: a missing one shows as an error on the entry, so a hand edit never loses it. */
export function validateJob(job: CronJob): CronJob {
  if (!ID.test(job.id)) throw new SettingsError(`Cron id "${job.id}" must be kebab-case: lowercase letters, digits and dashes.`);
  if (!job.name?.trim()) throw new SettingsError("A cron entry needs a name.");
  const runsJob = typeof job.job === "string" && job.job.trim() !== "";
  if (runsJob && !ID.test(job.job!.trim())) throw new SettingsError(`Cron job "${job.id}": job "${job.job}" must be a job id, the file name in jobs/ without .ts.`);
  if (!runsJob && !job.prompt?.trim()) throw new SettingsError("A cron prompt needs a prompt: the message the agent gets on every run. A cron job names a job instead.");
  const problem = cronError(job.schedule);
  if (problem) throw new SettingsError(problem);
  return {
    id: job.id,
    name: job.name.trim().slice(0, 80),
    schedule: job.schedule.trim(),
    prompt: runsJob ? "" : job.prompt.trim(),
    ...(runsJob ? { job: job.job!.trim() } : {}),
    enabled: job.enabled !== false,
  };
}

/** Check one snippet's shape; throws SettingsError with the fix. Variables are checked by the snippet service. */
export function validateSnippet(snippet: Snippet): Snippet {
  if (!ID.test(snippet.id)) throw new SettingsError(`Snippet id "${snippet.id}" must be kebab-case: lowercase letters, digits and dashes.`);
  if (!snippet.title?.trim()) throw new SettingsError("A snippet needs a title.");
  if (typeof snippet.text !== "string" || !snippet.text.trim()) throw new SettingsError("A snippet needs text: the markdown appended to the system prompt.");
  if (snippet.text.length > 20_000) throw new SettingsError(`Snippet text is ${snippet.text.length} characters; the limit is 20000.`);
  return { id: snippet.id, title: snippet.title.trim().slice(0, 80), text: snippet.text.trim(), enabled: snippet.enabled !== false };
}

const PROVIDER_ID = /^[a-z0-9][a-z0-9-]*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** One relay provider entry, checked field by field; every message names the provider it is about. */
export function validateProvider(raw: unknown, seen: Set<string>): ProviderConfig {
  if (!isObject(raw)) throw new SettingsError("Each entry in providers is an object: { id, name, api, baseUrl, apiKeyEnv }.");
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const shown = id || (typeof raw.id === "string" ? raw.id : "(no id)");
  const label = `Provider "${shown}"`;
  if (!PROVIDER_ID.test(id) || id.length > 48)
    throw new SettingsError(`${label}: id must be lowercase letters, digits and dashes, such as "codekey" or "321ai".`);
  if ((MODEL_PROVIDERS as readonly string[]).includes(id))
    throw new SettingsError(`${label}: the id is a built-in provider (${MODEL_PROVIDERS.join(", ")}); pick another.`);
  if (seen.has(id)) throw new SettingsError(`${label} is listed twice.`);
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) throw new SettingsError(`${label}: name is the display name, a short string.`);
  if (name.length > 60) throw new SettingsError(`${label}: name holds at most 60 characters.`);
  if (typeof raw.api !== "string" || !(RELAY_APIS as readonly string[]).includes(raw.api))
    throw new SettingsError(`${label}: api must be one of: ${RELAY_APIS.join(", ")}.`);
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  let parsed: URL | undefined;
  try {
    parsed = baseUrl ? new URL(baseUrl) : undefined;
  } catch {}
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    throw new SettingsError(`${label}: baseUrl must be an http(s) URL like https://relay.example/v1.`);
  if ("apiKey" in raw || "key" in raw || "token" in raw)
    throw new SettingsError(`${label}: never put an API key in settings.json; save it in auth.json or use apiKeyEnv.`);
  const rawKeyEnv = raw.apiKeyEnv;
  let apiKeyEnv: string | undefined;
  if (rawKeyEnv !== undefined && rawKeyEnv !== "") {
    if (typeof rawKeyEnv !== "string" || !ENV_NAME.test(rawKeyEnv.trim()))
      throw new SettingsError(`${label}: apiKeyEnv names an environment variable, like CODEKEY_API_KEY.`);
    apiKeyEnv = rawKeyEnv.trim();
  }
  if (raw.discoverModels !== undefined && typeof raw.discoverModels !== "boolean")
    throw new SettingsError(`${label}: discoverModels must be true or false.`);
  let models: ProviderModelOverride[] | undefined;
  if (raw.models !== undefined) {
    if (!Array.isArray(raw.models)) throw new SettingsError(`${label}: models is a list of { id, contextWindow, maxTokens, cost, reasoning, input } overrides.`);
    models = raw.models.map((entry, i) => validateModelOverride(entry, `${label}: models[${i}]`));
  }
  if (raw.compat !== undefined && !isObject(raw.compat)) throw new SettingsError(`${label}: compat is an object of pi-ai compat fields.`);
  seen.add(id);
  return {
    id,
    name,
    api: raw.api as ProviderConfig["api"],
    baseUrl,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(raw.discoverModels !== undefined ? { discoverModels: raw.discoverModels } : {}),
    ...(models ? { models } : {}),
    ...(raw.compat ? { compat: { ...raw.compat } } : {}),
  };
}

function validateModelOverride(raw: unknown, label: string): ProviderModelOverride {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id.trim())
    throw new SettingsError(`${label} needs an id: the model id the relay lists.`);
  const id = raw.id.trim();
  if (raw.contextWindow !== undefined && (!number(raw.contextWindow) || raw.contextWindow < 1))
    throw new SettingsError(`${label} (${id}): contextWindow is a positive number of tokens.`);
  if (raw.maxTokens !== undefined && (!number(raw.maxTokens) || raw.maxTokens < 1))
    throw new SettingsError(`${label} (${id}): maxTokens is a positive number of tokens.`);
  let cost: ProviderModelOverride["cost"];
  if (raw.cost !== undefined) {
    if (!isObject(raw.cost) || !number(raw.cost.input) || !number(raw.cost.output))
      throw new SettingsError(`${label} (${id}): cost is { input, output } in dollars per million tokens, with optional cacheRead and cacheWrite.`);
    for (const key of ["cacheRead", "cacheWrite"] as const)
      if (raw.cost[key] !== undefined && !number(raw.cost[key])) throw new SettingsError(`${label} (${id}): cost.${key} is a number of dollars per million tokens.`);
    cost = {
      input: raw.cost.input,
      output: raw.cost.output,
      cacheRead: typeof raw.cost.cacheRead === "number" ? raw.cost.cacheRead : 0,
      cacheWrite: typeof raw.cost.cacheWrite === "number" ? raw.cost.cacheWrite : 0,
    };
  }
  if (raw.reasoning !== undefined && typeof raw.reasoning !== "boolean") throw new SettingsError(`${label} (${id}): reasoning must be true or false.`);
  let input: ProviderModelOverride["input"];
  if (raw.input !== undefined) {
    if (!Array.isArray(raw.input) || raw.input.some((m) => m !== "text" && m !== "image"))
      throw new SettingsError(`${label} (${id}): input is a list of "text" and "image".`);
    input = raw.input as ("text" | "image")[];
  }
  let thinkingLevelMap: ProviderModelOverride["thinkingLevelMap"];
  if (raw.thinkingLevelMap !== undefined) {
    if (!isObject(raw.thinkingLevelMap) || Object.values(raw.thinkingLevelMap).some((v) => v !== null && typeof v !== "string"))
      throw new SettingsError(`${label} (${id}): thinkingLevelMap maps thinking levels to provider values or null.`);
    thinkingLevelMap = { ...(raw.thinkingLevelMap as Record<string, string | null>) };
  }
  return {
    id,
    ...(raw.contextWindow !== undefined ? { contextWindow: raw.contextWindow } : {}),
    ...(raw.maxTokens !== undefined ? { maxTokens: raw.maxTokens } : {}),
    ...(cost ? { cost } : {}),
    ...(raw.reasoning !== undefined ? { reasoning: raw.reasoning } : {}),
    ...(input ? { input } : {}),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
  } as ProviderModelOverride;
}

export function validateProviders(raw: unknown): ProviderConfig[] {
  if (!Array.isArray(raw)) throw new SettingsError("providers is a list of relay providers: { id, name, api, baseUrl, apiKeyEnv }.");
  const seen = new Set<string>();
  return raw.map((entry) => validateProvider(entry, seen));
}

function validateStack(raw: unknown, providers: readonly string[] = [], providerProblem?: (id: string) => string | undefined): StackModel[] {
  if (!Array.isArray(raw) || !raw.length) throw new SettingsError("models.stack must list at least one { grade, model, thinking }.");
  const seen = new Set<string>();
  const stack = raw.map((row) => {
    if (!isObject(row) || !isGrade(row.grade)) throw new SettingsError(`Each stack row needs a grade: one of ${GRADES.join(", ")}.`);
    if (seen.has(row.grade)) throw new SettingsError(`Grade ${row.grade} is in the stack twice.`);
    seen.add(row.grade);
    const known = new Set<string>([...MODEL_PROVIDERS, ...providers]);
    if (row.provider !== undefined && (typeof row.provider !== "string" || !known.has(row.provider)))
      throw new SettingsError(
        `Grade ${row.grade} provider "${String(row.provider)}" is not configured. Add it to providers in settings.json or use one of: ${[...known].join(", ")}.`,
      );
    const provider = (row.provider as string | undefined) ?? DEFAULT_MODEL_PROVIDER;
    const problem = providerProblem?.(provider);
    if (problem) throw new SettingsError(`Grade ${row.grade} provider "${provider}" is not a chat relay: ${problem}`);
    const model = typeof row.model === "string" ? row.model.trim() : "";
    if (provider === "openrouter" && !/^[^/\s]+\/[^/\s]+$/.test(model))
      throw new SettingsError(`Grade ${row.grade} needs an OpenRouter model id like vendor/model.`);
    if ((MODEL_PROVIDERS as readonly string[]).includes(provider) && provider !== "openrouter" && (!model || /\s/.test(model)))
      throw new SettingsError(`Grade ${row.grade} needs a ${providerLabel(provider)} model id like ${provider === "antigravity" ? "gemini-4-hydrogen" : "gpt-6.2-sol"}.`);
    if (!(MODEL_PROVIDERS as readonly string[]).includes(provider) && (!model || /\s/.test(model)))
      throw new SettingsError(`Grade ${row.grade} needs a ${provider} model id, as the relay lists it.`);
    if (row.openrouterProvider !== undefined) {
      if (provider !== "openrouter")
        throw new SettingsError(`Grade ${row.grade}: openrouterProvider only applies to OpenRouter models.`);
      if (typeof row.openrouterProvider !== "string" || !/^[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(row.openrouterProvider))
        throw new SettingsError(`Grade ${row.grade}: openrouterProvider is an OpenRouter endpoint tag like "azure/eu".`);
    }
    return {
      grade: row.grade,
      ...(provider !== DEFAULT_MODEL_PROVIDER ? { provider } : {}),
      model,
      thinking: isThinking(row.thinking) ? row.thinking : "high",
      ...(provider === "openrouter" && row.openrouterProvider ? { openrouterProvider: row.openrouterProvider } : {}),
    } as StackModel;
  });
  return stack.sort((a, b) => GRADES.indexOf(a.grade) - GRADES.indexOf(b.grade));
}

/** Merge hotkey changes into the overrides; refuse unknown actions, bad combos and two actions on one combo. */
function validateHotkeys(current: Record<string, string>, change: unknown): Record<string, string> {
  if (!isObject(change)) throw new SettingsError('hotkeys maps action ids to combos, like { "cron": "shift+c" }.');
  const next = { ...current };
  for (const [id, combo] of Object.entries(change)) {
    if (!isHotkeyId(id)) throw new SettingsError(`No hotkey action "${id}". Actions: ${HOTKEY_ACTIONS.map((a) => a.id).join(", ")}.`);
    const fallback = HOTKEY_ACTIONS.find((a) => a.id === id)!.key;
    if (combo === null || combo === "" || combo === fallback) delete next[id];
    else if (typeof combo !== "string") throw new SettingsError(`hotkeys.${id} must be a combo string.`);
    else {
      const problem = hotkeyError(combo);
      if (problem) throw new SettingsError(problem);
      next[id] = combo;
    }
  }
  const seen = new Map<string, string>();
  for (const [id, combo] of Object.entries(hotkeyMap(next))) {
    const other = seen.get(combo);
    if (other) throw new SettingsError(`"${combo}" is the hotkey for both ${other} and ${id}. Change one of them first.`);
    seen.set(combo, id);
  }
  return next;
}

/** The bars a patch gives replace the current ones. An item in a given bar leaves the bars not given, every item but
 * the spacer sits in one bar, and an item left out of every bar goes back to its home bar, hidden. */
function validateNavBars(current: NavBars, change: unknown): NavBars {
  if (!isObject(change)) throw new SettingsError(`navBars maps bars (${NAV_BARS.map((b) => b.id).join(", ")}) to lists of items.`);
  const next = structuredClone(current);
  for (const [bar, items] of Object.entries(change)) {
    if (!isNavBarId(bar)) throw new SettingsError(`navBars has no bar "${bar}". Bars: ${NAV_BARS.map((b) => b.id).join(", ")}.`);
    if (!Array.isArray(items)) throw new SettingsError(`navBars.${bar} is a list of items like { "id": "spend", "width": "small" }.`);
    next[bar] = items.map((raw, i) => {
      if (!isObject(raw) || !isNavItemId(raw.id)) throw new SettingsError(`navBars.${bar}[${i}].id must be one of: ${NAV_ITEMS.map((n) => n.id).join(", ")}.`);
      const width = raw.width ?? "small";
      if (!NAV_WIDTHS.includes(width as NavWidth)) throw new SettingsError(`navBars.${bar}[${i}].width must be small, half or full.`);
      if (raw.visible !== undefined && typeof raw.visible !== "boolean") throw new SettingsError(`navBars.${bar}[${i}].visible must be true or false.`);
      return { id: raw.id, width: width as NavWidth, visible: raw.visible !== false };
    });
    if (next[bar].filter((n) => n.id === "spacer").length > MAX_SPACERS) throw new SettingsError(`navBars.${bar} holds at most ${MAX_SPACERS} spacers.`);
  }
  const given = Object.keys(change) as NavBarId[];
  const moved = new Set(given.flatMap((bar) => next[bar].map((n) => n.id)));
  for (const bar of NAV_BARS) if (!given.includes(bar.id)) next[bar.id] = next[bar.id].filter((n) => n.id === "spacer" || !moved.has(n.id));
  const seen = new Map<string, string>();
  for (const bar of NAV_BARS)
    for (const n of next[bar.id]) {
      if (n.id === "spacer") continue;
      if (seen.has(n.id)) throw new SettingsError(`${navItemInfo(n.id).label} is in both ${seen.get(n.id)} and ${bar.id}; an item sits in one bar.`);
      seen.set(n.id, bar.id);
    }
  return completeNavBars(next);
}

function validateKanban(current: KanbanSettings, change: unknown): KanbanSettings {
  if (!isObject(change)) throw new SettingsError("kanban must be an object.");
  const next: KanbanSettings = { ...current };
  const textField = (
    key:
      | "baseBranch"
      | "remote"
      | "upstreamRemote"
      | "upstreamUrl"
      | "upstreamBranch"
      | "sshHost"
      | "remoteAppPath"
      | "remoteBackupDir"
      | "remoteServiceLabel"
      | "remoteHealthUrl",
  ) => {
    if (change[key] === undefined) return;
    if (typeof change[key] !== "string" || !change[key].trim()) throw new SettingsError(`kanban.${key} must be a non-empty string.`);
    next[key] = change[key].trim().slice(0, 240);
  };
  textField("baseBranch");
  textField("remote");
  textField("upstreamRemote");
  textField("upstreamUrl");
  textField("upstreamBranch");
  textField("sshHost");
  textField("remoteAppPath");
  textField("remoteBackupDir");
  textField("remoteServiceLabel");
  textField("remoteHealthUrl");
  if (change.pushOnMerge !== undefined) {
    if (typeof change.pushOnMerge !== "boolean") throw new SettingsError("kanban.pushOnMerge must be true or false.");
    next.pushOnMerge = change.pushOnMerge;
  }
  if (change.probeIntervalSec !== undefined) {
    const sec = Number(change.probeIntervalSec);
    if (!Number.isInteger(sec) || sec < 15 || sec > 3600) throw new SettingsError("kanban.probeIntervalSec must be an integer between 15 and 3600.");
    next.probeIntervalSec = sec;
  }
  return next;
}

function validateTelegram(current: TelegramSettings, change: unknown): TelegramSettings {
  if (!isObject(change)) throw new SettingsError("telegram must be an object.");
  const next: TelegramSettings = { ...current };
  if (change.enabled !== undefined) {
    if (typeof change.enabled !== "boolean") throw new SettingsError("telegram.enabled must be true or false.");
    next.enabled = change.enabled;
  }
  if (change.userId !== undefined) {
    if (change.userId === null) next.userId = null;
    else {
      const id = Number(change.userId);
      if (!Number.isInteger(id) || id <= 0) throw new SettingsError("telegram.userId must be a positive Telegram user id, or null to clear it.");
      next.userId = id;
    }
  }
  return next;
}

/** What a patch may ask the caller about: a provider whose probe says it is not a chat relay. */
export interface PatchOptions {
  providerProblem?: (id: string) => string | undefined;
}

/** Strict: every given field must be valid. Used for patches from the UI, the agent and the CLI. */
export function applyPatch(current: Settings, patch: SettingsPatch, options?: PatchOptions): Settings {
  const next: Settings = structuredClone(current);
  if (patch.providers !== undefined) next.providers = validateProviders(patch.providers);
  if (patch.name !== undefined) {
    if (typeof patch.name !== "string" || !patch.name.trim()) throw new SettingsError("name must be a non-empty string.");
    next.name = patch.name.trim().slice(0, 60);
  }
  if (patch.workspace !== undefined) {
    if (patch.workspace !== "root" && patch.workspace !== "tsf") throw new SettingsError('workspace must be "root" or "tsf".');
    next.workspace = patch.workspace;
  }
  if (patch.theme !== undefined) {
    const themes = allThemes(next.customThemes);
    if (!themes.some((t) => t.id === patch.theme)) throw new SettingsError(`theme must be one of: ${themes.map((t) => t.id).join(", ")}.`);
    next.theme = patch.theme;
  }
  if (patch.showCronRuns !== undefined) {
    if (typeof patch.showCronRuns !== "boolean") throw new SettingsError("showCronRuns must be true or false.");
    next.showCronRuns = patch.showCronRuns;
  }
  if (patch.models) {
    if (patch.models.showAsTiers !== undefined) next.models.showAsTiers = !!patch.models.showAsTiers;
    if (patch.models.thinkingDisplay !== undefined) {
      if (!THINKING_DISPLAYS.includes(patch.models.thinkingDisplay)) throw new SettingsError('models.thinkingDisplay must be "full", "entry" or "hide".');
      next.models.thinkingDisplay = patch.models.thinkingDisplay;
    }
    if (patch.models.stack !== undefined)
      next.models.stack = validateStack(patch.models.stack, next.providers.map((p) => p.id), options?.providerProblem);
  }
  if (patch.providers !== undefined && patch.models?.stack === undefined)
    next.models.stack = validateStack(next.models.stack, next.providers.map((p) => p.id));
  const a = patch.agent;
  if (a) {
    if (a.model !== undefined) {
      if (!isGrade(a.model)) throw new SettingsError(`agent.model is a grade: one of ${GRADES.join(", ")}.`);
      next.agent.model = a.model;
    }
    if (a.thinking !== undefined) {
      if (!isThinking(a.thinking)) throw new SettingsError("agent.thinking must be off, minimal, low, medium, high, xhigh or max.");
      next.agent.thinking = a.thinking;
    }
    if (a.whenBusy !== undefined) {
      if (a.whenBusy !== "followUp" && a.whenBusy !== "steer") throw new SettingsError('agent.whenBusy must be "followUp" or "steer".');
      next.agent.whenBusy = a.whenBusy;
    }
    if (a.disabledTools !== undefined) next.agent.disabledTools = [...new Set(strings(a.disabledTools) ?? [])];
    if (a.disabledExtensions !== undefined) next.agent.disabledExtensions = [...new Set(strings(a.disabledExtensions) ?? [])];
    if (a.compaction) {
      const c = { ...next.agent.compaction, ...a.compaction };
      if (!Number.isInteger(c.background) || !Number.isInteger(c.force) || c.background < MIN_BACKGROUND || c.force - c.background < GAP)
        throw new SettingsError(`Compaction points must be whole tokens, background at least ${MIN_BACKGROUND} and ${GAP} below force.`);
      next.agent.compaction = { enabled: c.enabled !== false, background: c.background, force: c.force };
    }
  }
  if (patch.hotkeys !== undefined) next.hotkeys = validateHotkeys(next.hotkeys, patch.hotkeys);
  if (patch.navBars !== undefined) next.navBars = validateNavBars(next.navBars, patch.navBars);
  if (patch.kanban !== undefined) next.kanban = validateKanban(next.kanban, patch.kanban);
  if (patch.telegram !== undefined) next.telegram = validateTelegram(next.telegram, patch.telegram);
  if (patch.animations !== undefined) {
    if (!isObject(patch.animations)) throw new SettingsError(`animations is an object: { ${ANIMATION_SWITCHES.map((a) => a.id).join(", ")}, barPulse }.`);
    for (const { id } of ANIMATION_SWITCHES) {
      const v = patch.animations[id];
      if (v === undefined) continue;
      if (typeof v !== "boolean") throw new SettingsError(`animations.${id} must be true or false.`);
      next.animations[id] = v;
    }
    const { barPulse } = patch.animations;
    if (barPulse !== undefined) {
      if (!BAR_PULSES.some((p) => p.id === barPulse)) throw new SettingsError(`animations.barPulse must be one of: ${BAR_PULSES.map((p) => p.id).join(", ")}.`);
      next.animations.barPulse = barPulse;
    }
  }
  if (patch.agentName !== undefined) {
    if (typeof patch.agentName !== "string") throw new SettingsError("agentName must be a string; empty clears it.");
    const name = patch.agentName.trim().replace(/\s+/g, " ");
    if (name.length > 40) throw new SettingsError("agentName holds at most 40 characters.");
    if (/[|·<>{}]/.test(name)) throw new SettingsError("agentName may not hold |, ·, <, >, { or }.");
    next.agentName = name;
  }
  if (patch.subagents !== undefined) {
    const p = patch.subagents;
    if (!isObject(p)) throw new SettingsError("subagents is an object: { model, thinking, maxSpend, maxMinutes, maxRunning }.");
    if (p.model !== undefined) {
      if (!isGrade(p.model)) throw new SettingsError(`subagents.model is a grade: one of ${GRADES.join(", ")}.`);
      next.subagents.model = p.model;
    }
    if (p.thinking !== undefined) {
      if (!isThinking(p.thinking)) throw new SettingsError("subagents.thinking must be off, minimal, low, medium, high, xhigh or max.");
      next.subagents.thinking = p.thinking;
    }
    if (p.maxSpend !== undefined) {
      if (typeof p.maxSpend !== "number" || !(p.maxSpend >= 0.01 && p.maxSpend <= 25)) throw new SettingsError("subagents.maxSpend is dollars per subagent, 0.01 to 25.");
      next.subagents.maxSpend = Math.round(p.maxSpend * 100) / 100;
    }
    if (p.maxMinutes !== undefined) {
      if (!Number.isInteger(p.maxMinutes) || p.maxMinutes < 1 || p.maxMinutes > 240) throw new SettingsError("subagents.maxMinutes is whole minutes per subagent, 1 to 240.");
      next.subagents.maxMinutes = p.maxMinutes;
    }
    if (p.maxRunning !== undefined) {
      if (!Number.isInteger(p.maxRunning) || p.maxRunning < 1 || p.maxRunning > 12) throw new SettingsError("subagents.maxRunning is how many run at once, 1 to 12.");
      next.subagents.maxRunning = p.maxRunning;
    }
  }
  if (patch.toolSummary !== undefined) {
    const p = patch.toolSummary;
    if (!isObject(p)) throw new SettingsError("toolSummary is an object: { every, model, thinking, lines, prompt, custom }.");
    if (p.every !== undefined) {
      if (!Number.isInteger(p.every) || p.every < 1 || p.every > 10) throw new SettingsError("toolSummary.every is how many tool calls one summary covers, 1 to 10.");
      next.toolSummary.every = p.every;
    }
    if (p.model !== undefined) {
      if (!isGrade(p.model)) throw new SettingsError(`toolSummary.model is a grade: one of ${GRADES.join(", ")}.`);
      next.toolSummary.model = p.model;
    }
    if (p.thinking !== undefined) {
      if (!isThinking(p.thinking)) throw new SettingsError(`toolSummary.thinking is one of ${THINKING_LEVELS.join(", ")}.`);
      next.toolSummary.thinking = p.thinking;
    }
    if (p.lines !== undefined) {
      if (!Number.isInteger(p.lines) || p.lines < 1 || p.lines > TOOL_SUMMARY_LINES_MAX)
        throw new SettingsError(`toolSummary.lines is how many lines a summary shows in the agent panel, 1 to ${TOOL_SUMMARY_LINES_MAX}.`);
      next.toolSummary.lines = p.lines;
    }
    if (p.prompt !== undefined) {
      if (typeof p.prompt !== "string" || p.prompt.length > TOOL_SUMMARY_PROMPT_MAX)
        throw new SettingsError(`toolSummary.prompt is the one custom prompt for the summarizer, up to ${TOOL_SUMMARY_PROMPT_MAX} characters; "" deletes it.`);
      next.toolSummary.prompt = p.prompt;
    }
    if (p.custom !== undefined) {
      if (typeof p.custom !== "boolean") throw new SettingsError("toolSummary.custom is true to run the custom prompt, false to run the default one.");
      next.toolSummary.custom = p.custom;
    }
    if (next.toolSummary.custom && !next.toolSummary.prompt.trim()) {
      if (p.custom === true) throw new SettingsError("toolSummary.custom runs the custom prompt: save one in toolSummary.prompt first.");
      next.toolSummary.custom = false; // deleting the custom prompt goes back to the default one
    }
  }
  if (patch.pages !== undefined) {
    const p = patch.pages;
    if (!isObject(p)) throw new SettingsError("pages is an object: { label, folders }.");
    if (p.label !== undefined) {
      const label = typeof p.label === "string" ? p.label.trim().replace(/\s+/g, " ") : "";
      if (!label || label.length > 24 || /[|·<>{}]/.test(label)) throw new SettingsError('pages.label is the list\'s plural name, 1 to 24 characters, such as "Reports".');
      next.pages.label = label;
    }
    if (p.folders !== undefined) {
      if (typeof p.folders !== "boolean") throw new SettingsError("pages.folders is true or false.");
      next.pages.folders = p.folders;
    }
  }
  if (patch.brand !== undefined) {
    const b = patch.brand;
    if (!isObject(b)) throw new SettingsError("brand is an object: { icon, favicon }.");
    for (const k of ["icon", "favicon"] as const) {
      const value = b[k];
      if (value === undefined) continue;
      const svg = typeof value === "string" ? value.trim() : null;
      if (svg === null || svg.length > 20_000 || (svg && !/^<svg[\s>]/i.test(svg)) || /<script|\son\w+\s*=/i.test(svg))
        throw new SettingsError(`brand.${k} is SVG markup starting with <svg, up to 20,000 characters, with no scripts; "" removes it.`);
      next.brand[k] = svg;
    }
  }
  if (!next.models.stack.some((s) => s.grade === next.agent.model))
    throw new SettingsError(`The stack has no ${next.agent.model} row. Pick one of: ${next.models.stack.map((s) => s.grade).join(", ")}.`);
  return next;
}

/** Lenient: read a file a person may have edited by hand; anything invalid falls back to the default with a warning. */
export function normalize(raw: unknown, warn: (message: string) => void): Settings {
  const res: Settings = structuredClone(DEFAULT_SETTINGS);
  if (!isObject(raw)) {
    warn("settings.json is not an object; using defaults.");
    return res;
  }
  const attempt = (label: string, patch: SettingsPatch) => {
    try {
      Object.assign(res, applyPatch(res, patch));
    } catch (exc) {
      warn(`settings.json ${label}: ${(exc as Error).message} Using the previous value.`);
    }
  };
  // Custom themes first: `theme` may name one.
  const themeIds = new Set<string>();
  for (const theme of Array.isArray(raw.customThemes) ? raw.customThemes : []) {
    const t = theme as CustomTheme;
    const problem = customThemeError(t) ?? (themeIds.has(t?.id) ? `Theme id ${t.id} is used twice.` : undefined);
    if (problem) warn(`settings.json custom theme ${t?.id ?? "?"}: ${problem}`);
    else {
      themeIds.add(t.id);
      res.customThemes.push({ id: t.id, name: t.name.trim().slice(0, 40), mode: t.mode, colors: { ...t.colors }, radius: t.radius, font: t.font });
    }
  }
  // Relay providers before the stack: a stack row may name one of them.
  if (raw.providers !== undefined) {
    if (!Array.isArray(raw.providers)) warn("settings.json providers must be a list; ignoring it.");
    else {
      const seen = new Set<string>();
      for (const entry of raw.providers) {
        try {
          res.providers.push(validateProvider(entry, seen));
        } catch (error) {
          warn(`settings.json ${(error as Error).message} Using the previous value.`);
        }
      }
    }
  }
  const models = isObject(raw.models) ? raw.models : {};
  attempt("models", { models: { showAsTiers: models.showAsTiers as boolean | undefined, stack: models.stack as StackModel[] | undefined } });
  if (models.thinkingDisplay !== undefined) attempt("models.thinkingDisplay", { models: { thinkingDisplay: models.thinkingDisplay as ThinkingDisplay } });
  attempt("name", { name: raw.name as string | undefined });
  attempt("workspace", { workspace: raw.workspace as Settings["workspace"] | undefined });
  attempt("theme", { theme: raw.theme as string | undefined });
  attempt("showCronRuns", { showCronRuns: raw.showCronRuns as boolean | undefined });
  if (raw.hotkeys !== undefined) attempt("hotkeys", { hotkeys: raw.hotkeys as Record<string, string> });
  if (isObject(raw.animations)) {
    // Before bar pulse styles, the water drop was a switch: waterDrop false reads as off.
    const a = raw.animations;
    const barPulse = a.barPulse ?? (a.waterDrop === false ? "off" : undefined);
    const switches = Object.fromEntries(ANIMATION_SWITCHES.map(({ id }) => [id, a[id]]).filter(([, v]) => v !== undefined));
    attempt("animations", { animations: { ...switches, barPulse: barPulse as BarPulse | undefined } });
  }
  if (raw.navBars !== undefined) attempt("navBars", { navBars: raw.navBars as SettingsPatch["navBars"] });
  if (isObject(raw.kanban)) {
    for (const k of [
      "baseBranch",
      "remote",
      "upstreamRemote",
      "upstreamUrl",
      "upstreamBranch",
      "pushOnMerge",
      "sshHost",
      "remoteAppPath",
      "remoteBackupDir",
      "remoteServiceLabel",
      "remoteHealthUrl",
      "probeIntervalSec",
    ] as const) {
      if (raw.kanban[k] !== undefined) attempt(`kanban.${k}`, { kanban: { [k]: raw.kanban[k] } as Partial<KanbanSettings> });
    }
  }
  if (isObject(raw.telegram)) {
    for (const k of ["enabled", "userId"] as const)
      if (raw.telegram[k] !== undefined) attempt(`telegram.${k}`, { telegram: { [k]: raw.telegram[k] } as Partial<TelegramSettings> });
  }
  if (raw.agentName !== undefined) attempt("agentName", { agentName: raw.agentName as string });
  if (isObject(raw.subagents))
    for (const [key, value] of Object.entries(raw.subagents)) attempt(`subagents.${key}`, { subagents: { [key]: value } as SettingsPatch["subagents"] });
  if (isObject(raw.toolSummary))
    for (const [key, value] of Object.entries(raw.toolSummary)) attempt(`toolSummary.${key}`, { toolSummary: { [key]: value } as SettingsPatch["toolSummary"] });
  if (isObject(raw.pages)) for (const [key, value] of Object.entries(raw.pages)) attempt(`pages.${key}`, { pages: { [key]: value } as SettingsPatch["pages"] });
  if (isObject(raw.brand)) for (const [key, value] of Object.entries(raw.brand)) attempt(`brand.${key}`, { brand: { [key]: value } as SettingsPatch["brand"] });
  const agent = isObject(raw.agent) ? raw.agent : {};
  for (const k of ["model", "thinking", "whenBusy", "disabledTools", "disabledExtensions", "compaction"] as const)
    if (agent[k] !== undefined) attempt(`agent.${k}`, { agent: { [k]: agent[k] } as SettingsPatch["agent"] });
  const ids = new Set<string>();
  for (const job of Array.isArray(raw.cron) ? raw.cron : []) {
    try {
      const valid = validateJob(job as CronJob);
      if (ids.has(valid.id)) throw new SettingsError(`Cron id ${valid.id} is used twice.`);
      ids.add(valid.id);
      res.cron.push(valid);
    } catch (error) {
      warn(`settings.json cron ${(job as CronJob)?.id ?? "?"}: ${(error as Error).message}`);
    }
  }
  const snippetIds = new Set<string>();
  for (const snippet of Array.isArray(raw.snippets) ? raw.snippets : []) {
    try {
      const valid = validateSnippet(snippet as Snippet);
      if (snippetIds.has(valid.id)) throw new SettingsError(`Snippet id ${valid.id} is used twice.`);
      snippetIds.add(valid.id);
      res.snippets.push(valid);
    } catch (error) {
      warn(`settings.json snippet ${(snippet as Snippet)?.id ?? "?"}: ${(error as Error).message}`);
    }
  }
  return res;
}

/** settings.json with each stack row on one line, so the file stays easy to read and diff. */
export function formatSettings(settings: Settings): string {
  const json = JSON.stringify(settings, null, 2);
  return (
    json.replace(
      /\{\n\s+"grade": ("[^"]+"),(?:\n\s+"provider": ("[^"]+"),)?\n\s+"model": ("[^"]+"),\n\s+"thinking": ("[^"]+")(?:,\n\s+"openrouterProvider": ("[^"]+"))?\n\s+\}/g,
      (_m, grade, provider, model, thinking, orp) =>
        `{ "grade": ${grade}${provider ? `, "provider": ${provider}` : ""}, "model": ${model}, "thinking": ${thinking}${orp ? `, "openrouterProvider": ${orp}` : ""} }`,
    ) +
    "\n"
  );
}

export class SettingsStore {
  private current: Settings;
  private lastText = "";
  private listeners = new Set<(settings: Settings, previous: Settings) => void>();
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  readonly warnings: string[] = [];
  readonly file: string;
  private readonly log: LoggerLike;

  constructor(file: string, log: LoggerLike) {
    this.file = file;
    this.log = log;
    this.current = this.read();
    if (!existsSync(file)) this.write(this.current);
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  subscribe(fn: (settings: Settings, previous: Settings) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  patch(patch: SettingsPatch, options?: PatchOptions): Settings {
    return this.commit(applyPatch(this.current, patch, options));
  }

  /** Replace the cron list (the cron service validates each job first). */
  setCron(jobs: CronJob[]): Settings {
    return this.commit({ ...structuredClone(this.current), cron: jobs.map(validateJob) });
  }

  /** Replace the snippet list (the snippet service validates each one first). */
  setSnippets(snippets: Snippet[]): Settings {
    return this.commit({ ...structuredClone(this.current), snippets: snippets.map(validateSnippet) });
  }

  /** Replace the custom themes (the theme service validates each one first). An active theme that's gone falls back to
   * the default. */
  setCustomThemes(themes: CustomTheme[]): Settings {
    const next = { ...structuredClone(this.current), customThemes: themes };
    if (!allThemes(themes).some((t) => t.id === next.theme)) next.theme = DEFAULT_THEME;
    return this.commit(next);
  }

  /** Follow hand edits of the file. */
  watch(): void {
    this.watcher = watch(dirname(this.file), (_event, name) => {
      if (name && name !== basename(this.file)) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.reload(), 200);
    });
  }

  close(): void {
    clearTimeout(this.timer);
    this.watcher?.close();
  }

  private reload() {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch {
      return;
    }
    if (text === this.lastText) return;
    this.lastText = text;
    const previous = this.current;
    this.current = this.read(text);
    this.log.info("settings.reloaded", { file: this.file });
    for (const fn of this.listeners) fn(this.get(), previous);
  }

  private read(text?: string): Settings {
    this.warnings.length = 0;
    let raw: unknown = {};
    try {
      text ??= existsSync(this.file) ? readFileSync(this.file, "utf8") : "{}";
      this.lastText = text;
      raw = JSON.parse(text);
    } catch (err) {
      this.warnings.push(`settings.json is not valid JSON (${(err as Error).message}); using defaults until it is fixed.`);
    }
    const conf = normalize(raw, (message) => this.warnings.push(message));
    for (const message of this.warnings) this.log.warn("settings.invalid", { message });
    return conf;
  }

  private commit(next: Settings): Settings {
    const previous = this.current;
    this.current = next;
    this.write(next);
    for (const fn of this.listeners) fn(this.get(), previous);
    return this.get();
  }

  private write(settings: Settings) {
    const text = formatSettings(settings);
    this.lastText = text;
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, text);
    renameSync(temp, this.file);
  }
}
