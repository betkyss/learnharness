<script setup lang="ts">
// Tool Summary: one line for a run of tool calls, written by a cheap fast model. Click to see the raw calls. Long lines
// wrap up to settings.toolSummary.lines before they are cut off; an open row shows the whole summary.
import { computed, ref } from "vue";
import { ChevronRight, Sparkles } from "@lucide/vue";
import { duration, type ToolCallView, type ToolSummary } from "@tsf/shared";
import ToolCall from "./ToolCall.vue";
import { factory } from "../lib/store";

const props = defineProps<{ summary: ToolSummary; calls: ToolCallView[] }>();
const open = ref(false);
const failed = computed(() => props.calls.some((c) => c.status === "error"));
const took = computed(() => duration(props.calls.reduce((n, c) => n + (c.durationMs ?? 0), 0)));
const lines = computed(() => factory.value?.settings.toolSummary.lines ?? 1);
</script>

<template>
  <div class="tool tool-summary" :class="{ error: failed }">
    <button class="tool-row" :aria-expanded="open" :title="open ? 'Hide the calls' : 'Show the calls'" @click="open = !open">
      <Sparkles :size="14" :class="failed ? 'bad' : 'accent'" />
      <span class="summary-text" :class="{ full: open }" :style="open ? undefined : { '-webkit-line-clamp': lines }">{{ summary.text }}</span>
      <span class="tool-time">{{ calls.length === 1 ? calls[0].name : `${calls.length} calls` }}<template v-if="took">&ensp;{{ took }}</template></span>
      <ChevronRight :size="14" class="chevron faint" :class="{ open }" />
    </button>
    <div v-if="open" class="summary-calls">
      <ToolCall v-for="c in calls" :key="c.callId" :call="c" />
    </div>
  </div>
</template>
