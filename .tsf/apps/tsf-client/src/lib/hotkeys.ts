// Global hotkeys. Each action's combo comes from settings.json `hotkeys` over the defaults in @tsf/shared, and Settings >
// Hotkeys changes them. Combos without Mod work when no text field has focus; combos with Mod (Cmd or Ctrl) work
// everywhere.
import { comboKeys, hotkeyMap, type HotkeyId } from "@tsf/shared";
import { abort, closePage, factory, openPage, openSettings, openTicket, pagesInOrder, patchSettings, ticketsInOrder, toast, togglePanel, ui } from "./store";

export const isMac = navigator.platform.toLowerCase().includes("mac");

/** Every action's combo as of now. */
export const hotkeys = () => hotkeyMap(factory.value?.settings.hotkeys);

/** An action's keys for titles and labels: "Cmd .", "Shift C". */
export const keyLabel = (id: HotkeyId) => comboKeys(hotkeys()[id], isMac).join(" ");

/** The combo a key press makes ("shift+t", "mod+."), or undefined for a lone modifier or a named key. */
export function comboOf(e: KeyboardEvent): string | undefined {
  // Option changes e.key on a Mac ("Option K" types "˚"), so letters and digits come from the physical key.
  const key = e.altKey && /^(Key[A-Z]|Digit\d)$/.test(e.code) ? e.code.slice(-1) : e.key;
  if (key.length !== 1 || key === " ") return undefined;
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  // Shift counts only for letters: on other keys it is already in the character ("?" is Shift /).
  if (e.shiftKey && /^[a-z]$/i.test(key)) parts.push("shift");
  parts.push(key.toLowerCase());
  return parts.join("+");
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

function toggleBusy() {
  const mode = factory.value?.settings.agent.whenBusy === "steer" ? "followUp" : "steer";
  void patchSettings({ agent: { whenBusy: mode } });
  toast(mode === "steer" ? "When busy: steer the current run" : "When busy: queue after the current run");
}

const ACTIONS: Record<HotkeyId, () => void> = {
  list: () => togglePanel("list"),
  page: () => togglePanel("page"),
  unfocus: closePage,
  agent: () => togglePanel("agent"),
  message: () => {
    ui.layout.agent = true;
    ui.composerFocus++;
  },
  stop: () => void abort().then((r) => r && toast("Stopped the agent")),
  agentSettings: () => openSettings("agent"),
  kanban: () => openSettings("kanban"),
  whenBusy: toggleBusy,
  settings: () => openSettings(),
  context: () => openSettings("context"),
  cron: () => openSettings("cron"),
  jobs: () => openSettings("jobs"),
  subagents: () => openSettings("subagents"),
  preferences: () => openSettings("preferences"),
  toolSummary: () => openSettings("toolSummary"),
  traces: () => openSettings("traces"),
  models: () => openSettings("models"),
  tools: () => openSettings("tools"),
  prompt: () => openSettings("prompt"),
  extensions: () => openSettings("extensions"),
  theme: () => openSettings("theme"),
  animations: () => openSettings("animations"),
  navBars: () => openSettings("navBars"),
  hotkeys: () => openSettings("hotkeys"),
};

export function installHotkeys(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (ui.capturing) return;
    // Esc closes the innermost thing: a menu that took it, Settings, the text field, then the open page.
    if (e.key === "Escape") {
      if (e.defaultPrevented) return;
      if (ui.settings.open) ui.settings.open = false;
      else if (typing(e.target)) (e.target as HTMLElement).blur();
      else if (ui.viewMode === "board" ? ui.activeTicket : ui.activePage) closePage();
      return;
    }
    const combo = comboOf(e);
    if (!combo || ui.connection === "locked") return;
    if (!combo.startsWith("mod+") && typing(e.target)) return;
    const action = (Object.entries(hotkeys()) as [HotkeyId, string][]).find(([, c]) => c === combo)?.[0];
    if (action) ACTIONS[action]();
    else if (/^[1-9]$/.test(combo)) {
      const idx = Number(combo) - 1;
      if (ui.viewMode === "board") {
        const ticket = ticketsInOrder(factory.value)[idx];
        if (ticket) openTicket(ticket);
      } else {
        const page = pagesInOrder(factory.value)[idx];
        if (page) openPage(page);
      }
    } else return;
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
