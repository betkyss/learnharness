// Hotkeys: every action with its default key combo. settings.json `hotkeys` overrides any of them, so the UI, the agent
// (tsf_settings) and the CLI can all change them. A combo is lowercase modifiers in the order mod, alt, shift, then one
// key, joined with "+": "[", "s", "shift+t", "mod+.". Mod is Cmd on a Mac and Ctrl elsewhere.

/** The sections Settings > Hotkeys shows, in order. */
export const HOTKEY_GROUPS = ["Panels", "Agent", "Settings", "General"] as const;

export const HOTKEY_ACTIONS = [
  { id: "list", group: "Panels", label: "Open or close the board", key: "[" },
  { id: "page", group: "Panels", label: "Open or close the ticket", key: "\\" },
  { id: "unfocus", group: "Panels", label: "Unfocus: close the open ticket or page", key: "`" },
  { id: "agent", group: "Panels", label: "Open or close the agent", key: "]" },
  { id: "message", group: "Agent", label: "Message the agent", key: "/" },
  { id: "stop", group: "Agent", label: "Stop the agent", key: "mod+." },
  { id: "whenBusy", group: "Agent", label: "When busy: queue or steer", key: "b" },
  { id: "settings", group: "Settings", label: "Settings", key: "," },
  { id: "agentSettings", group: "Settings", label: "Agent settings", key: "s" },
  { id: "kanban", group: "Settings", label: "Kanban and Deploy", key: "k" },
  { id: "context", group: "Settings", label: "Context", key: "c" },
  { id: "models", group: "Settings", label: "Model", key: "m" },
  { id: "prompt", group: "Settings", label: "Prompt", key: "p" },
  { id: "tools", group: "Settings", label: "Tools", key: "t" },
  { id: "cron", group: "Settings", label: "Cron", key: "r" },
  { id: "jobs", group: "Settings", label: "Jobs", key: "j" },
  { id: "subagents", group: "Settings", label: "Subagents", key: "g" },
  { id: "preferences", group: "Settings", label: "Preferences", key: "l" },
  { id: "toolSummary", group: "Settings", label: "Tool Summary", key: "u" },
  { id: "traces", group: "Settings", label: "Traces, costs and tokens", key: "o" },
  { id: "extensions", group: "Settings", label: "Harness", key: "e" },
  { id: "theme", group: "Settings", label: "Theme", key: "h" },
  { id: "animations", group: "Settings", label: "Animations", key: "a" },
  { id: "navBars", group: "Settings", label: "Nav Bars", key: "n" },
  { id: "hotkeys", group: "Settings", label: "Hotkeys", key: "?" },
] as const;

export type HotkeyId = (typeof HOTKEY_ACTIONS)[number]["id"];

/** Keys that cannot change: digits open pages, Esc closes things. */
export const FIXED_HOTKEYS = [
  { keys: ["1", "9"], group: "Panels", label: "Open ticket or page 1 to 9 in the list" },
  { keys: ["Esc"], group: "General", label: "Close a dialog, leave the message box, or close the open item" },
  { keys: ["↑ ↓"], group: "Agent", label: "Earlier and later prompts, in the message box" },
] as const;

const MODIFIERS = ["mod", "alt", "shift"];

export const isHotkeyId = (id: string): id is HotkeyId => HOTKEY_ACTIONS.some((a) => a.id === id);

/** Why a combo is not valid, or undefined. */
export function hotkeyError(combo: string): string | undefined {
  const parts = combo.split("+");
  const key = parts.pop()!;
  if (key.length !== 1 || key === " ") return `"${combo}" needs one key at the end, like "k", "[" or "mod+k". "+" and space are not keys here.`;
  if (parts.some((m) => !MODIFIERS.includes(m)) || parts.join("+") !== MODIFIERS.filter((m) => parts.includes(m)).join("+"))
    return `"${combo}" may only start with mod, alt and shift, in that order.`;
  if (!parts.length && /^[1-9]$/.test(key)) return "1 to 9 open pages; pick another key.";
  if (key !== key.toLowerCase()) return `Write "${combo}" in lowercase; use shift+ for a capital.`;
  return undefined;
}

/** Every action's combo: the default, or the override from settings. */
export function hotkeyMap(overrides: Record<string, string> = {}): Record<HotkeyId, string> {
  return Object.fromEntries(HOTKEY_ACTIONS.map((a) => [a.id, overrides[a.id] ?? a.key])) as Record<HotkeyId, string>;
}

/** The labels to show for a combo: "mod+shift+k" is Cmd (or Ctrl), Shift, K. */
export function comboKeys(combo: string, mac = true): string[] {
  return combo.split("+").map((p) => (p === "mod" ? (mac ? "Cmd" : "Ctrl") : p === "alt" ? (mac ? "Option" : "Alt") : p === "shift" ? "Shift" : p.toUpperCase()));
}
