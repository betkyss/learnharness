<script setup lang="ts">
// A model as the factory shows it: the agent icon, the tier and the grade. The icon gets more weight the higher the
// tier. The real model name shows too when Full Model Names is on (Settings > Agent settings or Model), that is `models.showAsTiers` off.
import { computed } from "vue";
import { Bot } from "@lucide/vue";
import { emphasis, TIER_OF, type Grade, type ModelProvider } from "@tsf/shared";
import { factory } from "../lib/store";

const props = defineProps<{ grade: Grade; model?: string; provider?: ModelProvider; large?: boolean }>();
const level = computed(() => emphasis(props.grade));
const reveal = computed(() => factory.value?.settings.models.showAsTiers === false && props.model);
const realLabel = computed(() => {
  if (!props.model) return props.model;
  if (props.provider === "openai-codex") return `codex:${props.model}`;
  if (props.provider === "antigravity") return `antigravity:${props.model}`;
  return props.model;
});
</script>

<template>
  <span class="tier" :class="[`e${level}`, { large }]">
    <span class="icon"><Bot :size="large ? 20 : 15" :stroke-width="level === 3 ? 2.4 : 2" /></span>
    <span class="name">{{ TIER_OF[grade] }}</span>
    <span class="grade">{{ grade }}</span>
    <span v-if="reveal" class="real">{{ realLabel }}</span>
  </span>
</template>
