<script setup lang="ts">
// Settings: every tab here has a matching agent tool, so the agent can do what you do.
import { computed, type Component } from "vue";
import { X } from "@lucide/vue";
import AgentTab from "./settings/AgentTab.vue";
import AnimationsTab from "./settings/AnimationsTab.vue";
import CoreFourIcon from "./CoreFourIcon.vue";
import ContextTab from "./settings/ContextTab.vue";
import CronTab from "./settings/CronTab.vue";
import HarnessTab from "./settings/HarnessTab.vue";
import HotkeysTab from "./settings/HotkeysTab.vue";
import JobsTab from "./settings/JobsTab.vue";
import KanbanTab from "./settings/KanbanTab.vue";
import PreferencesTab from "./settings/PreferencesTab.vue";
import ToolSummaryTab from "./settings/ToolSummaryTab.vue";
import SubagentsTab from "./settings/SubagentsTab.vue";
import ModelsTab from "./settings/ModelsTab.vue";
import NavBarsTab from "./settings/NavBarsTab.vue";
import PromptTab from "./settings/PromptTab.vue";
import ThemeTab from "./settings/ThemeTab.vue";
import ToolsTab from "./settings/ToolsTab.vue";
import TracesTab from "./settings/TracesTab.vue";
import CollaborationTab from "./settings/CollaborationTab.vue";
import ConversationPromptTab from "./settings/ConversationPromptTab.vue";
import LeadConversationsTab from "./settings/LeadConversationsTab.vue";
import { keyLabel } from "../lib/hotkeys";
import { SETTINGS_TABS } from "../lib/settings-tabs";
import { factory, ui, type SettingsTab } from "../lib/store";

const VIEWS: Record<SettingsTab, Component> = {
  agent: AgentTab,
  kanban: KanbanTab,
  context: ContextTab,
  models: ModelsTab,
  prompt: PromptTab,
  tools: ToolsTab,
  cron: CronTab,
  jobs: JobsTab,
  subagents: SubagentsTab,
  preferences: PreferencesTab,
  toolSummary: ToolSummaryTab,
  traces: TracesTab,
  extensions: HarnessTab,
  theme: ThemeTab,
  animations: AnimationsTab,
  navBars: NavBarsTab,
  hotkeys: HotkeysTab,
  conversations: LeadConversationsTab,
  conversationPrompt: ConversationPromptTab,
  collaboration: CollaborationTab,
};
/** Menu sections in order (lib/settings-tabs.ts), each with its view. The Lead's section shows while the Lead is in front. */
const TABS = computed(() => SETTINGS_TABS.filter((t) => (!t.lead || factory.value?.member.lead) && (t.id !== "kanban" || factory.value?.member.list === "kanban")).map((t) => ({ ...t, view: VIEWS[t.id] })));
const current = computed(() => TABS.value.find((t) => t.id === ui.settings.tab) ?? TABS.value[0]);
</script>

<template>
  <Transition name="modal">
    <div v-if="ui.settings.open && factory" class="backdrop" @mousedown.self="ui.settings.open = false">
      <section class="modal" role="dialog" aria-modal="true" aria-label="Settings">
        <button class="icon-btn modal-close" aria-label="Close settings" @click="ui.settings.open = false"><X :size="18" /></button>
        <nav class="modal-nav">
          <h2>Settings</h2>
          <template v-for="(tab, i) in TABS" :key="tab.id">
            <span v-if="tab.group !== TABS[i - 1]?.group" class="nav-group eyebrow" :class="{ first: i === 0 }">
              <CoreFourIcon v-if="tab.group === 'Core four'" :size="18" />{{ tab.group }}
            </span>
            <button class="nav-item" :class="{ on: ui.settings.tab === tab.id }" @click="ui.settings.tab = tab.id">
              <CoreFourIcon v-if="tab.part" :part="tab.part" :size="20" />
              <component :is="tab.icon" v-else :size="16" />
              {{ tab.label }}
              <kbd class="key">{{ keyLabel(tab.hotkey) }}</kbd>
            </button>
          </template>
        </nav>
        <div class="modal-body">
          <Transition name="tab" mode="out-in">
            <component :is="current.view" :key="current.id === 'models' ? `models-${factory.member.id}` : current.id" />
          </Transition>
        </div>
      </section>
    </div>
  </Transition>
</template>
