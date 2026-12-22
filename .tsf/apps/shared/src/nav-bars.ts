// Nav bars: what sits in each bar after its title. Four bars: the global nav (the top bar), the pages list, the center
// (the open page) and the agent. Every item can be shown or hidden, moved within its bar or to another bar, and sized:
// small fits its content, half takes half the bar, full takes a row of its own so the next item wraps. A spacer pushes
// the items after it to the end of the bar, and a bar may hold several. settings.json `navBars` keeps the layout.
export const NAV_BARS = [
  { id: "global", label: "Global Nav" },
  { id: "pages", label: "Pages" },
  { id: "center", label: "Center" },
  { id: "agent", label: "Agent" },
] as const;
export type NavBarId = (typeof NAV_BARS)[number]["id"];

export const NAV_WIDTHS = ["small", "half", "full"] as const;
export type NavWidth = (typeof NAV_WIDTHS)[number];

/** How Settings > Nav Bars groups items when you add one. */
export const NAV_GROUPS = ["Agent", "Usage", "Panels and pages", "Settings", "Layout"] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];

/** Every item: its group, the bar it starts in (hidden unless the defaults show it), and what it does. `tab` opens that
 * Settings tab; `width` is where it starts when not small. */
export const NAV_ITEMS = [
  { id: "status", label: "Agent status", group: "Agent", home: "global", description: "What the agent is doing now, or the next cron job while it is idle." },
  { id: "macbookStatus", label: "MacBook deploy status", group: "Agent", home: "global", description: "Whether MacBook is reachable and how many tickets await deploy." },
  { id: "model", label: "Model picker", group: "Agent", home: "agent", description: "The model tier the agent runs on. Click to pick another tier from the stack." },
  { id: "context", label: "Context used", group: "Agent", home: "agent", description: "How full the context window is, as a percent. Opens Settings > Context." },
  {
    id: "contextBar",
    label: "Context bar",
    group: "Agent",
    home: "agent",
    width: "full",
    description: "The full context bar in the space you give it: how full the window is, with the compaction markers you drag.",
  },
  { id: "compact", label: "Compact now", group: "Agent", home: "agent", description: "Summarizes the conversation now to free context, while the agent keeps working." },
  { id: "newSession", label: "New session", group: "Agent", home: "agent", description: "Starts a new context after you confirm. The conversation stays in traces." },
  { id: "runJob", label: "Run a job", group: "Agent", home: "global", description: "Pick any member's job and run it now, after you confirm." },

  { id: "spend", label: "Spend today", group: "Usage", home: "global", description: "Today's spend, from traces." },
  { id: "spendTotal", label: "Spend all time", group: "Usage", home: "global", description: "Everything the factory has spent, from traces." },
  { id: "runsToday", label: "Runs today", group: "Usage", home: "global", description: "How many runs the agent started today: chats, cron jobs and page buttons." },
  { id: "toolCallsToday", label: "Tool calls today", group: "Usage", home: "global", description: "How many tools the agent called today." },
  { id: "tokensIn", label: "Input tokens today", group: "Usage", home: "global", description: "Tokens sent to the model today, cache reads and writes included." },
  { id: "tokensOut", label: "Output tokens today", group: "Usage", home: "global", description: "Tokens the model wrote today, thinking included." },
  { id: "tokensTotal", label: "Total tokens today", group: "Usage", home: "global", description: "Input and output tokens today." },
  { id: "avgRun", label: "Average run today", group: "Usage", home: "global", description: "How long a run took on average today." },

  { id: "panels", label: "Panel toggles", group: "Panels and pages", home: "global", description: "Open and close the board, the ticket and the agent." },
  { id: "modeSwitch", label: "Board and Pages switch", group: "Panels and pages", home: "pages", description: "Switch between the Kanban board and generative Pages." },
  { id: "boardView", label: "Board view toggle", group: "Panels and pages", home: "pages", description: "Switch the Kanban panel between compact list and columns." },
  { id: "newTicket", label: "New ticket", group: "Panels and pages", home: "pages", description: "Adds a ticket to the board." },
  { id: "unselect", label: "Unselect item", group: "Panels and pages", home: "pages", description: "Closes the open ticket or page." },
  { id: "newFolder", label: "New folder", group: "Panels and pages", home: "pages", description: "Adds a folder in Pages mode." },
  {
    id: "conversationFilter",
    label: "Conversation filter",
    group: "Panels and pages",
    home: "pages",
    width: "full",
    description: "The Lead's list: show all, open, waiting or done conversations, with how many of each.",
  },

  { id: "settings", label: "Settings", group: "Settings", home: "global", description: "Opens Settings where you left it." },
  { id: "openAgent", label: "Agent settings", group: "Settings", home: "global", tab: "agent", description: "Opens Settings > Agent settings." },
  { id: "openKanban", label: "Kanban and Deploy", group: "Settings", home: "global", tab: "kanban", description: "Opens Settings > Kanban." },
  { id: "openContext", label: "Context settings", group: "Settings", home: "global", tab: "context", description: "Opens Settings > Context." },
  { id: "openModels", label: "Model settings", group: "Settings", home: "global", tab: "models", description: "Opens Settings > Model." },
  { id: "openPrompt", label: "Prompt settings", group: "Settings", home: "global", tab: "prompt", description: "Opens Settings > Prompt." },
  { id: "openTools", label: "Tools settings", group: "Settings", home: "global", tab: "tools", description: "Opens Settings > Tools." },
  { id: "openCron", label: "Cron settings", group: "Settings", home: "global", tab: "cron", description: "Opens Settings > Cron." },
  { id: "openTraces", label: "Traces", group: "Settings", home: "global", tab: "traces", description: "Opens Settings > Traces." },
  { id: "openJobs", label: "Jobs", group: "Settings", home: "global", tab: "jobs", description: "Opens Settings > Jobs." },
  { id: "openSubagents", label: "Subagents", group: "Settings", home: "global", tab: "subagents", description: "Opens Settings > Subagents." },
  { id: "openPreferences", label: "Preferences", group: "Settings", home: "global", tab: "preferences", description: "Opens Settings > Preferences." },
  { id: "openHarness", label: "Harness settings", group: "Settings", home: "global", tab: "extensions", description: "Opens Settings > Harness." },
  { id: "openTheme", label: "Theme settings", group: "Settings", home: "global", tab: "theme", description: "Opens Settings > Theme." },
  { id: "openAnimations", label: "Animations settings", group: "Settings", home: "global", tab: "animations", description: "Opens Settings > Animations." },
  { id: "openNavBars", label: "Nav Bars settings", group: "Settings", home: "global", tab: "navBars", description: "Opens Settings > Nav Bars." },
  { id: "openHotkeys", label: "Hotkeys", group: "Settings", home: "global", tab: "hotkeys", description: "Opens Settings > Hotkeys." },

  { id: "spacer", label: "Spacer", group: "Layout", home: "global", description: "Pushes the items after it to the end of the bar. A bar can hold several." },
] as const;
export type NavItemId = (typeof NAV_ITEMS)[number]["id"];

export interface NavItem {
  id: NavItemId;
  width: NavWidth;
  visible: boolean;
}
export type NavBars = Record<NavBarId, NavItem[]>;

/** A bar holds at most this many spacers. */
export const MAX_SPACERS = 6;

export const isNavBarId = (v: unknown): v is NavBarId => NAV_BARS.some((b) => b.id === v);
export const isNavItemId = (v: unknown): v is NavItemId => NAV_ITEMS.some((i) => i.id === v);
export const navItemInfo = (id: NavItemId) => NAV_ITEMS.find((i) => i.id === id)!;
/** The Settings tab an item opens, if it is a settings shortcut. */
export const navItemTab = (id: NavItemId): string | undefined => {
  const info = navItemInfo(id);
  return "tab" in info ? info.tab : undefined;
};

/** The width an item starts at: small, unless its entry in NAV_ITEMS says otherwise. */
const startWidth = (id: NavItemId): NavWidth => {
  const info = navItemInfo(id);
  return "width" in info ? info.width : "small";
};
const item = (id: NavItemId, visible = true): NavItem => ({ id, width: startWidth(id), visible });

/** Every item in some bar: one missing from all of them goes back to its home bar, hidden. */
export function completeNavBars(bars: NavBars): NavBars {
  const present = new Set(NAV_BARS.flatMap((b) => bars[b.id].map((i) => i.id)));
  for (const info of NAV_ITEMS) if (info.id !== "spacer" && !present.has(info.id)) bars[info.home].push(item(info.id, false));
  return bars;
}

/** Today's layout: the status on the left of the top bar and its buttons on the right, and the list's buttons on the
 * right. Everything else waits hidden in its home bar until someone adds it. */
export const DEFAULT_NAV_BARS: NavBars = completeNavBars({
  global: [item("status"), item("macbookStatus"), item("spacer"), item("spend"), item("panels"), item("settings")],
  pages: [item("modeSwitch"), item("spacer"), item("boardView"), item("unselect"), item("newTicket"), item("newFolder")],
  center: [],
  agent: [item("spacer")],
});
