// The client's one store: the stream connection, factory state, the agent transcript, page html, layout and toasts.
// Every action goes through the same HTTP API the CLI and the agent's tools use.
//
// Level 3: one shell, one active member. `api` and the member stream reach the active member (/m/<id>); switching
// member closes the stream, reconnects to the new one, and paints its last frame at once. A second, always-on team
// stream feeds the SAT switcher's cards, the unread dots and the conversations.
import { nextTick, reactive, shallowRef, watch } from "vue";
import {
  LEARNING_SUMMARY,
  AgentModel,
  TsfClient,
  TsfError,
  memberBase,
  memberTheme,
  newRequestId,
  themeById,
  themeCss,
  type Conversation,
  type ConversationDetail,
  type ConversationStatus,
  type DecisionReply,
  type MemberCard,
  type TeamFrame,
  type TeamMessage,
  type TeamRef,
  type TeamState,
  type AgentViewState,
  type AuthLoginMethod,
  type AuthLoginState,
  type AuthState,
  type CommandDecision,
  type ProviderTestResult,
  type CronJob,
  type CustomTheme,
  type DeployTargetStatus,
  type FactoryState,
  type Frame,
  type GateDecision,
  type JobRunInfo,
  type LocalCommitDecision,
  type ModelProvider,
  type Preference,
  type PreferenceLoad,
  type SubagentInfo,
  type SubagentSpec,
  type ToolSummary,
  type TranscriptItem,
  type Page,
  type Panel,
  type PromptInfo,
  type SettingsPatch,
  type Snippet,
  type Ticket,
  type TicketPriority,
  type TicketQuestionAnswer,
  type TicketStatus,
  type TicketSubtask,
  type TraceDetail,
  type TracesPage,
  type TracesQuery,
  type UiCommand,
  type UploadResult,
  type WhenBusy,
  TICKET_STATUSES,
} from "@tsf/shared";

/** The member a link (?m=<id>) or this browser last had in front. Empty until the team says who leads. */
const savedMember = /^#(?:learning-friction-|run-)/.test(location.hash) ? "analyst" : new URLSearchParams(location.search).get("m") || localStorage.getItem("tsf.member") || "";
/** The active member's API. Reassigned on a switch: importers see the new client (a live binding). */
export let api = new TsfClient(savedMember ? memberBase(savedMember) : "");
/** The team's routes: never prefixed. */
export const teamApi = new TsfClient("");

export type Connection = "connecting" | "live" | "offline" | "locked";
export type SettingsTab =
  | "agent"
  | "kanban"
  | "context"
  | "cron"
  | "jobs"
  | "subagents"
  | "preferences"
  | "toolSummary"
  | "traces"
  | "models"
  | "tools"
  | "prompt"
  | "extensions"
  | "theme"
  | "animations"
  | "navBars"
  | "hotkeys"
  | "conversations"
  | "conversationPrompt"
  | "collaboration";

/** A question for ConfirmDialog.vue. `danger` marks an action that deletes something. */
export interface Ask {
  title: string;
  message: string;
  /** The action button's label, such as "Delete". */
  confirm: string;
  danger?: boolean;
}

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "ok" | "warn" | "bad";
}

/** The list and the agent start at the same width: 460px, narrower when the window would leave the page under 320px. */
const SIDE_WIDTH = Math.round(Math.min(460, Math.max(240, (innerWidth - 320) / 2)));

/** The panels this browser last showed. At least one shows; anything unreadable shows all three. */
function savedLayout(): Record<Panel, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem("tsf.layout") ?? "null") as Partial<Record<Panel, unknown>> | null;
    const layout = { list: v?.list !== false, page: v?.page !== false, agent: v?.agent !== false };
    if (layout.list || layout.page || layout.agent) return layout;
  } catch {}
  return { list: true, page: true, agent: true };
}

export const ui = reactive({
  connection: "connecting" as Connection,
  /** Which panels show, kept in this browser. At least one does: hiding the last one keeps it. The list alone fills the screen. */
  layout: savedLayout(),
  agentWidth: Number(localStorage.getItem("tsf.agentWidth")) || SIDE_WIDTH,
  listWidth: Number(localStorage.getItem("tsf.listWidth")) || SIDE_WIDTH,
  activePage: (localStorage.getItem("tsf.activePage") || null) as string | null,
  activeTicket: (localStorage.getItem("tsf.activeTicket") || null) as string | null,
  viewMode: (localStorage.getItem("tsf.viewMode") === "pages" ? "pages" : "board") as "board" | "pages",
  boardView: (localStorage.getItem("tsf.boardView") === "columns" ? "columns" : "list") as "list" | "columns",
  /** Folders open in the list. */
  openFolders: JSON.parse(localStorage.getItem("tsf.openFolders") || "[]") as string[],
  settings: { open: false, tab: "agent" as SettingsTab },
  /** A hotkey dialog is listening for a combo: global hotkeys pause. */
  capturing: false,
  composerFocus: 0,
  toasts: [] as Toast[],
  /** The open confirm dialog, if any. */
  ask: null as (Ask & { resolve: (ok: boolean) => void }) | null,
  /** Goes up when the New folder nav item is pressed: the list starts naming a new folder. */
  newFolder: 0,
  /** Goes up when the New ticket nav item is pressed: the board opens the inline ticket creator. */
  newTicket: 0,
  /** Pages that changed while someone looked elsewhere. */
  updated: [] as string[],
  /** Tickets that changed while someone looked elsewhere. */
  updatedTickets: [] as string[],
  /** The subagent Settings > Subagents opens on. */
  focusSubagent: null as string | null,
  /** A job run to open in Settings > Jobs, from a page header's job run link. */
  focusJobRun: null as number | null,
  /** Level 3: the member in front, and the team. */
  member: savedMember,
  /** The SAT switcher is open. */
  switcher: false,
  /** The switcher's stack, front card first, kept in this browser. */
  switcherOrder: JSON.parse(localStorage.getItem("tsf.switcherOrder") || "[]") as string[],
  /** Each member's newest activity the engineer has seen: its card shows an unread dot past it. */
  lastSeen: JSON.parse(localStorage.getItem("tsf.lastSeen") || "{}") as Record<string, number>,
  /** The open conversation, on the Lead. */
  activeConversation: (localStorage.getItem("tsf.activeConversation") || null) as string | null,
  /** The Conversations list's status filter. */
  conversationFilter: "all" as "all" | ConversationStatus,
  /** Goes up on every member switch: the shell cross-fades to the new member's colors. */
  switched: 0,
});

// ------------------------------------------------------------------ each member's own view (Level 3)

/** What the engineer arranged for one member: which panels show, how wide, what's open. Saved per member in this
 * browser, and loaded when that member comes to the front. */
interface MemberView {
  layout: Record<Panel, boolean>;
  agentWidth: number;
  listWidth: number;
  activePage: string | null;
  openFolders: string[];
  activeConversation: string | null;
  conversationFilter: "all" | ConversationStatus;
}
const viewKey = (id: string) => `tsf.view.${id}`;
function readView(id: string): MemberView | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(viewKey(id)) ?? "null") as MemberView | null;
    return v && typeof v === "object" && v.layout ? v : undefined;
  } catch {
    return undefined;
  }
}
const currentView = (): MemberView => ({
  layout: { ...ui.layout },
  agentWidth: Math.round(ui.agentWidth),
  listWidth: Math.round(ui.listWidth),
  activePage: ui.activePage,
  openFolders: [...ui.openFolders],
  activeConversation: ui.activeConversation,
  conversationFilter: ui.conversationFilter,
});
function applyView(v: MemberView | undefined) {
  const layout = v?.layout && (v.layout.list || v.layout.page || v.layout.agent) ? v.layout : { list: true, page: true, agent: true };
  ui.layout = { list: layout.list !== false, page: layout.page !== false, agent: layout.agent !== false };
  ui.agentWidth = v?.agentWidth || SIDE_WIDTH;
  ui.listWidth = v?.listWidth || SIDE_WIDTH;
  ui.activePage = v?.activePage ?? null;
  ui.openFolders = v?.openFolders ?? [];
  ui.activeConversation = v?.activeConversation ?? null;
  ui.conversationFilter = v?.conversationFilter ?? "all";
}
const saveView = (id: string) => id && localStorage.setItem(viewKey(id), JSON.stringify(currentView()));

// The URL names the member in front and its open item: ?m=lead&open=C-4. A link opens it.
export const learningDetail = shallowRef<Pick<Page, "title" | "html" | "id">>();
const linked = new URLSearchParams(location.search).get("open");
const boardLink = new URLSearchParams(location.search).get("view") === "board";
if (savedMember) applyView(readView(savedMember) ?? currentView());
if (linked) {
  if (/^C-\d+$/i.test(linked)) ui.activeConversation = linked.toUpperCase();
  else if (savedMember === "developer" && boardLink) {
    ui.activeTicket = linked;
    ui.viewMode = "board";
  } else {
    ui.activePage = linked;
    ui.viewMode = "pages";
  }
}
watch(
  () => JSON.stringify(currentView()),
  () => saveView(ui.member),
);
export const factory = shallowRef<FactoryState | null>(null);

/** The id of the item the member in front has open, whatever its list is. */
export const openItemId = (): string | null => {
  if (ui.member === "developer" && ui.viewMode === "board") return ui.activeTicket;
  if (ui.member === "analyst" && learningDetail.value) return learningDetail.value.id;
  return factory.value?.member.list === "conversations" ? ui.activeConversation : ui.activePage;
};
/** True while back or forward replays a step, so the replay does not push a new one. */
let restoring = false;
watch(
  () => [ui.member, openItemId()] as const,
  ([member, item]) => {
    if (!member) return;
    const params = new URLSearchParams(location.search);
    params.set("m", member);
    if (member === "developer" && ui.viewMode === "board") params.set("view", "board");
    else params.delete("view");
    if (item) params.set("open", item);
    else params.delete("open");
    params.delete("auth");
    const next = `${location.pathname}?${params}`;
    if (next === `${location.pathname}${location.search}`) return;
    // Each member switch and each item opened is a step in the browser's history, unless it's that history replaying.
    // A legacy link still needs its fragment until the first state frame has arrived.
    const fragment = /^#(?:learning-friction-|run-)/.test(location.hash) ? location.hash : "";
    if (restoring || fragment) history.replaceState(null, "", next + fragment);
    else history.pushState(null, "", next);
  },
);
// Back and forward (the browser's buttons, Cmd [ and Cmd ]) bring back the member and the item that step had open.
window.addEventListener("popstate", () => {
  // A fragment change also fires popstate. Let hashchange open the requested report or run.
  if (/^#(?:learning-friction-|run-)/.test(location.hash)) return;
  const params = new URLSearchParams(location.search);
  const member = params.get("m") || ui.member;
  const item = params.get("open");
  restoring = true;
  if (member !== ui.member) switchMember(member);
  if (cardOf(member)?.list === "conversations") {
    if (item) void openConversation(item.toUpperCase());
    else {
      ui.activeConversation = null;
      thread.value = null;
    }
  } else if (member === "developer" && params.get("view") === "board") {
    if (item) openTicket(item);
    else ui.activeTicket = null;
  } else if (member === "analyst" && item?.startsWith("learning-friction-")) void openLearning(item);
  else if (item) openPage(item);
  else ui.activePage = null;
  void nextTick(() => (restoring = false));
});

let model = new AgentModel();
export const agent = shallowRef<AgentViewState>({ ...model.state });
export const pages = reactive(new Map<string, Page>());
export const tickets = reactive(new Map<string, Ticket>());
/** Tool Summary: each summary by every tool call it covers. */
export const summaries = reactive(new Map<string, ToolSummary>());
function addSummary(summary: ToolSummary) {
  for (const id of summary.callIds) summaries.set(id, summary);
}
async function loadSummaries() {
  const list = await attempt(() => api.call<ToolSummary[]>("toolSummaries"));
  summaries.clear();
  for (const s of list ?? []) addSummary(s);
}

/** Water drop: how many times each panel has updated. A header ripples when its count goes up (Settings > Animations). */
export const pulses = reactive({ list: 0, page: 0, agent: 0 } as Record<Panel, number>);
/** The list's shape: folders and pages with their titles, places and order. */
const treeShape = (s: FactoryState) =>
  JSON.stringify([
    s.tickets.map((t) => [t.id, t.title, t.status, t.priority, t.position, t.gateStatus, t.localCommitStatus, t.planDone, t.planTotal, t.proofCount]),
    s.folders.map((f) => [f.id, f.title, f.parent, f.position]),
    s.pages.map((p) => [p.id, p.title, p.folder, p.position]),
  ]);
/** Messages in the conversation: every user turn and every finished reply with text. */
const spoken = (s: AgentViewState) =>
  s.items.filter((i) => i.kind === "user" || (i.kind === "assistant" && !i.streaming && i.blocks.some((b) => b.type === "text"))).length;
// The open page ripples when its html or title changes, not when another page opens.
watch(
  () => [ui.activePage, ui.activePage ? pages.get(ui.activePage)?.version : undefined, ui.activePage ? pages.get(ui.activePage)?.title : undefined] as const,
  ([id, version, title], [oldId, oldVersion, oldTitle]) => {
    if (ui.viewMode === "pages" && id && id === oldId && oldVersion !== undefined && (version !== oldVersion || title !== oldTitle)) pulses.page++;
  },
);
watch(
  () => [ui.activeTicket, ui.activeTicket ? tickets.get(ui.activeTicket)?.updatedAt : undefined] as const,
  ([id, updated], [oldId, oldUpdated]) => {
    if (ui.viewMode === "board" && id && id === oldId && oldUpdated !== undefined && updated !== oldUpdated) pulses.page++;
  },
);

// ------------------------------------------------------------------ toasts and errors

let toastId = 0;
export function toast(text: string, tone: Toast["tone"] = "info", ms = 3600) {
  const id = ++toastId;
  ui.toasts.push({ id, text, tone });
  if (ui.toasts.length > 4) ui.toasts.shift();
  setTimeout(() => {
    const i = ui.toasts.findIndex((t) => t.id === id);
    if (i >= 0) ui.toasts.splice(i, 1);
  }, ms);
}

/** Run an API call; on failure show the server's message and resolve undefined. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TsfError && error.status === 401) ui.connection = "locked";
    toast(error instanceof Error ? error.message : String(error), "bad", 6000);
    return undefined;
  }
}

// ------------------------------------------------------------------ theme

/** The active member's variant of the team theme (D4): the shell, its pages and its switcher card wear it. */
export const activeTheme = () => {
  const s = factory.value?.settings;
  const base = themeById(s?.theme, s?.customThemes ?? []);
  return s?.memberTheme ? memberTheme(base, s.memberTheme) : base;
};

watch(
  () => [factory.value?.settings.theme, factory.value?.settings.customThemes, factory.value?.settings.memberTheme] as const,
  () => {
    const theme = activeTheme();
    document.documentElement.setAttribute("style", themeCss(theme));
    document.documentElement.dataset.theme = theme.id;
  },
  { immediate: true, deep: true },
);

watch(
  () => ui.activePage,
  (id) => {
    localStorage.setItem("tsf.activePage", id ?? "");
    ui.updated = ui.updated.filter((p) => p !== id);
  },
);
watch(
  () => ui.activeConversation,
  (id) => localStorage.setItem("tsf.activeConversation", id ?? ""),
);
watch(
  () => [...ui.switcherOrder],
  (order) => localStorage.setItem("tsf.switcherOrder", JSON.stringify(order)),
);
watch(
  () => ({ ...ui.lastSeen }),
  (seen) => localStorage.setItem("tsf.lastSeen", JSON.stringify(seen)),
);
watch(
  () => ui.activeTicket,
  (id) => {
    localStorage.setItem("tsf.activeTicket", id ?? "");
    ui.updatedTickets = ui.updatedTickets.filter((t) => t !== id);
  },
);
watch(
  () => ui.viewMode,
  (mode) => ui.member === "developer" && localStorage.setItem("tsf.viewMode", mode),
);
watch(
  () => ui.boardView,
  (view) => localStorage.setItem("tsf.boardView", view),
);
// The last arrangement also stays as this browser's default for a member it has not seen yet.
watch(
  () => ({ ...ui.layout }),
  (layout) => localStorage.setItem("tsf.layout", JSON.stringify(layout)),
);

// ------------------------------------------------------------------ the stream

/** Every page in list order: folders first and depth first, then the pages at each level. */
export function pagesInOrder(state: FactoryState | null): string[] {
  if (!state) return [];
  const walk = (parent: string | null): string[] => [
    ...state.folders.filter((f) => f.parent === parent).flatMap((f) => walk(f.id)),
    ...state.pages.filter((p) => p.folder === parent).map((p) => p.id),
  ];
  return walk(null);
}


// Pages stores only a heading when the report exceeds its HTML limit. Fetch the
// full, already published content on first open, without navigating on a late reply.
watch(() => !learningDetail.value && ui.activePage && pages.get(ui.activePage), async page => {
  if (!page || !/^learning-friction-\d+$/.test(page.id) || !page.made?.jobRunId ||
      !page.html.includes(`data-learning="${page.id}">Открыть все эпизоды</button>`)) return;
  const full = await attempt(() => api.call<{ html: string }>("learningReport", { params: { id: page.id } }));
  if (full && pages.get(page.id) === page) page.html = full.html;
});

// A late report read must not undo a newer selection or a member switch.
let navigation = 0;
export async function openLearning(id: string, full = false) {
  if (ui.member !== "analyst" && cardOf("analyst")) switchMember("analyst");
  const current = ++navigation;
  const target = api;
  if (/^run-\d+$/.test(id)) return openJobRun(Number(id.slice(4)));
  if (!/^learning-friction-(?:summary|archive-\d+|\d+(?:-archived|-[eg]-[a-f0-9]{20})?)$/.test(id)) return;
  if (id === LEARNING_SUMMARY) id = "learning-friction-archive-0";
  ui.settings.open = false;
  if (!full && factory.value?.pages.some(p => p.id === id)) {
    openPage(id);
    return;
  }
  const detail = await attempt(() => api.call<Pick<Page, "title" | "html" | "id">>("learningReport", { params: { id } }));
  if (detail && target === api && current === navigation) {
    openPage(id.split(/-[eg]-|-archived$/)[0]);
    learningDetail.value = detail;
  }
}

type ReportPage = Pick<Page, "id" | "html">;
const learningId = (id: string) => /^learning-friction-(\d+)(?:-archived|-[eg]-[a-f0-9]{20})?$/.exec(id)?.[1];

const pendingGroups = new Set<string>();

export async function groupAction(page: ReportPage, text: string) {
  const target = api;
  const id = learningId(page.id);
  const [action, group, choice, run] = text.split("/");
  if (!id || !/^[a-f0-9]{20}$/.test(group)) return;
  const key = "group:" + id + ":" + choice;
  if (action === "past") {
    const existing = factory.value?.tickets.find(t => t.episodeKey === key);
    if (existing) return openTicket(existing.id);
    return toast("Тикет удалён.", "warn");
  }
  if (!["create", "bind", "archive", "restore"].includes(action)) return;
  const pending = id + "/" + group;
  if (pendingGroups.has(pending)) return;
  pendingGroups.add(pending);
  try {
    // Only an unmodified, factory-generated report may change a group or queue work.
    const stored = await attempt(() => api.call<{ html: string }>("learningReport", { params: { id: page.id } }));
    if (!stored || api !== target) return;
    if (stored.html !== page.html || !stored.html.includes(`data-group="${group}"`))
      return toast("Открой обновлённый отчёт.", "warn");
    const body = { group, run: Number(run) };
    if (action === "archive" || action === "restore") {
      const archived = action === "archive";
      const saved = await attempt(() => api.call("learningGroupArchive", { params: { id }, body: { ...body, archived } }));
      if (!saved) return;
      toast(archived ? "Группа в архиве" : "Группа возвращена в отчёт", "ok");
      // The main page updates via the stream. Deep links and archived pages use their own HTML.
      if (ui.viewMode === "pages" && learningDetail.value?.id === page.id)
        await openLearning("learning-friction-" + id + (archived ? "" : "-archived"), true);
      return;
    }
    if (action === "bind") {
      const saved = await attempt(() => api.call("learningBind", { params: { id }, body: { ...body, choice } }));
      if (saved) await openLearning("learning-friction-" + id + "-g-" + group);
      return;
    }
    if (factory.value?.tickets.some(t => t.episodeKey === key)) return;
    const ticket = await attempt(() => api.call<Ticket>("learningTicket", { params: { id }, body }));
    if (ticket) {
      cacheTicket(ticket);
      toast(ticket.status === "queue" ? "Тикет добавлен в очередь" : "У группы уже есть тикет", "ok");
    }
  } finally {
    pendingGroups.delete(pending);
  }
}

let initialReport = savedMember === "analyst" && linked?.startsWith("learning-friction-") &&
  !/^learning-friction-\d+$/.test(linked) ? linked : undefined;
function linkedReport() {
  if (initialReport && !location.hash && ui.member === "analyst" && ui.activePage === initialReport) {
    const id = initialReport;
    initialReport = undefined;
    void openLearning(id);
    return;
  }
  if (!location.hash.startsWith("#learning-friction-") && !/^#run-\d+$/.test(location.hash)) return;
  initialReport = undefined;
  void openLearning(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
}
window.addEventListener("hashchange", linkedReport);

async function syncPages(state: FactoryState) {
  const target = api;
  const ids = new Set(state.pages.map((p) => p.id));
  for (const id of [...pages.keys()]) if (!ids.has(id)) pages.delete(id);
  for (const meta of state.pages) {
    const have = pages.get(meta.id);
    if (have && have.version >= meta.version) {
      if (have.title !== meta.title || have.folder !== meta.folder) pages.set(meta.id, { ...have, ...meta });
      continue;
    }
    const page = await attempt(() => api.call<Page>("pageGet", { params: { id: meta.id } }));
    if (api !== target) return;
    if (page) pages.set(page.id, page);
  }
  linkedReport();
  // Nothing opens on its own: the center starts on its empty state. A deleted open page hands over to the first one.
  if (ui.activePage && !ids.has(ui.activePage) && !learningDetail.value) ui.activePage = pagesInOrder(state)[0] ?? null;
}

/** Tickets in visual board order across columns, for digit keys 1 to 9. */
export function ticketsInOrder(state: FactoryState | null): string[] {
  if (!state) return [];
  return TICKET_STATUSES.flatMap((status) => state.tickets.filter((t) => t.status === status).map((t) => t.id));
}

async function syncTickets(state: FactoryState) {
  if (state.member.list !== "kanban") return;
  const ids = new Set(state.tickets.map((t) => t.id));
  for (const id of [...tickets.keys()]) if (!ids.has(id)) tickets.delete(id);
  if (ui.activeTicket && !ids.has(ui.activeTicket)) ui.activeTicket = ticketsInOrder(state)[0] ?? null;
  if (ui.activeTicket) {
    const meta = state.tickets.find((t) => t.id === ui.activeTicket);
    const have = tickets.get(ui.activeTicket);
    if (meta && (!have || have.updatedAt < meta.updatedAt)) {
      const full = await attempt(() => api.call<Ticket>("ticketGet", { params: { id: meta.id } }));
      if (full && ui.member === "developer") tickets.set(full.id, full);
    }
  }
}

/** Open a folder and every folder above it in the list. */
function openFolder(id: string | null | undefined) {
  while (id) {
    if (!ui.openFolders.includes(id)) ui.openFolders.push(id);
    id = factory.value?.folders.find((f) => f.id === id)?.parent;
  }
}

/** Ask before something that cannot be undone, in the factory's own dialog. Resolves true when confirmed. */
export function ask(question: Ask): Promise<boolean> {
  ui.ask?.resolve(false);
  return new Promise((resolve) => (ui.ask = { ...question, resolve }));
}

/** The New folder nav item: open the list and start naming a folder there. */
export function requestNewFolder() {
  ui.viewMode = "pages";
  ui.layout.list = true;
  ui.newFolder++;
}

/** The New ticket nav item: switch to Board, open the list and open the inline ticket form. */
export function requestNewTicket() {
  ui.viewMode = "board";
  ui.layout.list = true;
  ui.newTicket++;
}

export function setViewMode(mode: "board" | "pages") {
  ui.viewMode = mode;
}

export function toggleBoardView() {
  ui.boardView = ui.boardView === "list" ? "columns" : "list";
}

/** Unfocus: close the open ticket or page. */
export function closePage() {
  navigation++;
  initialReport = undefined;
  learningDetail.value = undefined;
  if (factory.value?.member.list === "conversations") {
    ui.activeConversation = null;
    thread.value = null;
  } else if (ui.viewMode === "board") ui.activeTicket = null;
  else ui.activePage = null;
}

/** Show a ticket in the center in Board mode. */
export function openTicket(id: string) {
  if (ui.member !== "developer" && cardOf("developer")) switchMember("developer");
  ui.viewMode = "board";
  ui.activeTicket = id;
  ui.layout.page = true;
  const meta = factory.value?.tickets.find((t) => t.id === id);
  const have = tickets.get(id);
  if (!have || (meta && have.updatedAt < meta.updatedAt)) {
    void attempt(() => api.call<Ticket>("ticketGet", { params: { id } })).then((full) => {
      if (full && ui.member === "developer") tickets.set(full.id, full);
    });
  }
}

/** Show a page in the center, with its folders open in the list. */
export function openPage(id: string) {
  navigation++;
  initialReport = undefined;
  learningDetail.value = undefined;
  ui.viewMode = "pages";
  ui.activePage = id;
  ui.layout.page = true;
  openFolder(factory.value?.pages.find((p) => p.id === id)?.folder);
}

function command(c: UiCommand) {
  if (c.action === "member") return switchMember(c.id);
  if (c.action === "focus") {
    if (factory.value?.member.list === "conversations" && /^C-\d+$/i.test(c.id)) return void openConversation(c.id.toUpperCase());
    // The full ticket frame can arrive before the coalesced board state when a tool focuses a new request.
    const ticket = tickets.get(c.id) ?? factory.value?.tickets.find(t => t.id === c.id);
    if (ticket) {
      // The board worker focuses tickets as it picks them up and asks questions.
      // Keep reading the report while the linked ticket changes state.
      const report = learningId(learningDetail.value?.id ?? ui.activePage ?? "");
      if (ui.viewMode === "pages" && report && ticket.episodeKey?.startsWith("group:" + report + ":")) return;
      openTicket(c.id);
    } else if (factory.value?.folders.some((f) => f.id === c.id)) {
      ui.viewMode = "pages";
      openFolder(c.id);
      ui.layout.list = true;
    } else {
      openPage(c.id);
    }
  } else if (c.action === "mode") setViewMode(c.mode);
  else if (c.action === "unfocus") closePage();
  else if (c.action === "layout") showPanels(c.panels);
  else if (c.action === "toast") toast(c.text, c.tone ?? "info");
  else if (c.action === "settings") openSettings((c.tab as SettingsTab) ?? "agent");
}

function apply(frame: Frame) {
  if (frame.type === "hello") {
    if (model.conversationId !== frame.conversationId) {
      model.clear();
      model.conversationId = frame.conversationId;
    }
    void loadSummaries();
  } else if (frame.type === "agent.snapshot" || frame.type === "agent.batch") {
    const before = spoken(agent.value);
    if (model.apply(frame)) agent.value = { ...model.state };
    if (frame.type === "agent.batch" && spoken(agent.value) > before) pulses.agent++;
  } else if (frame.type === "state") {
    if (factory.value && treeShape(factory.value) !== treeShape(frame.state)) pulses.list++;
    factory.value = frame.state;
    void syncPages(frame.state);
    void syncTickets(frame.state);
    if (frame.state.member.list !== "kanban") ui.viewMode = "pages";
  } else if (frame.type === "page") {
    pages.set(frame.page.id, frame.page);
    if (frame.page.id !== ui.activePage && !ui.updated.includes(frame.page.id)) ui.updated.push(frame.page.id);
  } else if (frame.type === "page.deleted") {
    pages.delete(frame.id);
  } else if (frame.type === "ticket") {
    tickets.set(frame.ticket.id, frame.ticket);
    if ((ui.viewMode !== "board" || frame.ticket.id !== ui.activeTicket) && !ui.updatedTickets.includes(frame.ticket.id)) {
      ui.updatedTickets.push(frame.ticket.id);
    }
  } else if (frame.type === "ticket.deleted") {
    tickets.delete(frame.id);
    if (ui.activeTicket === frame.id) ui.activeTicket = null;
  } else if (frame.type === "toolSummary") {
    addSummary(frame.summary);
  } else if (frame.type === "ui") command(frame.command);
}

let controller: AbortController | undefined;

export async function connect(): Promise<void> {
  controller?.abort();
  const mine = new AbortController();
  controller = mine;
  let delay = 500;
  while (!mine.signal.aborted) {
    ui.connection = ui.connection === "live" ? "offline" : ui.connection === "locked" ? "connecting" : ui.connection;
    try {
      for await (const frame of api.stream(mine.signal)) {
        // A frame from the member we just switched away from never paints over the new one.
        if (mine.signal.aborted) return;
        if (ui.connection !== "live") ui.connection = "live";
        delay = 500;
        apply(frame);
      }
    } catch (error) {
      if (mine.signal.aborted) return;
      if (error instanceof TsfError && error.status === 401) {
        ui.connection = "locked";
        return;
      }
    }
    ui.connection = "offline";
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 8000);
  }
}

export async function login(token: string): Promise<boolean> {
  const res = await fetch("/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  if (!res.ok) return false;
  void connect();
  void connectTeam();
  return true;
}

// ------------------------------------------------------------------ the team (Level 3)

/** The team: its settings and every member's card, from the team stream. */
export const team = shallowRef<TeamState | null>(null);
/** Every conversation, newest activity first. */
export const conversations = shallowRef<Conversation[]>([]);
/** The open conversation with its messages. */
export const thread = shallowRef<ConversationDetail | null>(null);

/** A member's card, by id. */
export const cardOf = (id: string | undefined): MemberCard | undefined => team.value?.members.find((m) => m.id === id);
/** "Lead", "Support", or "Engineer". */
export const roleOf = (id: string): string => (id === "engineer" ? team.value?.settings.engineerName?.trim() || "You" : (cardOf(id)?.role ?? id));

/** Your name on the team (Settings > Collaboration). Empty shows you as You. */
export async function setEngineerName(name: string) {
  const next = await attempt(() => teamApi.call<TeamState>("teamPatch", { body: { engineerName: name } }));
  if (!next) return;
  team.value = next;
  toast(next.settings.engineerName ? `The team knows you as ${next.settings.engineerName}` : "The team shows you as You", "ok");
}

/** Your two colors when you are @mentioned and when a decision waits on you. */
export async function setEngineerColors(colors: { primary: string; secondary: string }) {
  const next = await attempt(() => teamApi.call<TeamState>("teamPatch", { body: { engineerColors: colors } }));
  if (!next) return;
  team.value = next;
  toast("Your colors are saved", "ok");
}
/** A member's accent, for its role chips. The engineer wears the team's text color. */
export const accentOf = (id: string): string | undefined => cardOf(id)?.theme.accent;

/** Something changed on a member's list, transcript or status since the engineer last had it in front. */
export const unread = (card: MemberCard): boolean => card.id !== ui.member && card.activityAt > (ui.lastSeen[card.id] ?? card.activityAt);

interface MemberFrame {
  state: FactoryState | null;
  model: AgentModel;
  pages: Map<string, Page>;
  summaries: Map<string, ToolSummary>;
  activePage: string | null;
}
/** The last frame of each member the engineer had in front: a switch paints at once, then the stream catches up. */
const memberFrames = new Map<string, MemberFrame>();

/** Bring a member to the front: its stream, its state, its theme. The switcher, the member chip, tsf_ui member and
 * tsf ui member all end here. */
export function switchMember(id: string) {
  const card = cardOf(id);
  if (!card) return void toast(`No member ${id} on this team`, "bad");
  if (id === ui.member && api.baseUrl === memberBase(id)) return;
  if (ui.member) {
    memberFrames.set(ui.member, { state: factory.value, model, pages: new Map(pages), summaries: new Map(summaries), activePage: ui.activePage });
    saveView(ui.member);
  }
  const saved = memberFrames.get(id);
  navigation++;
  initialReport = undefined;
  ui.member = id;
  learningDetail.value = undefined;
  ui.viewMode = id === "developer" && localStorage.getItem("tsf.viewMode") !== "pages" ? "board" : "pages";
  localStorage.setItem("tsf.member", id);
  // Its own arrangement: panels, widths, what was open.
  // A member not seen in this browser yet starts from the default arrangement.
  applyView(readView(id));
  ui.lastSeen[id] = Math.max(ui.lastSeen[id] ?? 0, card.activityAt);
  api = new TsfClient(memberBase(id));
  model = saved?.model ?? new AgentModel();
  agent.value = { ...model.state };
  factory.value = saved?.state ?? null;
  pages.clear();
  for (const [k, v] of saved?.pages ?? []) pages.set(k, v);
  summaries.clear();
  for (const [k, v] of saved?.summaries ?? []) summaries.set(k, v);
  ui.updated = [];
  ui.switched++;
  void connect();
  if (card.list === "conversations" && ui.activeConversation) void openConversation(ui.activeConversation, true);
}

let teamController: AbortController | undefined;

/** The always-on team stream: cards, conversations, and tsf_ui member from any agent. */
export async function connectTeam(): Promise<void> {
  teamController?.abort();
  const mine = new AbortController();
  teamController = mine;
  let delay = 500;
  while (!mine.signal.aborted) {
    try {
      for await (const frame of teamApi.teamStream(mine.signal)) {
        delay = 500;
        applyTeam(frame);
      }
    } catch (error) {
      if (mine.signal.aborted) return;
      if (error instanceof TsfError && error.status === 401) return;
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 8000);
  }
}

function applyTeam(frame: TeamFrame) {
  if (frame.type === "hello") return void loadConversations();
  if (frame.type === "team") {
    team.value = frame.team;
    const ids = frame.team.members.map((m) => m.id);
    // The member in front: this browser's last one while it's still on the team, else the Lead.
    if (!ids.includes(ui.member)) {
      if (ui.member) switchMember(frame.team.lead);
      else {
        ui.member = frame.team.lead;
        const view = readView(frame.team.lead);
        if (view) applyView({ ...view, ...(linked ? (/^C-\d+$/i.test(linked) ? { activeConversation: linked.toUpperCase() } : { activePage: linked }) : {}) });
      }
    }
    // A member seen for the first time starts read; the one in front stays read.
    for (const m of frame.team.members) if (ui.lastSeen[m.id] === undefined || m.id === ui.member) ui.lastSeen[m.id] = Math.max(ui.lastSeen[m.id] ?? 0, m.activityAt);
    // The switcher's stack is the team in its own order, the Lead first, turned so the card that was in front stays in
    // front. A member hired later takes the place its number says, never the end of a turned stack.
    const order = [frame.team.lead, ...ids.filter((id) => id !== frame.team.lead)].filter((id) => ids.includes(id));
    const front = ui.switcherOrder.find((id) => order.includes(id));
    const at = front ? order.indexOf(front) : 0;
    ui.switcherOrder = [...order.slice(at), ...order.slice(0, at)];
  } else if (frame.type === "conversation") {
    // The Lead's list holds what's not archived; Settings > Team > Conversations reads every one.
    const rest = conversations.value.filter((c) => c.id !== frame.conversation.id);
    conversations.value = (frame.conversation.archivedAt ? rest : [frame.conversation, ...rest]).sort((a, b) => b.updatedAt - a.updatedAt);
    const open = thread.value;
    // Archiving the conversation in the center takes it out of the center too. One opened while archived stays.
    if (frame.conversation.archivedAt && ui.activeConversation === frame.conversation.id && !open?.archivedAt) {
      ui.activeConversation = null;
      thread.value = null;
    } else if (open && open.id === frame.conversation.id) {
      const known = frame.message && open.messages.some((m) => m.id === frame.message!.id);
      const messages = !frame.message ? open.messages : known ? open.messages.map((m) => (m.id === frame.message!.id ? frame.message! : m)) : [...open.messages, frame.message];
      thread.value = { ...open, ...frame.conversation, messages, earlier: open.earlier };
    }
    if (frame.message && !frame.message.undelivered) pulses.list++;
  } else if (frame.type === "ui") command(frame.command);
}

export async function loadConversations() {
  const list = await attempt(() => teamApi.call<Conversation[]>("conversationList", { query: { limit: 200 } }));
  if (!list) return;
  conversations.value = list;
  // The open conversation, read again: after a restart or a reset it may be gone, archived, or another thread under the
  // same id. One that's gone or archived since leaves the center empty.
  if (ui.activeConversation) void openConversation(ui.activeConversation, !list.some((c) => c.id === ui.activeConversation));
}

/** Show a conversation in the center, with its newest messages. A restored view skips one archived since. */
export async function openConversation(id: string, restored = false) {
  ui.activeConversation = id;
  ui.layout.page = true;
  // A restored view reads quietly: a conversation that is gone just closes, with no error to show.
  const read = () => teamApi.call<ConversationDetail>("conversationGet", { params: { id }, query: { limit: 100 } });
  const detail = restored ? await read().catch(() => undefined) : await attempt(read);
  if (ui.activeConversation !== id) return;
  if (!detail || (restored && detail.archivedAt && thread.value?.id !== id)) {
    ui.activeConversation = null;
    thread.value = null;
  } else thread.value = detail;
}

/** The engineer posts in a conversation: to everyone in it, or to the members picked. */
export const postMessage = (id: string, text: string, to?: string[]) =>
  attempt(() => teamApi.call<{ message: { id: string } }>("conversationPost", { params: { id }, body: { text, to: to?.length ? to : undefined, requestId: newRequestId() } }));
export const renameConversation = (id: string, title: string) => attempt(() => teamApi.call<Conversation>("conversationUpdate", { params: { id }, body: { title } }));
export const closeConversation = (id: string, summary: string) =>
  attempt(() => teamApi.call<Conversation>("conversationUpdate", { params: { id }, body: { status: "done", summary } }));
export const reopenConversation = (id: string) => attempt(() => teamApi.call<Conversation>("conversationUpdate", { params: { id }, body: { status: "open" } }));
/** The engineer answers a decision card: the answer goes back to whoever asked. */
export const decide = (conversationId: string, messageId: string, reply: DecisionReply) =>
  attempt(() => teamApi.call<{ message: TeamMessage; answer: TeamMessage }>("conversationDecide", { params: { id: conversationId, mid: messageId }, body: reply }));
/** Take a conversation out of the Lead's list, or bring it back. */
export const archiveConversation = (id: string, archived: boolean) =>
  attempt(() => teamApi.call<Conversation>("conversationUpdate", { params: { id }, body: { archived } }));
/** Every conversation, archived ones too, or only those: Settings > Team > Conversations. */
export const listConversations = (archived: "include" | "only") => attempt(() => teamApi.call<Conversation[]>("conversationList", { query: { archived, limit: 200 } }));
export const getConversationPrompt = () => attempt(() => teamApi.call<{ path: string; template: string }>("conversationPromptGet"));
export const setConversationPrompt = (template: string) =>
  attempt(() => teamApi.call<{ path: string; template: string }>("conversationPromptSet", { body: { template } }));

/** Settings > Team: bring the Lead to the front, then open the tab. */
export function openLeadSettings(tab: "conversations" | "conversationPrompt" | "collaboration") {
  const lead = team.value?.lead;
  if (lead && ui.member !== lead) switchMember(lead);
  openSettings(tab);
}

/** Open a conversation on the Lead, from wherever you're. */
export function showConversation(id: string) {
  const lead = team.value?.lead;
  if (lead && ui.member !== lead) switchMember(lead);
  ui.settings.open = false;
  void openConversation(id);
}

/** A ref in a message: switch to its member, then open the item in its list. */
export function openRef(ref: TeamRef) {
  switchMember(ref.member);
  const open = () => {
    if (ref.member === "developer" && factory.value?.tickets.some(t => t.id === ref.item)) return openTicket(ref.item);
    if (ref.member === "analyst" && ref.item.startsWith("learning-friction-")) return void openLearning(ref.item);
    openItem(ref.item);
  };
  // The member's state arrives on its stream; open the item once it has.
  if (factory.value?.member.id === ref.member) return open();
  const stop = watch(
    () => factory.value?.member.id,
    (id) => {
      if (id !== ref.member) return;
      stop();
      open();
    },
  );
}

/** The active list's items in order, for keys 1 to 9. */
export function listItems(): string[] {
  if (factory.value?.member.list === "kanban" && ui.viewMode === "board") return ticketsInOrder(factory.value);
  if (factory.value?.member.list === "conversations") return conversations.value.filter((c) => ui.conversationFilter === "all" || c.status === ui.conversationFilter).map((c) => c.id);
  return pagesInOrder(factory.value);
}

/** Open an item of the active list in the center. */
export function openItem(id: string) {
  if (factory.value?.member.list === "kanban" && ui.viewMode === "board") return openTicket(id);
  if (factory.value?.member.list === "conversations") return void openConversation(id);
  openPage(id);
}

export function openSwitcher() {
  ui.switcher = true;
}

// ------------------------------------------------------------------ actions

export function openSettings(tab: SettingsTab = ui.settings.tab) {
  if (tab === "kanban" && cardOf("developer")) switchMember("developer");
  ui.settings.tab = tab;
  ui.settings.open = true;
}

/** Show exactly these panels. With none, the agent shows. */
export function showPanels(panels: Panel[]) {
  for (const panel of ["list", "page", "agent"] as const) ui.layout[panel] = panels.includes(panel);
  if (!ui.layout.list && !ui.layout.page && !ui.layout.agent) ui.layout.agent = true;
}

/** `[`, `\` and `]`: open or close the list, the page or the agent. */
export function togglePanel(panel: Panel) {
  ui.layout[panel] = !ui.layout[panel];
  if (!ui.layout.list && !ui.layout.page && !ui.layout.agent) ui.layout[panel] = true;
}

export const send = (content: string, mode?: WhenBusy, pageId?: string, images?: string[], pageTitle?: string) =>
  attempt(() => api.call("send", { body: { content, mode, pageId, pageTitle, images, requestId: newRequestId() } }));

/** Save an image dropped on the message box on the server, ready to attach to the next message. */
export async function uploadImage(file: File): Promise<UploadResult | undefined> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return attempt(() => api.call<UploadResult>("upload", { body: { data } }));
}

export const abort = () => attempt(() => api.call("abort"));
export const compact = () => attempt(() => api.call<{ taskId: number }>("compact", { body: {} }));
export const resetContext = () => attempt(() => api.call("reset"));

export const patchSettings = (patch: SettingsPatch) => attempt(() => api.call("settingsPatch", { body: patch }));
// A provider form may span several requests. Keep them on the same member even if the team switches views.
export function providerActions(client = api) {
  const patchSettings = (patch: SettingsPatch) => attempt(() => client.call("settingsPatch", { body: patch }));
  const startAuthLogin = (provider: ModelProvider, method: AuthLoginMethod = "browser") =>
    attempt(() => client.call<AuthLoginState>("authLogin", { params: { provider }, body: { method }, timeoutMs: 30_000 }));
  const submitAuthCode = (provider: ModelProvider, code: string) =>
    attempt(() => client.call<AuthLoginState>("authCode", { params: { provider }, body: { code } }));
  const cancelAuthLogin = (provider: ModelProvider) =>
    attempt(() => client.call("authCancel", { params: { provider } }));
  const refreshProviderModels = (provider: ModelProvider) =>
    attempt(() => client.call<AuthState>("authRefresh", { params: { provider }, timeoutMs: 30_000 }));
  const logoutProvider = (provider: ModelProvider) =>
    attempt(() => client.call<AuthState>("authLogout", { params: { provider } }));
  /** One tiny chat through an API-key provider with its real key: proves the key and the chat route work together. */
  const testProvider = (provider: ModelProvider) =>
    attempt(() => client.call<ProviderTestResult>("authTest", { params: { provider }, timeoutMs: 60_000 }));
  /** Save an API key in .data/members/<id>/auth.json (never settings.json). Response never echoes the key. */
  const setProviderKey = (provider: ModelProvider, key: string) =>
    attempt(() => client.call<AuthState>("authKeySet", { params: { provider }, body: { key } }));
  /** Remove a stored API key from .data/members/<id>/auth.json. */
  const deleteProviderKey = (provider: ModelProvider) =>
    attempt(() => client.call<AuthState>("authKeyDelete", { params: { provider } }));
  return { patchSettings, startAuthLogin, submitAuthCode, cancelAuthLogin, refreshProviderModels, logoutProvider, testProvider, setProviderKey, deleteProviderKey };
}
export const setTool = (name: string, enabled: boolean) => attempt(() => api.call("toolSet", { params: { name }, body: { enabled } }));
export const setExtension = (name: string, enabled: boolean) =>
  attempt(() => api.call("extensionSet", { params: { name }, body: { enabled } }));

export const createCron = (job: Omit<CronJob, "id" | "prompt"> & { id?: string; prompt?: string; allowExternal?: boolean }) => attempt(() => api.call<CronJob>("cronCreate", { body: job }));
export const updateCron = (id: string, change: Partial<CronJob> & { allowExternal?: boolean }) => attempt(() => api.call<CronJob>("cronUpdate", { params: { id }, body: change }));
export const deleteCron = (id: string) => attempt(() => api.call("cronDelete", { params: { id } }));
export const runCron = (id: string) => attempt(() => api.call("cronRun", { params: { id } }));

export const renamePage = (id: string, title: string) => attempt(() => api.call("pageUpdate", { params: { id }, body: { title } }));
export const movePage = (id: string, folder: string | null) => attempt(() => api.call("pageUpdate", { params: { id }, body: { folder } }));
export const deletePage = (id: string) => attempt(() => api.call("pageDelete", { params: { id } }));
export const createFolder = (title: string) => attempt(() => api.call("folderCreate", { body: { title } }));
export const renameFolder = (id: string, title: string) => attempt(() => api.call("folderUpdate", { params: { id }, body: { title } }));
export const moveFolder = (id: string, parent: string | null) => attempt(() => api.call("folderUpdate", { params: { id }, body: { parent } }));
export const deleteFolder = (id: string) => attempt(() => api.call("folderDelete", { params: { id } }));

export const createSnippet = (snippet: { title: string; text: string; enabled: boolean }) =>
  attempt(() => api.call<Snippet>("snippetCreate", { body: snippet }));
export const updateSnippet = (id: string, change: Partial<Snippet>) => attempt(() => api.call<Snippet>("snippetUpdate", { params: { id }, body: change }));
export const deleteSnippet = (id: string) => attempt(() => api.call("snippetDelete", { params: { id } }));

export const createTheme = (theme: Partial<CustomTheme> & { name: string; apply?: boolean }) =>
  attempt(() => api.call<CustomTheme>("themeCreate", { body: theme }));
export const updateTheme = (id: string, change: Partial<CustomTheme>) => attempt(() => api.call<CustomTheme>("themeUpdate", { params: { id }, body: change }));
export const deleteTheme = (id: string) => attempt(() => api.call("themeDelete", { params: { id } }));

export const getPrompt = () => attempt(() => api.call<PromptInfo>("promptGet"));
export const setPrompt = (template: string) => attempt(() => api.call<PromptInfo>("promptSet", { body: { template } }));

export const runSubagent = (spec: SubagentSpec) => attempt(() => api.call<SubagentInfo>("subagentRun", { body: { ...spec, requestId: newRequestId() } }));
export const stopSubagent = (id: string) => attempt(() => api.call<SubagentInfo>("subagentStop", { params: { id } }));
export const getSubagent = (id: string) => attempt(() => api.call<SubagentInfo & { budget: string; items: TranscriptItem[] }>("subagentGet", { params: { id } }));

export const runJob = (id: string, input?: Record<string, unknown>) => attempt(() => api.call<JobRunInfo>("jobRun", { params: { id }, body: { input, requestId: newRequestId() } }));
export const getJobRun = (id: number) => attempt(() => api.call<JobRunInfo>("jobRunGet", { params: { id } }));
export async function learningDecision(id: string, runId: number, approved: boolean) {
  const ticket = await attempt(() => api.call<Ticket>("learningDecision", { params: { id }, body: { runId, approved } }));
  if (ticket) cacheTicket(ticket);
  return ticket;
}
export const stopJobRun = (id: number) => attempt(() => api.call<JobRunInfo>("jobRunStop", { params: { id } }));
export const getJobRuns = (job?: string, limit = 30) => attempt(() => api.call<JobRunInfo[]>("jobRuns", { query: { job, limit } }));

export const createPreference = (p: { text: string; weight: number; load?: PreferenceLoad; condition?: string }) =>
  attempt(() => api.call<Preference>("preferenceCreate", { body: p }));
export const updatePreference = (id: string, change: { text?: string; weight?: number; load?: PreferenceLoad; condition?: string }) =>
  attempt(() => api.call<Preference>("preferenceUpdate", { params: { id }, body: change }));
export const deletePreference = (id: string) => attempt(() => api.call("preferenceDelete", { params: { id } }));
export const loadPreferences = () => attempt(() => api.call<{ eager: number; lazy: number }>("preferenceLoad"));
export const ratePage = (pageId: string, text: string, weight: number, pageTitle?: string) =>
  attempt(() => api.call("preferenceRate", { body: { pageId, pageTitle, text, weight } }));

export const getTraces = (query: TracesQuery) =>
  attempt(() => api.call<TracesPage>("traces", { query: query as Record<string, string | number | undefined> }));
export const getTrace = (id: number) => attempt(() => api.call<TraceDetail>("trace", { params: { id } }));

/** Open Settings > Jobs on one run: a page's header links the job run that wrote it. */
export function openJobRun(id: number) {
  ui.focusJobRun = id;
  openSettings("jobs");
}

// ------------------------------------------------------------------ kanban & deploy

function cacheTicket(t: Ticket) {
  tickets.set(t.id, t);
  if (factory.value) {
    const meta = {
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      position: t.position,
      planDone: t.planDone,
      planTotal: t.planTotal,
      proofCount: t.proofCount,
      ...(t.branch ? { branch: t.branch } : {}),
      ...(t.episodeKey ? { episodeKey: t.episodeKey } : {}),
      ...(t.learningRunId ? { learningRunId: t.learningRunId } : {}),
      ...(t.gateStatus ? { gateStatus: t.gateStatus } : {}),
      ...(t.gateKind ? { gateKind: t.gateKind } : {}),
      ...(t.localCommitStatus ? { localCommitStatus: t.localCommitStatus } : {}),
      ...(t.mergedCommit ? { mergedCommit: t.mergedCommit } : {}),
      ...(t.deployedCommit ? { deployedCommit: t.deployedCommit } : {}),
      ...(t.hasDeployError ? { hasDeployError: true } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
    const idx = factory.value.tickets.findIndex((x) => x.id === t.id);
    const next = idx >= 0 ? factory.value.tickets.map((x, i) => (i === idx ? meta : x)) : [...factory.value.tickets, meta];
    factory.value = { ...factory.value, tickets: next };
  }
}

export const createTicket = (input: { title: string; description?: string; status?: TicketStatus; priority?: TicketPriority; plan?: { text: string; done?: boolean }[] }) =>
  attempt(() => api.call<Ticket>("ticketCreate", { body: input })).then((t) => {
    if (t) {
      cacheTicket(t);
      openTicket(t.id);
    }
    return t;
  });

export const updateTicket = (
  id: string,
  change: { title?: string; description?: string; status?: TicketStatus; priority?: TicketPriority; position?: number; plan?: TicketSubtask[] },
) =>
  attempt(() => api.call<Ticket>("ticketUpdate", { params: { id }, body: change })).then((t) => {
    if (t) cacheTicket(t);
    return t;
  });

export const deleteTicket = (id: string) =>
  attempt(() => api.call("ticketDelete", { params: { id } })).then((ok) => {
    if (ok) {
      tickets.delete(id);
      if (factory.value) factory.value = { ...factory.value, tickets: factory.value.tickets.filter((x) => x.id !== id) };
      if (ui.activeTicket === id) ui.activeTicket = null;
    }
    return ok;
  });

export const addTicketNote = (id: string, text: string) =>
  attempt(() => api.call<Ticket>("ticketNote", { params: { id }, body: { text } })).then((t) => {
    if (t) cacheTicket(t);
    return t;
  });

export async function uploadTicketProof(id: string, file: File, caption = ""): Promise<Ticket | undefined> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return attempt(() => api.call<Ticket>("ticketProof", { params: { id }, body: { data, caption } })).then((t) => {
    if (t) cacheTicket(t);
    return t;
  });
}

export const deleteTicketProof = (id: string, proofId: string) =>
  attempt(() => api.call<Ticket>("ticketProofDelete", { params: { id, proofId } })).then((t) => {
    if (t) cacheTicket(t);
    return t;
  });

export const answerTicketGate = (
  id: string,
  decision: GateDecision,
  note?: string,
  answers?: TicketQuestionAnswer[],
) =>
  attempt(() =>
    api.call<{ ticket: Ticket }>("ticketAnswer", {
      params: { id },
      body: { decision, ...(note ? { note } : {}), ...(answers ? { answers } : {}) },
    }),
  ).then((res) => {
    if (res?.ticket) cacheTicket(res.ticket);
    return res;
  });

export const mergeDeployTicket = (id: string) =>
  attempt(() =>
    api.call<{ status: string; message: string; deployedTicketIds: string[] }>("ticketMerge", {
      params: { id },
      timeoutMs: 600_000,
    }),
  );

export const localCommitDiff = (id: string, key: string) =>
  attempt(() => api.call<{ diff: string }>("ticketLocalDiff", { params: { id, key } }));

export const answerCommand = (id: string, key: string, decision: CommandDecision) =>
  attempt(() => api.call<{ ok: boolean }>("ticketCommand", { params: { id, key }, body: { decision } }));

export const answerLocalCommit = (id: string, key: string, decision: LocalCommitDecision) =>
  attempt(() => api.call<{ status: string; message: string }>("ticketLocalCommit", {
    params: { id, key }, body: { decision }, timeoutMs: 600_000,
  }));

export const probeDeployTarget = () =>
  attempt(() => api.call<DeployTargetStatus>("deployStatus", { query: { probe: "1" }, timeoutMs: 15_000 }));

export const triggerDeployPending = (forceRebuild = false) =>
  attempt(() =>
    api.call<{ status: string; message: string; deployedTicketIds: string[] }>("deployRun", {
      body: { forceRebuild },
      timeoutMs: 600_000,
    }),
  );
