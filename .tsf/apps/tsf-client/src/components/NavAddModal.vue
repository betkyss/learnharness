<script setup lang="ts">
// Add to a nav bar: every item, grouped and searchable. Add puts a hidden item at the end of the bar; an item showing in
// another bar moves here. Spacers can be added again and again. While open, global hotkeys pause and Esc closes only this.
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { Search, X } from "@lucide/vue";
import { MAX_SPACERS, NAV_BARS, NAV_GROUPS, NAV_ITEMS, type NavBarId, type NavBars, type NavItemId } from "@tsf/shared";
import CoreFourIcon from "./CoreFourIcon.vue";
import { navIcon } from "../lib/nav-icons";
import { ui } from "../lib/store";

const props = defineProps<{ bar: NavBarId; bars: NavBars }>();
const emit = defineEmits<{ close: []; add: [id: NavItemId] }>();

const query = ref("");
const input = ref<HTMLInputElement>();
function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  emit("close");
}
onMounted(() => {
  ui.capturing = true;
  window.addEventListener("keydown", onKey, true);
  void nextTick(() => input.value?.focus());
});
onUnmounted(() => {
  ui.capturing = false;
  window.removeEventListener("keydown", onKey, true);
});

const barLabel = (id: NavBarId) => NAV_BARS.find((b) => b.id === id)!.label;
/** Where an item shows now, if anywhere. */
const showing = (id: NavItemId) => NAV_BARS.find((b) => props.bars[b.id].some((n) => n.id === id && n.visible))?.id;
const spacers = computed(() => props.bars[props.bar].filter((n) => n.id === "spacer").length);

const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return NAV_GROUPS.map((group) => ({
    group,
    items: NAV_ITEMS.filter((i) => i.group === group && (!q || `${i.label} ${i.description} ${i.group}`.toLowerCase().includes(q))),
  })).filter((g) => g.items.length);
});
</script>

<template>
  <div class="backdrop capture-backdrop" @mousedown.self="emit('close')">
    <section class="nav-add" role="dialog" aria-modal="true" :aria-label="`Add to ${barLabel(bar)}`">
      <button class="icon-btn modal-close" aria-label="Close" @click="emit('close')"><X :size="18" /></button>
      <h3>Add to {{ barLabel(bar) }}</h3>
      <label class="nav-add-search">
        <Search :size="15" class="faint" />
        <input ref="input" v-model="query" class="input" placeholder="Search items: tokens, model, settings..." />
      </label>
      <div class="nav-add-list">
        <section v-for="g in groups" :key="g.group">
          <h4 class="eyebrow">{{ g.group }}</h4>
          <div v-for="item in g.items" :key="item.id" class="nav-add-row">
            <span class="glyph">
              <CoreFourIcon v-if="navIcon(item.id).part" :part="navIcon(item.id).part" :size="18" />
              <component :is="navIcon(item.id).icon" v-else :size="16" />
            </span>
            <div class="what">
              <div class="name">{{ item.label }}</div>
              <div class="desc">{{ item.description }}</div>
            </div>
            <template v-if="item.id === 'spacer'">
              <button class="btn small" :disabled="spacers >= MAX_SPACERS" @click="emit('add', item.id)">Add</button>
            </template>
            <template v-else-if="showing(item.id) === bar">
              <span class="faint" style="font-size: calc(12px * var(--text-scale))">Added</span>
            </template>
            <template v-else-if="showing(item.id)">
              <button class="btn small ghost" :title="`Showing in ${barLabel(showing(item.id)!)}`" @click="emit('add', item.id)">Move here</button>
            </template>
            <button v-else class="btn small" @click="emit('add', item.id)">Add</button>
          </div>
        </section>
        <p v-if="!groups.length" class="muted" style="text-align: center; margin: 24px 0">Nothing matches "{{ query }}".</p>
      </div>
    </section>
  </div>
</template>
