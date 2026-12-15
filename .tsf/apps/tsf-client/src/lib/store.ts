// The client's one store: the stream connection, factory state, the agent transcript, page html, layout and toasts.
// Every action goes through the same HTTP API the CLI and the agent's tools use.
import { reactive, shallowRef, watch } from "vue";
import {
  LEARNING_SUMMARY,
  AgentModel,
  TsfClient,
  TsfError,
  newRequestId,
  themeById,
  themeCss,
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

export const api = new TsfClient("");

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
  | "hotkeys";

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
});

export const factory = shallowRef<FactoryState | null>(null);
const model = new AgentModel();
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
/** The list's shape: tickets, folders and pages with their titles, states and order. */
const treeShape = (s: FactoryState) =>
  JSON.stringify([
    s.tickets.map((t) => [t.id, t.title, t.status, t.priority, t.position, t.gateStatus, t.localCommitStatus, t.planDone, t.planTotal, t.proofCount]),
    s.folders.map((f) => [f.id, f.title, f.parent, f.position]),
    s.pages.map((p) => [p.id, p.title, p.folder, p.position]),
  ]);
/** Messages in the conversation: every user turn and every finished reply with text. */
const spoken = (s: AgentViewState) =>
  s.items.filter((i) => i.kind === "user" || (i.kind === "assistant" && !i.streaming && i.blocks.some((b) => b.type === "text"))).length;
// The open page or ticket ripples when its content or status changes, not when switching items.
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

watch(
  () => [factory.value?.settings.theme, factory.value?.settings.customThemes] as const,
  ([id, custom]) => {
    const theme = themeById(id, custom ?? []);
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
  () => ui.activeTicket,
  (id) => {
    localStorage.setItem("tsf.activeTicket", id ?? "");
    ui.updatedTickets = ui.updatedTickets.filter((t) => t !== id);
  },
);
watch(
  () => ui.viewMode,
  (mode) => localStorage.setItem("tsf.viewMode", mode),
);
watch(
  () => ui.boardView,
  (view) => localStorage.setItem("tsf.boardView", view),
);
watch(
  () => ({ ...ui.layout }),
  (layout) => localStorage.setItem("tsf.layout", JSON.stringify(layout)),
);
watch(
  () => [...ui.openFolders],
  (ids) => localStorage.setItem("tsf.openFolders", JSON.stringify(ids)),
);
watch(
  () => ui.agentWidth,
  (w) => localStorage.setItem("tsf.agentWidth", String(Math.round(w))),
);
watch(
  () => ui.listWidth,
  (w) => localStorage.setItem("tsf.listWidth", String(Math.round(w))),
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

export const learningDetail = shallowRef<Pick<Page, "title" | "html" | "id">>();

// Pages stores only a heading when the report exceeds its HTML limit. Fetch the
// full, already published content on first open, without navigating on a late reply.
watch(() => !learningDetail.value && ui.activePage && pages.get(ui.activePage), async page => {
  if (!page || !/^learning-friction-\d+$/.test(page.id) || !page.made?.jobRunId ||
      !page.html.includes(`data-learning="${page.id}">Открыть все эпизоды</button>`)) return;
  const full = await attempt(() => api.call<{ html: string }>("learningReport", { params: { id: page.id } }));
  if (full && pages.get(page.id) === page) page.html = full.html;
});

export async function openLearning(id: string, full = false) {
  if (/^run-\d+$/.test(id)) return openJobRun(Number(id.slice(4)));
  if (!/^learning-friction-(?:summary|archive-\d+|\d+(?:-archived|-[eg]-[a-f0-9]{20})?)$/.test(id)) return;
  if (id === LEARNING_SUMMARY) id = "learning-friction-archive-0";
  ui.settings.open = false;
  if (!full && factory.value?.pages.some(p => p.id === id)) {
    openPage(id);
    return;
  }
  const detail = await attempt(() => api.call<Pick<Page, "title" | "html" | "id">>("learningReport", { params: { id } }));
  if (detail) {
    openPage(id.split(/-[eg]-|-archived$/)[0]);
    learningDetail.value = detail;
  }
}

type ReportPage = Pick<Page, "id" | "html">;
const learningId = (id: string) => /^learning-friction-(\d+)(?:-archived|-[eg]-[a-f0-9]{20})?$/.exec(id)?.[1];

const pendingGroups = new Set<string>();

export async function groupAction(page: ReportPage, text: string) {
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
    if (!stored) return;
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

function linkedReport() {
  if (!location.hash.startsWith("#learning-friction-") && !/^#run-\d+$/.test(location.hash)) return;
  void openLearning(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
}
window.addEventListener("hashchange", linkedReport);

async function syncPages(state: FactoryState) {
  const ids = new Set(state.pages.map((p) => p.id));
  for (const id of [...pages.keys()]) if (!ids.has(id)) pages.delete(id);
  for (const meta of state.pages) {
    const have = pages.get(meta.id);
    if (have && have.version >= meta.version) {
      if (have.title !== meta.title || have.folder !== meta.folder) pages.set(meta.id, { ...have, ...meta });
      continue;
    }
    const page = await attempt(() => api.call<Page>("pageGet", { params: { id: meta.id } }));
    if (page) pages.set(page.id, page);
  }
  linkedReport();
  // Nothing opens on its own: the center starts on its empty state. A deleted open page hands over to the first one.
  if (ui.activePage && !ids.has(ui.activePage)) ui.activePage = pagesInOrder(state)[0] ?? null;
}

/** Tickets in visual board order across columns, for digit keys 1 to 9. */
export function ticketsInOrder(state: FactoryState | null): string[] {
  if (!state) return [];
  return TICKET_STATUSES.flatMap((status) => state.tickets.filter((t) => t.status === status).map((t) => t.id));
}

async function syncTickets(state: FactoryState) {
  const ids = new Set(state.tickets.map((t) => t.id));
  for (const id of [...tickets.keys()]) if (!ids.has(id)) tickets.delete(id);
  if (ui.activeTicket && !ids.has(ui.activeTicket)) ui.activeTicket = ticketsInOrder(state)[0] ?? null;
  if (ui.activeTicket) {
    const meta = state.tickets.find((t) => t.id === ui.activeTicket);
    const have = tickets.get(ui.activeTicket);
    if (meta && (!have || have.updatedAt < meta.updatedAt)) {
      const full = await attempt(() => api.call<Ticket>("ticketGet", { params: { id: meta.id } }));
      if (full) tickets.set(full.id, full);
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

/** The New folder nav item: switch to Pages, open the list and start naming a folder there. */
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
  if (ui.viewMode === "board") ui.activeTicket = null;
  else ui.activePage = null;
}

/** Show a ticket in the center in Board mode. */
export function openTicket(id: string) {
  ui.viewMode = "board";
  ui.activeTicket = id;
  ui.layout.page = true;
  const meta = factory.value?.tickets.find((t) => t.id === id);
  const have = tickets.get(id);
  if (!have || (meta && have.updatedAt < meta.updatedAt)) {
    void attempt(() => api.call<Ticket>("ticketGet", { params: { id } })).then((full) => {
      if (full) tickets.set(full.id, full);
    });
  }
}

/** Show a page in the center, with its folders open in the list. */
export function openPage(id: string) {
  learningDetail.value = undefined;
  ui.viewMode = "pages";
  ui.activePage = id;
  ui.layout.page = true;
  openFolder(factory.value?.pages.find((p) => p.id === id)?.folder);
}

function command(c: UiCommand) {
  if (c.action === "focus") {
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
  return true;
}

// ------------------------------------------------------------------ actions

export function openSettings(tab: SettingsTab = ui.settings.tab) {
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
export const startAuthLogin = (provider: ModelProvider, method: AuthLoginMethod = "browser") =>
  attempt(() => api.call<AuthLoginState>("authLogin", { params: { provider }, body: { method }, timeoutMs: 30_000 }));
export const submitAuthCode = (provider: ModelProvider, code: string) =>
  attempt(() => api.call<AuthLoginState>("authCode", { params: { provider }, body: { code } }));
export const cancelAuthLogin = (provider: ModelProvider) =>
  attempt(() => api.call("authCancel", { params: { provider } }));
export const refreshProviderModels = (provider: ModelProvider) =>
  attempt(() => api.call<AuthState>("authRefresh", { params: { provider }, timeoutMs: 30_000 }));
export const logoutProvider = (provider: ModelProvider) =>
  attempt(() => api.call<AuthState>("authLogout", { params: { provider } }));
/** One tiny chat through an API-key provider with its real key: proves the key and the chat route work together. */
export const testProvider = (provider: ModelProvider) =>
  attempt(() => api.call<ProviderTestResult>("authTest", { params: { provider }, timeoutMs: 60_000 }));
/** Save an API key in .data/auth.json (never settings.json). Response never echoes the key. */
export const setProviderKey = (provider: ModelProvider, key: string) =>
  attempt(() => api.call<AuthState>("authKeySet", { params: { provider }, body: { key } }));
/** Remove a stored API key from .data/auth.json. */
export const deleteProviderKey = (provider: ModelProvider) =>
  attempt(() => api.call<AuthState>("authKeyDelete", { params: { provider } }));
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
