<script setup lang="ts">
// The model picker nav item: the tier the agent runs on, and a menu of the stack's tiers to switch to. The change applies
// from the agent's next request, the same as Settings > Model.
import { computed, onUnmounted, ref } from "vue";
import { Check, ChevronDown, Settings } from "@lucide/vue";
import type { ModelView } from "@tsf/shared";
import TierBadge from "./TierBadge.vue";
import { factory, openSettings, patchSettings } from "../lib/store";

const button = ref<HTMLElement>();
const open = ref(false);
const at = ref({ top: 0, left: 0 });
const current = computed(() => factory.value?.agent.model);
const models = computed(() => factory.value?.models ?? []);
const MENU_WIDTH = 260;

function toggle() {
  if (open.value) return close();
  const r = button.value!.getBoundingClientRect();
  at.value = { top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8)) };
  open.value = true;
  setTimeout(() => window.addEventListener("pointerdown", outside));
  window.addEventListener("keydown", escape, true);
}
function close() {
  open.value = false;
  window.removeEventListener("pointerdown", outside);
  window.removeEventListener("keydown", escape, true);
}
const outside = (e: PointerEvent) => {
  if (!(e.target as HTMLElement).closest(".model-menu")) close();
};
const escape = (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  e.preventDefault();
  close();
};
onUnmounted(close);

async function pick(row: ModelView) {
  close();
  if (row.grade !== current.value?.grade) await patchSettings({ agent: { model: row.grade, thinking: row.thinking } });
}
function more() {
  close();
  openSettings("models");
}
</script>

<template>
  <button v-if="current" ref="button" class="model-pick" :class="{ open }" aria-haspopup="menu" :aria-expanded="open" title="Pick the model tier" @click="toggle">
    <TierBadge :grade="current.grade" :model="current.model" :provider="current.provider" />
    <ChevronDown :size="14" class="faint" />
  </button>
  <Teleport to="body">
    <div v-if="open" class="model-menu" role="menu" :style="{ top: `${at.top}px`, left: `${at.left}px`, width: `${MENU_WIDTH}px` }">
      <button v-for="m in models" :key="m.grade" role="menuitemradio" :disabled="!m.available" :aria-checked="m.grade === current?.grade" class="model-option" @click="pick(m)">
        <TierBadge :grade="m.grade" :model="m.model" :provider="m.provider" />
        <Check v-if="m.grade === current?.grade" :size="14" class="accent" />
      </button>
      <button role="menuitem" class="model-option more" @click="more"><Settings :size="14" />Model settings</button>
    </div>
  </Teleport>
</template>
