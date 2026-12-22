<script setup lang="ts">
// The top bar, the global nav: the factory's mark (plus the product's icon when the brand has one), the member chip
// (the member in front: its role and name, and one dot per member in three states: idle, a hollow ring; active, a ring
// that pulses while it works; focused, the member in front, solid with a halo), the team's name, then the items
// Settings > Nav Bars puts here. The member chip opens the SAT switcher. The
// browser tab follows: the brand's tab title (else the team's name) and the brand's tab icon.
import { computed, watchEffect } from "vue";
import { Factory } from "@lucide/vue";
import NavItems from "./NavItems.vue";
import { keyLabel } from "../lib/hotkeys";
import { factory, openSwitcher, team, ui } from "../lib/store";

const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
const brand = computed(() => factory.value?.settings.brand);
const shipped = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? "";
const me = computed(() => factory.value?.member);
/** The member's own name next to its role, when it says more than the role does. */
const name = computed(() => {
  const s = factory.value;
  if (!s) return "";
  return s.settings.agentName || (s.name !== s.member.role ? s.name : "");
});

watchEffect(() => (document.title = brand.value?.title || team.value?.name || factory.value?.name || "Tiny Software Factory"));
// The engineer's two colors: their @mentions and the decisions waiting on them.
watchEffect(() => {
  const colors = team.value?.settings.engineerColors;
  if (!colors) return;
  document.documentElement.style.setProperty("--you-1", colors.primary);
  document.documentElement.style.setProperty("--you-2", colors.secondary);
});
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
      <button v-if="me" class="member-chip" :title="`Switch factory (${keyLabel('switcher')})`" aria-label="Open the SAT switcher" @click="openSwitcher">
        <span class="member-role">{{ me.role }}</span>
        <span v-if="name" class="member-name">{{ name }}</span>
        <span class="member-dots" aria-hidden="true">
          <span
            v-for="m in team?.members ?? []"
            :key="m.id"
            class="member-dot"
            :class="{ focused: m.id === ui.member, active: m.agent.status !== 'idle' }"
            :style="{ '--dot': m.theme.accent }"
            :title="`${m.agentName || m.role}: ${m.id === ui.member ? 'focused, ' : ''}${m.agent.status === 'idle' ? 'idle' : (m.agent.activity ?? 'working')}`"
          />
        </span>
      </button>
      <span class="brand-name">{{ team?.name ?? factory?.name ?? "Tiny Software Factory" }}</span>
    </div>
    <NavItems bar="global" />
  </header>
</template>
