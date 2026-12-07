<script setup lang="ts">
// The core four as a micro mark: Context, Tools, Model and Prompt as four overlapping circles, in that 2x2 order, each in
// its own color. The circle for `part` fills; the other three stay faint outlines, so the icon says which of the four a
// settings page changes. Without a `part`, all four fill: the complete mark. The one place the client uses fixed colors:
// they are the core four's identity in every theme.
export type CorePart = "context" | "tools" | "model" | "prompt";

const props = withDefaults(defineProps<{ part?: CorePart; size?: number }>(), { size: 16 });
const lit = (part: CorePart) => !props.part || props.part === part;

const CIRCLES: { part: CorePart; cx: number; cy: number; color: string }[] = [
  { part: "context", cx: 8.6, cy: 8.6, color: "#5b8def" },
  { part: "tools", cx: 15.4, cy: 8.6, color: "#f5cf3b" },
  { part: "model", cx: 8.6, cy: 15.4, color: "#f36b9a" },
  { part: "prompt", cx: 15.4, cy: 15.4, color: "#5ed29b" },
];
</script>

<template>
  <svg class="core-four" :width="props.size" :height="props.size" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle v-for="c in CIRCLES.filter((c) => !lit(c.part))" :key="c.part" :cx="c.cx" :cy="c.cy" r="5.6" class="other" :style="{ '--c': c.color }" />
    <circle v-for="c in CIRCLES.filter((c) => lit(c.part))" :key="c.part" :cx="c.cx" :cy="c.cy" r="5.6" class="this" :style="{ '--c': c.color }" />
  </svg>
</template>
