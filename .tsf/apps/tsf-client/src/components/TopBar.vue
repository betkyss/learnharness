<script setup lang="ts">
// The top bar, the global nav: the factory's name, then the items Settings > Nav Bars puts here (by default what the agent
// is doing now, today's spend, the list, page and agent toggles, and settings).
import { Factory } from "@lucide/vue";
import NavItems from "./NavItems.vue";
import { factory } from "../lib/store";
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark"><Factory :size="17" /></span>
      <span class="brand-name">{{ factory?.name ?? "Tiny Software Factory" }}</span>
    </div>
    <NavItems bar="global" />
  </header>
</template>
