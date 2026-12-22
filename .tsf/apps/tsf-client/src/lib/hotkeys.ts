// Global hotkeys. Each action's combo comes from settings.json `hotkeys` over the defaults in @tsf/shared, and Settings >
// Hotkeys changes them. Combos without Mod work when no text field has focus; combos with Mod (Cmd or Ctrl) work
// everywhere.
import { comboKeys, hotkeyMap, hotkeyScope, type HotkeyId } from "@tsf/shared";
import { abort, closePage, factory, listItems, openItem, openLeadSettings, openSettings, openSwitcher, patchSettings, toast, togglePanel, ui } from "./store";

export const isMac = navigator.platform.toLowerCase().includes("mac");

/** Every action's combo as of now. */
export const hotkeys = () => hotkeyMap(factory.value?.settings.hotkeys);

/** An action's keys for titles and labels: "Cmd .", "Shift C". */
export const keyLabel = (id: HotkeyId) => comboKeys(hotkeys()[id], isMac).join(" ");

/** The combo a key press makes ("shift+t", "mod+."), or undefined for a lone modifier or a named key. */
export function comboOf(e: KeyboardEvent): string | undefined {
  // Option changes e.key on a Mac ("Option K" types "˚"), so letters and digits come from the physical key.
  const k = e.altKey && /^(Key[A-Z]|Digit\d)$/.test(e.code) ? e.code.slice(-1) : e.key;
  if (k.length !== 1 || k === " ") return undefined;
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  // Shift counts only for letters: on other keys it is already in the character ("?" is Shift /).
  if (e.shiftKey && /^[a-z]$/i.test(k)) parts.push("shift");
  parts.push(k.toLowerCase());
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
  switcher: openSwitcher,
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
  // The Lead's settings: they bring the Lead to the front first.
  conversations: () => openLeadSettings("conversations"),
  conversationPrompt: () => openLeadSettings("conversationPrompt"),
  collaboration: () => openLeadSettings("collaboration"),
  // Only inside the open switcher (FactorySwitcher.vue handles them).
  switcherMember1: () => {},
  switcherMember2: () => {},
  switcherMember3: () => {},
  switcherMember4: () => {},
  switcherMember5: () => {},
  switcherMember6: () => {},
};

export function installHotkeys(): () => void {
  const onKey = (e: KeyboardEvent) => {
    // The open switcher takes its own keys: arrows, Enter, Esc and its hotkey again.
    if (ui.capturing || ui.switcher) return;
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
    // The switcher key in the agent's empty message box leaves the box and opens the switcher: send, then switch.
    // With text in the box it types as usual.
    if (combo === hotkeys().switcher && e.target instanceof HTMLTextAreaElement && e.target.dataset.composer !== undefined && !e.target.value) {
      e.preventDefault();
      e.target.blur();
      openSwitcher();
      return;
    }
    if (!combo.startsWith("mod+") && typing(e.target)) return;
    const action = (Object.entries(hotkeys()) as [HotkeyId, string][]).find(([id, c]) => c === combo && hotkeyScope(id) === "global")?.[0];
    if (action) ACTIONS[action]();
    else if (/^[1-9]$/.test(combo)) {
      // The active list's items, whatever the list is: pages, or the Lead's conversations.
      const item = listItems()[Number(combo) - 1];
      if (item) openItem(item);
    } else return;
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
