<script setup lang="ts">
import { ui } from "../lib/store";
</script>

<template>
  <div class="toasts" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="t in ui.toasts" :key="t.id" class="toast" :class="t.tone">{{ t.text }}</div>
    </TransitionGroup>
  </div>
</template>
