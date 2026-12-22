<script setup lang="ts">
// The factory: top bar, the member's list on the left (pages, or the Lead's conversations), its open item in the
// center, the member's agent on the right, settings over all three, and the SAT switcher over everything.
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { TriangleAlert } from "@lucide/vue";
import AgentPanel from "./components/AgentPanel.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import LockScreen from "./components/LockScreen.vue";
import SettingsModal from "./components/SettingsModal.vue";
import FactorySwitcher from "./components/team/FactorySwitcher.vue";
import Toasts from "./components/Toasts.vue";
import TopBar from "./components/TopBar.vue";
import { installHotkeys } from "./lib/hotkeys";
import { listView } from "./lib/lists";
import { connect, connectTeam, factory, ui } from "./lib/store";

/** The list and the center the member in front works with. */
const view = computed(() => listView(factory.value?.member.list === "kanban" && ui.viewMode === "pages" ? "pages" : factory.value?.member.list));
/** A switch cross-fades the shell to the new member's colors, when panels slide. */
const fading = ref(false);
let fade: ReturnType<typeof setTimeout> | undefined;
watch(
  () => ui.switched,
  () => {
    if (factory.value?.settings.animations.sliding === false) return;
    fading.value = true;
    clearTimeout(fade);
    fade = setTimeout(() => (fading.value = false), 260);
  },
);
watch(fading, (on) => document.documentElement.classList.toggle("member-fade", on));

const hidden = computed(() => ({
  "no-list": !ui.layout.list,
  "no-page": !ui.layout.page,
  "no-agent": !ui.layout.agent,
  "no-slide": factory.value?.settings.animations.sliding === false,
}));
/** The small animations switched in Settings > Animations; their CSS hangs off these classes. */
const motion = computed(() => {
  const a = factory.value?.settings.animations;
  return { "anim-caret": a?.caret !== false, "anim-thinking": a?.thinking !== false, "anim-press": a?.press !== false, "anim-tool-pop": a?.toolPop !== false, "anim-unread": a?.unread !== false };
});
const dragging = ref<"list" | "agent">();

function startResize(e: PointerEvent, side: "list" | "agent") {
  dragging.value = side;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
/** The list grows as wide as the open panels leave room for: the page keeps 320px, an open agent its width. */
function resize(e: PointerEvent) {
  const w = window.innerWidth;
  if (dragging.value === "agent") ui.agentWidth = Math.min(Math.max(w - e.clientX, 360), w * 0.7);
  else if (dragging.value === "list") {
    const others = ui.layout.page ? 320 + (ui.layout.agent ? ui.agentWidth : 0) : ui.layout.agent ? 360 : 0;
    ui.listWidth = Math.min(Math.max(e.clientX, 200), w - others);
  }
}

let stop: (() => void) | undefined;
onMounted(() => {
  stop = installHotkeys();
  if (new URLSearchParams(location.search).get("auth") === "failed") history.replaceState(null, "", "/");
  void connect();
  void connectTeam();
});
onUnmounted(() => stop?.());
</script>

<template>
  <LockScreen v-if="ui.connection === 'locked'" />
  <div v-else class="app" :class="motion" :style="{ '--agent-w': `${ui.agentWidth}px`, '--list-w': `${ui.listWidth}px` }">
    <TopBar />
    <Transition name="fade">
      <div v-if="factory?.warnings.length" class="banner">
        <TriangleAlert :size="16" />
        <span>{{ factory.warnings[0] }}</span>
        <span v-if="factory.warnings.length > 1" class="faint">and {{ factory.warnings.length - 1 }} more</span>
      </div>
      <div v-else />
    </Transition>
    <main class="main" :class="[hidden, { dragging }]" @pointermove="resize" @pointerup="dragging = undefined" @pointercancel="dragging = undefined">
      <section class="pane list" :aria-hidden="!ui.layout.list"><component :is="view.list" /></section>
      <div class="resize list-resize" title="Drag to resize" @pointerdown="startResize($event, 'list')" />
      <section class="pane page" :aria-hidden="!ui.layout.page"><component :is="view.stage" /></section>
      <div class="resize agent-resize" title="Drag to resize" @pointerdown="startResize($event, 'agent')" />
      <section class="pane agent" :aria-hidden="!ui.layout.agent"><AgentPanel :wide="!ui.layout.page" /></section>
    </main>
    <SettingsModal />
    <Transition name="switcher">
      <FactorySwitcher v-if="ui.switcher" />
    </Transition>
    <Toasts />
    <ConfirmDialog />
  </div>
</template>
