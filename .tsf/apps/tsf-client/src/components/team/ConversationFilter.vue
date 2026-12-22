<script setup lang="ts">
// The Lead's conversation filter, a nav bar item (Settings > Nav Bars places, sizes or hides it): all, open, waiting or
// done, each with how many. The agent sets the same with tsf_settings nav_bars.
import { CONVERSATION_STATUSES } from "@tsf/shared";
import { conversations, ui } from "../../lib/store";

const FILTERS = ["all", ...CONVERSATION_STATUSES] as const;
const count = (f: (typeof FILTERS)[number]) => (f === "all" ? conversations.value.length : conversations.value.filter((c) => c.status === f).length);
const label = (f: string) => f[0].toUpperCase() + f.slice(1);
</script>

<template>
  <div class="conv-filters segmented" role="radiogroup" aria-label="Show conversations">
    <button v-for="f in FILTERS" :key="f" role="radio" :aria-checked="ui.conversationFilter === f" :class="{ on: ui.conversationFilter === f }" @click="ui.conversationFilter = f">
      {{ label(f) }}<span class="faint">{{ count(f) }}</span>
    </button>
  </div>
</template>
