<script setup lang="ts">
// The bar pulse: how a panel's header shows that the panel updated, in the style picked in Settings > Animations (water
// drop, background pulse, sweep, underline, glow, rings or title glow). Sits inside the header, under its text. The
// Animations tab also uses it for a preview, with its own trigger and style.
import { computed, onUnmounted, ref, watch } from "vue";
import type { BarPulse, Panel } from "@tsf/shared";
import { factory, pulses } from "../lib/store";

// The water drop and rings animate a radius, which only works as a registered length. Registered here: the build
// minifies an @property rule's initial value to a bare 0, which the browser rejects.
try {
  CSS.registerProperty({ name: "--drop-r", syntax: "<length>", inherits: false, initialValue: "0px" });
} catch {
  // Already registered.
}

const props = defineProps<{ panel?: Panel; trigger?: number; pulse?: BarPulse }>();
const host = ref<HTMLElement>();
const run = ref(0);
const end = ref(0);
const style = computed<BarPulse>(() => props.pulse ?? factory.value?.settings.animations.barPulse ?? "waterDrop");
let timer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => (props.trigger !== undefined ? props.trigger : props.panel ? pulses[props.panel] : 0),
  () => {
    if (style.value === "off" || !host.value) return;
    end.value = host.value.offsetWidth + 56;
    run.value++;
    // Title glow lights the header's own title, so it marks the header for the length of the run.
    const head = host.value.parentElement;
    head?.classList.remove("pulse-title");
    if (style.value === "titleGlow" && head) {
      void head.offsetWidth;
      head.classList.add("pulse-title");
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      run.value = 0;
      head?.classList.remove("pulse-title");
    }, 2300);
  },
);
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <span ref="host" class="bar-pulse-host" aria-hidden="true">
    <span v-if="run && style !== 'titleGlow'" :key="run" class="bar-pulse" :class="`p-${style}`" :style="{ '--drop-end': `${end}px` }" />
  </span>
</template>
