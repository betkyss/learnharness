<script setup lang="ts">
// The context window as one bar: how full it is, where a background summary starts (accent marker) and where the next
// request waits for one (white marker). Both markers drag, or take arrow keys, in 512 token steps. Shown in the agent
// settings and in Settings > Models.
import { computed, ref } from "vue";
import { Info } from "@lucide/vue";
import { GAP, MIN_BACKGROUND, MIN_RESERVE, snap, tokens } from "@tsf/shared";
import { agent, factory, patchSettings } from "../lib/store";

const ctx = computed(() => factory.value!.agent.context);
const used = computed(() => agent.value.contextTokens || ctx.value.tokens);
const percent = computed(() => Math.round((100 * used.value) / (ctx.value.window || 1)));
const draft = ref<{ background: number; force: number }>();
const marks = computed(() => draft.value ?? { background: ctx.value.background, force: ctx.value.force });
const pct = (n: number) => `${Math.min(100, Math.max(0, (100 * n) / (ctx.value.window || 1)))}%`;
const explain = computed(
  () =>
    `A summary starts in the background at ${tokens(marks.value.background)} while the agent keeps working. At ${tokens(marks.value.force)} the next request waits for it. Drag the markers to move them.`,
);

function move(which: "background" | "force", t: number) {
  const m = marks.value;
  const v = snap(t);
  draft.value =
    which === "force"
      ? { background: m.background, force: Math.min(ctx.value.window - MIN_RESERVE, Math.max(m.background + GAP, v)) }
      : { background: Math.min(m.force - GAP, Math.max(MIN_BACKGROUND, v)), force: m.force };
}
async function commit() {
  if (!draft.value) return;
  const next = draft.value;
  await patchSettings({ agent: { compaction: next } });
  draft.value = undefined;
}

const bar = ref<HTMLElement>();
let dragging: "background" | "force" | undefined;
function down(which: "background" | "force", e: PointerEvent) {
  dragging = which;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function drag(e: PointerEvent) {
  if (!dragging || !bar.value) return;
  const rect = bar.value.getBoundingClientRect();
  move(dragging, ((e.clientX - rect.left) / rect.width) * ctx.value.window);
}
function up() {
  if (!dragging) return;
  dragging = undefined;
  void commit();
}
function key(which: "background" | "force", e: KeyboardEvent) {
  const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  move(which, marks.value[which] + dir * (e.shiftKey ? 8192 : 512));
}
</script>

<template>
  <div class="context-row">
    <div ref="bar" class="context-bar" :class="{ off: !ctx.enabled }" @pointermove="drag" @pointerup="up" @pointercancel="up">
      <div class="fill" :style="{ width: pct(used) }" />
      <div class="reserve" :style="{ left: pct(marks.force) }" />
      <button
        class="marker background"
        role="slider"
        aria-label="Background compaction starts at"
        :aria-valuenow="marks.background"
        :style="{ left: pct(marks.background) }"
        @pointerdown="down('background', $event)"
        @keydown="key('background', $event)"
        @keyup="commit"
      >
        <span>{{ tokens(marks.background) }}</span>
      </button>
      <button
        class="marker force"
        role="slider"
        aria-label="The next request waits for a summary at"
        :aria-valuenow="marks.force"
        :style="{ left: pct(marks.force) }"
        @pointerdown="down('force', $event)"
        @keydown="key('force', $event)"
        @keyup="commit"
      >
        <span>{{ tokens(marks.force) }}</span>
      </button>
    </div>
    <span class="context-figures"><strong>{{ tokens(used) }}</strong><span class="faint window">/ {{ tokens(ctx.window) }}</span><span class="pct">{{ percent }}%</span></span>
    <span class="context-info faint" :title="explain"><Info :size="15" /></span>
  </div>
</template>
