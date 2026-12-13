<script setup lang="ts">
// The center: the page open in the list, in a sandboxed frame. Its head shows the page's title and the center nav bar's
// items. With no page open, a pointer to the list; with no pages yet, what pages are for. Both empty states carry a big
// faint "EMPTY FACTORY" above their text and the same first requests for the agent. Nothing opens on its own at start.
import { computed } from "vue";
import { FileText, LayoutDashboard, Workflow } from "@lucide/vue";
import { ago, singular } from "@tsf/shared";
import NavItems from "./NavItems.vue";
import PageFrame from "./PageFrame.vue";
import BarPulse from "./BarPulse.vue";
import { factory, learningDetail, openJobRun, pages, send, ui } from "../lib/store";

const metas = computed(() => factory.value?.pages ?? []);
const label = computed(() => factory.value?.settings.pages.label ?? "Pages");
/** A configured factory names its list: its empty states drop the Empty Factory's label and first requests. */
const empty = computed(() => label.value === "Pages");
const active = computed(() => learningDetail.value ? { ...learningDetail.value, made: undefined, updatedAt: 0 }
  : ui.activePage ? pages.get(ui.activePage) : undefined);
/** The head shows with a page open, or while the center nav bar has something to show. */
const head = computed(() => !!active.value || !!factory.value?.settings.navBars.center.some((n) => n.visible && n.id !== "spacer"));

/** First requests, shortest first: they show what the factory is and what it can do. */
const SUGGESTIONS = [
  "List all hotkeys",
  "How does this factory work?",
  "What features are available?",
];

function suggest(text: string) {
  ui.layout.agent = true;
  void send(text);
}
</script>

<template>
  <div v-if="head" class="page-head">
    <BarPulse panel="page" />
    <span class="title">{{ active?.title }}</span>
    <span v-if="active?.made" class="made">
      <span>made {{ ago(active.updatedAt) }}</span>
      <button v-if="active.made.jobRunId !== undefined" class="btn small ghost" :title="`Open job run ${active.made.jobRunId} in Settings > Jobs`" @click="openJobRun(active.made.jobRunId)">
        <Workflow :size="13" />Job run {{ active.made.jobRunId }}
      </button>
    </span>
    <NavItems bar="center" />
  </div>
  <div class="page-stage">
    <Transition name="fade" mode="out-in">
      <PageFrame v-if="active" :key="active.id" :page="active" />
      <div v-else-if="metas.length && !ui.activePage" class="empty">
        <div v-if="empty" class="empty-label">LEARNHARNESS FACTORY</div>
        <span class="glyph"><FileText :size="30" /></span>
        <h2>No {{ singular(label).toLowerCase() }} open</h2>
        <p>Open one from the list, or press 1 to 9.</p>
        <div v-if="empty" class="suggestions">
          <button v-for="s in SUGGESTIONS" :key="s" class="suggestion" @click="suggest(s)">{{ s }}</button>
        </div>
      </div>
      <div v-else-if="!metas.length" class="empty">
        <div v-if="empty" class="empty-label">LEARNHARNESS FACTORY</div>
        <span class="glyph"><LayoutDashboard :size="30" /></span>
        <h2>No {{ label.toLowerCase() }} yet</h2>
        <p v-if="empty">Generative HTML dashboards and reports live here when you ask the agent to build one. Switch back to Board for Kanban tickets.</p>
        <p v-else>{{ label }} the agent writes show up here.</p>
        <div v-if="empty" class="suggestions">
          <button v-for="s in SUGGESTIONS" :key="s" class="suggestion" @click="suggest(s)">{{ s }}</button>
        </div>
      </div>
    </Transition>
  </div>
</template>
