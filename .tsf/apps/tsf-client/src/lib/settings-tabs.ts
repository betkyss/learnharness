// The Settings tabs in menu order, shared by the Settings menu and the nav bars' settings shortcuts. A tab with `part` is
// one of the core four and shows the core four mark with its circle lit.
import type { Component } from "vue";
import { Blocks, Bot, CalendarClock, GitFork, KanbanSquare, Handshake, Heart, Keyboard, ListCollapse, MessageSquareQuote, MessagesSquare, Palette, PanelTop, Sparkles, WandSparkles, Workflow } from "@lucide/vue";
import type { HotkeyId } from "@tsf/shared";
import type { CorePart } from "../components/CoreFourIcon.vue";
import type { SettingsTab } from "./store";

export type SettingsGroup = "Essentials" | "Team" | "Core four" | "Advanced";

export interface SettingsTabInfo {
  id: SettingsTab;
  group: SettingsGroup;
  label: string;
  icon?: Component;
  part?: CorePart;
  hotkey: HotkeyId;
  /** Level 3: shown only while the Lead is in front. */
  lead?: boolean;
}

export const SETTINGS_TABS: SettingsTabInfo[] = [
  { id: "agent", group: "Essentials", label: "Agent settings", icon: Bot, hotkey: "agentSettings" },
  { id: "kanban", group: "Essentials", label: "Kanban & Deploy", icon: KanbanSquare, hotkey: "kanban" },
  { id: "collaboration", group: "Team", label: "Collaboration", icon: Handshake, hotkey: "collaboration", lead: true },
  { id: "conversations", group: "Team", label: "Conversations", icon: MessagesSquare, hotkey: "conversations", lead: true },
  { id: "conversationPrompt", group: "Team", label: "Convo Prompt", icon: MessageSquareQuote, hotkey: "conversationPrompt", lead: true },
  { id: "context", group: "Core four", label: "Context", part: "context", hotkey: "context" },
  { id: "models", group: "Core four", label: "Model", part: "model", hotkey: "models" },
  { id: "prompt", group: "Core four", label: "Prompt", part: "prompt", hotkey: "prompt" },
  { id: "tools", group: "Core four", label: "Tools", part: "tools", hotkey: "tools" },
  { id: "cron", group: "Advanced", label: "Cron", icon: CalendarClock, hotkey: "cron" },
  { id: "jobs", group: "Advanced", label: "Jobs", icon: Workflow, hotkey: "jobs" },
  { id: "subagents", group: "Advanced", label: "Subagents", icon: GitFork, hotkey: "subagents" },
  { id: "preferences", group: "Advanced", label: "Preferences", icon: Heart, hotkey: "preferences" },
  { id: "toolSummary", group: "Advanced", label: "Tool Summary", icon: ListCollapse, hotkey: "toolSummary" },
  { id: "traces", group: "Advanced", label: "Traces", icon: Sparkles, hotkey: "traces" },
  { id: "extensions", group: "Advanced", label: "Harness", icon: Blocks, hotkey: "extensions" },
  { id: "theme", group: "Advanced", label: "Theme", icon: Palette, hotkey: "theme" },
  { id: "animations", group: "Advanced", label: "Animations", icon: WandSparkles, hotkey: "animations" },
  { id: "navBars", group: "Advanced", label: "Nav Bars", icon: PanelTop, hotkey: "navBars" },
  { id: "hotkeys", group: "Advanced", label: "Hotkeys", icon: Keyboard, hotkey: "hotkeys" },
];

export const settingsTab = (id: string | undefined) => SETTINGS_TABS.find((t) => t.id === id);
