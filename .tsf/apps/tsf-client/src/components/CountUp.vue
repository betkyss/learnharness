<script setup lang="ts">
// A number that counts up (or down) to its new value instead of jumping, when Counting numbers is on in Settings >
// Animations. `format` turns the number into text: dollars, tokens, a duration.
import { onUnmounted, ref, watch } from "vue";
import { factory } from "../lib/store";

const props = defineProps<{ value: number; format: (n: number) => string }>();
const shown = ref(props.value);
let frame = 0;

watch(
  () => props.value,
  (to) => {
    cancelAnimationFrame(frame);
    const from = shown.value;
    if (factory.value?.settings.animations.countUp === false || from === to) return void (shown.value = to);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 700);
      shown.value = from + (to - from) * (1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  },
);
onUnmounted(() => cancelAnimationFrame(frame));
</script>

<template>{{ format(shown) }}</template>
