// Level 3: the team settings, .tsf/settings.json. The team's name, its members in switcher order, the Lead, the look
// every member shares, and the communication limits. Validated and hot reloaded the same way member settings are:
// patches are strict, a hand-edited file is read leniently. The look keys (theme, custom themes, brand, animations,
// hotkeys) live here, and each member reads them through its own SettingsStore (lookFor).
import { existsSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import {
  DEFAULT_ENGINEER_COLORS,
  DEFAULT_MEMBER_TINT,
  LIST_KINDS,
  MAX_MEMBER_TINT,
  MEMBER_ID,
  memberAccentError,
  type ListKind,
  type MemberEntry,
  type Settings,
  type TeamLook,
  type TeamSettings,
  type TeamSettingsPatch,
  type EngineerColors,
} from "@tsf/shared";
import type { LoggerLike } from "#durable";
import { DEFAULT_SETTINGS, normalize, type Look, type LookSource } from "../factory/settings.ts";

export class TeamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamError";
  }
}

const BLANK = "A blank member, waiting to be configured.";

/** The Empty Factory: a Lead whose list is Conversations, and three blank page members. */
export const DEFAULT_TEAM: TeamSettings = {
  name: "Tiny Software Factory",
  lead: "lead",
  members: [
    {
      id: "lead",
      role: "Lead",
      list: "conversations",
      description: "Leads the team. Reads every factory, prompts and steers the members, and never does their work.",
      extensions: ["factory", "identity", "coding-tools", "preferences", "subagents", "jobs", "classifier", "tool-summary", "tsf", "team"],
      theme: { accent: "slot-1", tint: DEFAULT_MEMBER_TINT },
    },
    { id: "member-1", role: "Member 1", list: "pages", description: BLANK, extensions: ["*"], theme: { accent: "slot-2", tint: DEFAULT_MEMBER_TINT } },
    { id: "member-2", role: "Member 2", list: "pages", description: BLANK, extensions: ["*"], theme: { accent: "slot-3", tint: DEFAULT_MEMBER_TINT } },
    { id: "member-3", role: "Member 3", list: "pages", description: BLANK, extensions: ["*"], theme: { accent: "slot-4", tint: DEFAULT_MEMBER_TINT } },
  ],
  look: {
    theme: DEFAULT_SETTINGS.theme,
    customThemes: [],
    brand: { ...DEFAULT_SETTINGS.brand },
    animations: { ...DEFAULT_SETTINGS.animations },
    hotkeys: {},
  },
  communication: { maxMessagesPerConversation: 24, maxOpenConversations: 12, deliverWhenBusy: "followUp" },
  switcher: { previewItems: 4 },
  engineerName: "",
  engineerColors: { ...DEFAULT_ENGINEER_COLORS },
};

/** The engineer's two colors: hex, like #e5357f. */
function engineerColors(current: EngineerColors, v: unknown): EngineerColors {
  if (!isObject(v)) throw new TeamError('engineerColors is { primary, secondary }, two hex colors like "#e5357f".');
  const next = { ...current };
  for (const key of ["primary", "secondary"] as const) {
    if (v[key] === undefined) continue;
    const hex = typeof v[key] === "string" ? (v[key] as string).trim().toLowerCase() : "";
    if (!/^#[0-9a-f]{6}$/.test(hex)) throw new TeamError(`engineerColors.${key} is a hex color like "#e5357f".`);
    next[key] = hex;
  }
  return next;
}

/** The human's name: words only, at most 40 characters. Empty clears it. */
function personName(v: unknown): string {
  if (typeof v !== "string") throw new TeamError("engineerName is text: the human engineer's name, or empty.");
  const name = v.trim().replace(/\s+/g, " ");
  if (name.length > 40) throw new TeamError("engineerName holds at most 40 characters.");
  if (/[@`<>]/.test(name)) throw new TeamError("engineerName cannot hold @, ` or angle brackets.");
  return name;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const LABEL_BAD = /[|·<>{}]/;

function cleanText(value: unknown, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!text || text.length > max || LABEL_BAD.test(text)) throw new TeamError(`${field} is 1 to ${max} characters, without |, ·, <, >, { or }.`);
  return text;
}

function memberTheme(raw: unknown, field: string, current: MemberEntry["theme"]): MemberEntry["theme"] {
  if (!isObject(raw)) throw new TeamError(`${field} is { accent, tint }: an accent hex color or slot-1 to slot-4, and a tint 0 to ${MAX_MEMBER_TINT}.`);
  const next = { ...current };
  if (raw.accent !== undefined) {
    const problem = typeof raw.accent === "string" ? memberAccentError(raw.accent.trim()) : `${field}.accent is a hex color or slot-1 to slot-4.`;
    if (problem) throw new TeamError(problem);
    next.accent = (raw.accent as string).trim().toLowerCase();
  }
  if (raw.tint !== undefined) {
    if (typeof raw.tint !== "number" || !(raw.tint >= 0 && raw.tint <= MAX_MEMBER_TINT)) throw new TeamError(`${field}.tint is 0 to ${MAX_MEMBER_TINT}.`);
    next.tint = Math.round(raw.tint * 1000) / 1000;
  }
  return next;
}

/** One member entry from a file: every field checked, with the fix in the message. */
function memberEntry(raw: unknown, index: number): MemberEntry {
  if (!isObject(raw)) throw new TeamError(`members[${index}] is an object: { id, role, list, description, extensions, theme }.`);
  const id = String(raw.id ?? "");
  if (!MEMBER_ID.test(id)) throw new TeamError(`members[${index}].id "${id}" must be lowercase letters, digits and dashes.`);
  const list = (raw.list ?? "pages") as ListKind;
  if (!LIST_KINDS.includes(list)) throw new TeamError(`members[${index}].list must be one of: ${LIST_KINDS.join(", ")}.`);
  const extensions = raw.extensions === undefined ? ["*"] : raw.extensions;
  if (!Array.isArray(extensions) || !extensions.length || extensions.some((e) => typeof e !== "string"))
    throw new TeamError(`members[${index}].extensions lists catalog extension ids, or ["*"] for all of them.`);
  const slot = `slot-${(index % 4) + 1}`;
  return {
    id,
    role: cleanText(raw.role ?? id, `members[${index}].role`, 24),
    list,
    description: raw.description === undefined || raw.description === "" ? "" : cleanText(raw.description, `members[${index}].description`, 160),
    extensions: [...new Set(extensions as string[])],
    theme: raw.theme === undefined ? { accent: slot, tint: DEFAULT_MEMBER_TINT } : memberTheme(raw.theme, `members[${index}].theme`, { accent: slot, tint: DEFAULT_MEMBER_TINT }),
  };
}

function communication(current: TeamSettings["communication"], raw: Record<string, unknown>): TeamSettings["communication"] {
  const next = { ...current };
  if (raw.maxMessagesPerConversation !== undefined) {
    const n = raw.maxMessagesPerConversation;
    if (!Number.isInteger(n) || (n as number) < 4 || (n as number) > 200) throw new TeamError("communication.maxMessagesPerConversation is 4 to 200.");
    next.maxMessagesPerConversation = n as number;
  }
  if (raw.maxOpenConversations !== undefined) {
    const n = raw.maxOpenConversations;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 100) throw new TeamError("communication.maxOpenConversations is 1 to 100.");
    next.maxOpenConversations = n as number;
  }
  if (raw.deliverWhenBusy !== undefined) {
    if (raw.deliverWhenBusy !== "followUp" && raw.deliverWhenBusy !== "steer") throw new TeamError('communication.deliverWhenBusy is "followUp" or "steer".');
    next.deliverWhenBusy = raw.deliverWhenBusy;
  }
  return next;
}

function switcher(current: TeamSettings["switcher"], raw: Record<string, unknown>): TeamSettings["switcher"] {
  if (raw.previewItems === undefined) return { ...current };
  const n = raw.previewItems;
  if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 8) throw new TeamError("switcher.previewItems is 0 to 8.");
  return { previewItems: n as number };
}

/** The look keys through the member settings' own lenient reader, so a theme, hotkey or brand is checked one way. */
function readLook(raw: unknown, warn: (message: string) => void): TeamLook {
  const r = isObject(raw) ? raw : {};
  const s = normalize({ theme: r.theme, customThemes: r.customThemes, brand: r.brand, animations: r.animations, hotkeys: r.hotkeys }, (m) => warn(m.replace("settings.json", "settings.json look")));
  return { theme: s.theme, customThemes: s.customThemes, brand: s.brand, animations: s.animations, hotkeys: s.hotkeys };
}

/** Lenient: a file a person may have edited by hand. Anything invalid falls back to the default with a warning. */
export function normalizeTeam(raw: unknown, warn: (message: string) => void): TeamSettings {
  const out = structuredClone(DEFAULT_TEAM);
  if (!isObject(raw)) {
    warn("settings.json is not an object; using the team defaults.");
    return out;
  }
  try {
    if (raw.name !== undefined) out.name = cleanText(raw.name, "name", 60);
  } catch (error) {
    warn(`settings.json name: ${(error as Error).message}`);
  }
  if (raw.members !== undefined) {
    const members: MemberEntry[] = [];
    (Array.isArray(raw.members) ? raw.members : []).forEach((m, i) => {
      try {
        const entry = memberEntry(m, i);
        if (members.some((x) => x.id === entry.id)) throw new TeamError(`members[${i}].id "${entry.id}" is used twice.`);
        members.push(entry);
      } catch (error) {
        warn(`settings.json ${(error as Error).message}`);
      }
    });
    if (members.length) out.members = members;
    else warn("settings.json members is empty or invalid; using the template's four members.");
  }
  if (raw.lead !== undefined) out.lead = String(raw.lead);
  if (!out.members.some((m) => m.id === out.lead)) {
    if (raw.lead !== undefined) warn(`settings.json lead "${String(raw.lead)}" is not a member; ${out.members[0].id} leads.`);
    out.lead = out.members[0].id;
  }
  out.look = readLook(raw.look, warn);
  if (raw.engineerName !== undefined)
    try {
      out.engineerName = personName(raw.engineerName);
    } catch (error) {
      warn(`settings.json ${(error as Error).message}`);
    }
  if (raw.engineerColors !== undefined)
    try {
      out.engineerColors = engineerColors(out.engineerColors, raw.engineerColors);
    } catch (error) {
      warn(`settings.json ${(error as Error).message}`);
    }
  for (const [key, read] of [
    ["communication", (v: Record<string, unknown>) => (out.communication = communication(out.communication, v))],
    ["switcher", (v: Record<string, unknown>) => (out.switcher = switcher(out.switcher, v))],
  ] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (!isObject(value)) {
      warn(`settings.json ${key} is an object; using the defaults.`);
      continue;
    }
    for (const [field, v] of Object.entries(value))
      try {
        read({ [field]: v });
      } catch (error) {
        warn(`settings.json ${(error as Error).message}`);
      }
  }
  return out;
}

/** Strict: every field given must be valid. Members merge by id. */
export function applyTeamPatch(current: TeamSettings, patch: TeamSettingsPatch): TeamSettings {
  const next = structuredClone(current);
  if (!isObject(patch)) throw new TeamError("A team patch is an object: { name, engineerName, engineerColors, members, communication, switcher }.");
  if (patch.name !== undefined) next.name = cleanText(patch.name, "name", 60);
  if (patch.engineerName !== undefined) next.engineerName = personName(patch.engineerName);
  if (patch.engineerColors !== undefined) next.engineerColors = engineerColors(next.engineerColors, patch.engineerColors);
  if (patch.members !== undefined) {
    if (!Array.isArray(patch.members)) throw new TeamError("members is a list of { id, role?, description?, theme? }.");
    for (const change of patch.members) {
      const member = next.members.find((m) => m.id === change?.id);
      if (!member) throw new TeamError(`No member "${change?.id}". Members: ${next.members.map((m) => m.id).join(", ")}. Adding one is a settings.json edit and a restart.`);
      for (const key of Object.keys(change))
        if (!["id", "role", "description", "theme"].includes(key))
          throw new TeamError(`members[].${key} changes with a settings.json edit and a restart. A patch changes role, description and theme.`);
      if (change.role !== undefined) member.role = cleanText(change.role, "role", 24);
      if (change.description !== undefined) member.description = cleanText(change.description, "description", 160);
      if (change.theme !== undefined) member.theme = memberTheme(change.theme, `${member.id}.theme`, member.theme);
    }
  }
  if (patch.communication !== undefined) {
    if (!isObject(patch.communication)) throw new TeamError("communication is an object.");
    next.communication = communication(next.communication, patch.communication);
  }
  if (patch.switcher !== undefined) {
    if (!isObject(patch.switcher)) throw new TeamError("switcher is an object: { previewItems }.");
    next.switcher = switcher(next.switcher, patch.switcher);
  }
  return next;
}

/** What a restart is needed for: the roster, the Lead, a member's list or extensions. */
const shape = (t: TeamSettings) => JSON.stringify([t.lead, t.members.map((m) => [m.id, m.list, m.extensions])]);

export class TeamSettingsStore {
  private current: TeamSettings;
  private lastText = "";
  private readonly booted: string;
  private listeners = new Set<(next: TeamSettings, previous: TeamSettings) => void>();
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  readonly warnings: string[] = [];
  readonly file: string;
  private readonly log: LoggerLike;

  constructor(file: string, log: LoggerLike) {
    this.file = file;
    this.log = log;
    this.current = this.read();
    this.booted = shape(this.current);
  }

  get(): TeamSettings {
    return structuredClone(this.current);
  }

  member(id: string): MemberEntry | undefined {
    const m = this.current.members.find((x) => x.id === id);
    return m ? structuredClone(m) : undefined;
  }

  subscribe(fn: (next: TeamSettings, previous: TeamSettings) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  patch(patch: TeamSettingsPatch): TeamSettings {
    return this.commit(applyTeamPatch(this.current, patch));
  }

  /** One member's view of the look: the team's look plus its own theme variant. Its SettingsStore validated a change. */
  lookFor(id: string): LookSource {
    return {
      get: (): Look => {
        const look = this.current.look;
        const theme = this.current.members.find((m) => m.id === id)?.theme ?? { accent: "slot-1", tint: DEFAULT_MEMBER_TINT };
        return structuredClone({ ...look, memberTheme: theme }) as Look;
      },
      set: (change) => {
        const next = this.get();
        const { memberTheme: variant, ...look } = change;
        next.look = { ...next.look, ...(look as Partial<TeamLook>) };
        if (variant) {
          const member = next.members.find((m) => m.id === id);
          if (member) member.theme = { ...variant };
        }
        this.commit(next);
      },
      subscribe: (fn) => this.subscribe(() => fn()),
    };
  }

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
    const previous = this.current;
    const next = this.read(text);
    // Keep routing consistent with the factories already open until the restart.
    if (previous.members.some(m => m.id === "developer") && shape(next) !== shape(previous)) return;
    this.current = next;
    this.log.info("team.settings_reloaded", { file: this.file });
    for (const fn of this.listeners) fn(this.get(), previous);
  }

  private read(text?: string): TeamSettings {
    this.warnings.length = 0;
    let raw: unknown = {};
    try {
      text ??= existsSync(this.file) ? readFileSync(this.file, "utf8") : "{}";
      this.lastText = text;
      raw = JSON.parse(text);
    } catch (error) {
      this.warnings.push(`settings.json is not valid JSON (${(error as Error).message}); using the team defaults until it is fixed.`);
    }
    const settings = normalizeTeam(raw, (message) => this.warnings.push(message));
    if (this.booted && shape(settings) !== this.booted)
      this.warnings.push("The team's members, Lead, lists or extensions changed in settings.json. Restart the factory to apply them: just tsf restart.");
    for (const message of this.warnings) this.log.warn("team.settings_invalid", { message });
    return settings;
  }

  private commit(next: TeamSettings): TeamSettings {
    const previous = this.current;
    this.current = next;
    const text = `${JSON.stringify(next, null, 2)}\n`;
    this.lastText = text;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, this.file);
    for (const fn of this.listeners) fn(this.get(), previous);
    return this.get();
  }
}

/** A member's settings when its file is {}: the Level 2 defaults, named for its role, on Workhorse A at high thinking
 * (the Lead on SOTA S+ at medium thinking). */
export function memberDefaults(entry: MemberEntry, lead: boolean): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.name = entry.role;
  // Members work on Workhorse A at high thinking; the Lead runs on SOTA S+ at medium for judgment across the team.
  if (lead) {
    s.agent.model = "S+";
    s.agent.thinking = "medium";
  } else {
    s.agent.model = "A";
    s.agent.thinking = "high";
  }
  if (entry.list !== "kanban")
    s.navBars.pages = s.navBars.pages.map(n => ["modeSwitch","newTicket","boardView"].includes(n.id) ? { ...n, visible: false } : n);
  if (entry.list === "conversations") {
    // A list that is not pages has no folders: the New folder button waits hidden.
    s.navBars.pages = s.navBars.pages.map((n) => (n.id === "newFolder" ? { ...n, visible: false } : n));
  }
  // The Lead's list bar: its filter on a row of its own, after Unselect.
  if (entry.list === "conversations") {
    const bar = s.navBars.pages.filter((n) => n.id !== "conversationFilter");
    bar.splice(bar.findIndex((n) => n.id === "unselect") + 1, 0, { id: "conversationFilter", width: "full", visible: true });
    s.navBars.pages = bar;
  }
  // The Lead's catch-up job is on by default: it always knows the state of the team (D5b).
  if (lead) s.cron = [{ id: "team-catch-up", name: "Team catch-up", schedule: "* * * * *", prompt: "", job: "team-catch-up", enabled: true }];
  return s;
}
