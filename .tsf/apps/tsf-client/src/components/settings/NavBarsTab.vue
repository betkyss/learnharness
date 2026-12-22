<script setup lang="ts">
// Nav Bars: what sits in each bar after its title. Each bar shows as a strip of its pieces at their width. Drag a piece to
// reorder it or move it to another bar, click one to size, move or hide it, and Add opens a searchable list of every item.
// Saves to settings.json `navBars`; the agent does the same with tsf_settings.
import { computed, ref } from "vue";
import { ArrowLeft, ArrowRight, EyeOff, Plus, RotateCcw, Trash2 } from "@lucide/vue";
import { barName } from "../../lib/lists";
import { DEFAULT_NAV_BARS, MAX_SPACERS, NAV_BARS, NAV_WIDTHS, navItemInfo, type NavBarId, type NavBars, type NavItemId, type NavWidth } from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import NavAddModal from "../NavAddModal.vue";
import { navIcon } from "../../lib/nav-icons";
import { ask, factory, patchSettings } from "../../lib/store";

interface Spot {
  bar: NavBarId;
  /** Index in the bar's full list, hidden items included. */
  index: number;
}

const bars = computed<NavBars>(() => factory.value?.settings.navBars ?? DEFAULT_NAV_BARS);
const WIDTH_LABELS: Record<NavWidth, string> = { small: "Small", half: "Half", full: "Full" };
const TITLES = computed<Record<NavBarId, string>>(() => ({ global: factory.value?.name ?? "Factory name", pages: "Pages", center: "Page title", agent: "Agent" }));

const selected = ref<Spot>();
const adding = ref<NavBarId>();
const picked = computed(() => (selected.value ? bars.value[selected.value.bar][selected.value.index] : undefined));
/** The pieces that show, with where they sit in the full list. */
const pieces = (bar: NavBarId) => bars.value[bar].map((item, index) => ({ item, index })).filter((p) => p.item.visible);
/** The bars' names ask the member's list: the Lead's list bar is Conversations, a Running Factory's says Reports. */
const barLabel = (id: NavBarId) => barName(id, factory.value);

/** Apply one change to a copy of every bar and save all four. */
function change(fn: (next: NavBars) => void) {
  const next = JSON.parse(JSON.stringify(bars.value)) as NavBars;
  fn(next);
  void patchSettings({ navBars: next });
}
/** Move an item to a spot (before the item there, or the end), showing it. Returns where it lands. */
function move(from: Spot, to: Spot) {
  let at = to.index;
  if (from.bar === to.bar && from.index < at) at--;
  change((n) => {
    const [item] = n[from.bar].splice(from.index, 1);
    item.visible = true;
    n[to.bar].splice(at, 0, item);
  });
  selected.value = { bar: to.bar, index: at };
}

// ---------------------------------------------------------------- the picked piece

const setWidth = (width: NavWidth) => change((n) => (n[selected.value!.bar][selected.value!.index].width = width));
function hide() {
  const { bar, index } = selected.value!;
  change((n) => (picked.value!.id === "spacer" ? n[bar].splice(index, 1) : (n[bar][index].visible = false)));
  selected.value = undefined;
}
/** Earlier or later among the pieces that show. */
function shift(by: -1 | 1) {
  const { bar, index } = selected.value!;
  const shown = pieces(bar);
  const at = shown.findIndex((p) => p.index === index);
  const other = shown[at + by];
  if (other) move({ bar, index }, { bar, index: by < 0 ? other.index : other.index + 1 });
}
const moveTo = (bar: NavBarId) => move(selected.value!, { bar, index: bars.value[bar].length });

// ---------------------------------------------------------------- add

function add(id: NavItemId) {
  const bar = adding.value!;
  if (id === "spacer") {
    change((n) => n[bar].push({ id: "spacer", width: "small", visible: true }));
    return;
  }
  const from = NAV_BARS.map((b) => ({ bar: b.id, index: bars.value[b.id].findIndex((n) => n.id === id) })).find((s) => s.index >= 0);
  if (from) move(from, { bar, index: bars.value[bar].length });
}

// ---------------------------------------------------------------- drag

const dragging = ref<Spot>();
const target = ref<Spot>();
function start(e: DragEvent, spot: Spot) {
  dragging.value = spot;
  e.dataTransfer?.setData("text/plain", "");
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}
function overPiece(e: DragEvent, spot: Spot) {
  if (!dragging.value) return;
  e.preventDefault();
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  target.value = { bar: spot.bar, index: e.clientX > r.left + r.width / 2 ? spot.index + 1 : spot.index };
}
function overBar(e: DragEvent, bar: NavBarId) {
  if (!dragging.value) return;
  e.preventDefault();
  if (e.target === e.currentTarget) target.value = { bar, index: bars.value[bar].length };
}
function drop() {
  if (dragging.value && target.value) move(dragging.value, target.value);
  end();
}
function end() {
  dragging.value = undefined;
  target.value = undefined;
}
/** The drop line shows before the first showing piece at or after the target spot, or at the end of the bar. */
const lineBefore = (bar: NavBarId, index: number) => {
  const t = target.value;
  if (!t || t.bar !== bar) return false;
  return pieces(bar).find((p) => p.index >= t.index)?.index === index;
};
const lineAtEnd = (bar: NavBarId) => {
  const t = target.value;
  return !!t && t.bar === bar && !pieces(bar).some((p) => p.index >= t.index);
};

async function reset() {
  if (!(await ask({ title: "Reset the nav bars?", message: "Every nav bar goes back to its default layout.", confirm: "Reset" }))) return;
  selected.value = undefined;
  void patchSettings({ navBars: JSON.parse(JSON.stringify(DEFAULT_NAV_BARS)) });
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Nav Bars</h3>
        <p>
          What sits in each bar after its title. Drag a piece to reorder it or move it to another bar, click one to size, move or hide it, and
          Add finds any item: agent controls, usage, settings shortcuts and spacers.
        </p>
      </div>
      <button class="btn small ghost" @click="reset"><RotateCcw :size="13" />Reset</button>
    </div>

    <div class="bar-editors">
      <section v-for="bar in NAV_BARS" :key="bar.id" class="bar-editor">
        <div class="bar-editor-head">
          <h4 class="eyebrow">{{ barLabel(bar.id) }}</h4>
          <span class="spacer" />
          <button class="btn small ghost" @click="adding = bar.id"><Plus :size="13" />Add</button>
        </div>
        <div class="bar-strip" :class="{ target: target?.bar === bar.id }" @dragover="overBar($event, bar.id)" @drop.prevent="drop">
          <span class="piece title">{{ TITLES[bar.id] }}</span>
          <template v-for="p in pieces(bar.id)" :key="`${p.item.id}-${p.index}`">
            <span v-if="lineBefore(bar.id, p.index)" class="drop-line" />
            <button
              class="piece"
              :class="[`w-${p.item.width}`, { spacer: p.item.id === 'spacer', on: selected?.bar === bar.id && selected.index === p.index }]"
              draggable="true"
              :title="navItemInfo(p.item.id).description"
              @dragstart="start($event, { bar: bar.id, index: p.index })"
              @dragover.stop="overPiece($event, { bar: bar.id, index: p.index })"
              @dragend="end"
              @click="selected = { bar: bar.id, index: p.index }"
            >
              <CoreFourIcon v-if="navIcon(p.item.id).part" :part="navIcon(p.item.id).part" :size="15" />
              <component :is="navIcon(p.item.id).icon" v-else :size="13" />
              {{ navItemInfo(p.item.id).label }}
            </button>
          </template>
          <span v-if="lineAtEnd(bar.id)" class="drop-line" />
          <span v-if="!pieces(bar.id).length" class="faint empty-note">Nothing yet. Add an item or drag one here.</span>
        </div>

        <div v-if="picked && selected?.bar === bar.id" class="piece-inspector">
          <div class="what">
            <div class="name">{{ navItemInfo(picked.id).label }}</div>
            <div class="desc">{{ navItemInfo(picked.id).description }}</div>
          </div>
          <div v-if="picked.id !== 'spacer'" class="segmented" role="radiogroup" aria-label="Width">
            <button v-for="w in NAV_WIDTHS" :key="w" role="radio" :aria-checked="picked.width === w" :class="{ on: picked.width === w }" @click="setWidth(w)">
              {{ WIDTH_LABELS[w] }}
            </button>
          </div>
          <span class="order">
            <button class="icon-btn small" aria-label="Move earlier" @click="shift(-1)"><ArrowLeft :size="14" /></button>
            <button class="icon-btn small" aria-label="Move later" @click="shift(1)"><ArrowRight :size="14" /></button>
          </span>
          <select class="select" :value="bar.id" aria-label="Bar" @change="moveTo(($event.target as HTMLSelectElement).value as NavBarId)">
            <option v-for="b in NAV_BARS" :key="b.id" :value="b.id">{{ b.label }}</option>
          </select>
          <button class="btn small ghost" @click="hide">
            <template v-if="picked.id === 'spacer'"><Trash2 :size="13" />Remove</template>
            <template v-else><EyeOff :size="13" />Hide</template>
          </button>
        </div>
      </section>
    </div>

    <NavAddModal v-if="adding" :bar="adding" :bars="bars" @add="add" @close="adding = undefined" />
  </div>
</template>
