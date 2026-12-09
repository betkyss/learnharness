<script setup lang="ts">
// The right side: the agent's conversation and the message box with the agent's settings. Its head holds the agent nav
// bar's items.
import Composer from "./Composer.vue";
import NavItems from "./NavItems.vue";
import Transcript from "./Transcript.vue";
import BarPulse from "./BarPulse.vue";
import { factory } from "../lib/store";

defineProps<{ wide: boolean }>();
</script>

<template>
  <div class="agent-head">
    <BarPulse panel="agent" />
    <span class="title">{{ factory?.settings.agentName || "Agent" }}</span>
    <NavItems bar="agent" />
  </div>
  <div style="position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column">
    <Transcript />
  </div>
  <div :style="wide ? { maxWidth: '928px', width: '100%', margin: '0 auto' } : {}">
    <Composer />
  </div>
</template>
