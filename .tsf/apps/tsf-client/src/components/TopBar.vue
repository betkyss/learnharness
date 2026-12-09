<script setup lang="ts">
// The top bar, the global nav: the factory's mark (plus the product's icon when settings.brand has one) and its name,
// then the items Settings > Nav Bars puts here (by default what the agent is doing now, today's spend, the list, page
// and agent toggles, and settings). The browser tab follows: the factory's name and the brand's tab icon.
import { computed, watchEffect } from "vue";
import { Factory } from "@lucide/vue";
import NavItems from "./NavItems.vue";
import { factory } from "../lib/store";

const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
const brand = computed(() => factory.value?.settings.brand);
const shipped = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? "";

watchEffect(() => (document.title = factory.value?.name ?? "Tiny Software Factory"));
watchEffect(() => {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) link.href = brand.value?.favicon ? svgUrl(brand.value.favicon) : shipped;
});
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark"><Factory :size="17" /></span>
      <template v-if="brand?.icon">
        <span class="faint" aria-hidden="true">+</span>
        <img class="brand-app" :src="svgUrl(brand.icon)" alt="" />
      </template>
      <span class="brand-name">{{ factory?.name ?? "Tiny Software Factory" }}</span>
    </div>
    <NavItems bar="global" />
  </header>
</template>
