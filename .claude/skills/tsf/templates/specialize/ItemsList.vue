<script setup lang="ts">
// The left side: the items, grouped by status. Click one to open it in the center. Copy to
// .tsf/apps/tsf-client/src/components/ItemsList.vue and use it in App.vue in place of PagesList.
import { computed } from "vue";
import { ITEM_STATUSES } from "@tsf/shared";
import NavItems from "./NavItems.vue";
import BarPulse from "./BarPulse.vue";
import { factory, openItem, ui } from "../lib/store";

const groups = computed(() => ITEM_STATUSES.map((status) => ({ status, items: (factory.value?.items ?? []).filter((i) => i.status === status) })));
</script>

<template>
  <div class="list">
    <div class="list-head">
      <BarPulse panel="list" />
      <span class="title">Items</span>
      <!-- The bar keeps its id, pages: settings.json navBars.pages holds its items. Rename its label in NAV_BARS. -->
      <NavItems bar="pages" />
    </div>
    <div class="tree" role="tree" aria-label="Items">
      <template v-for="g in groups" :key="g.status">
        <div v-if="g.items.length" class="eyebrow" style="padding: 12px 18px 4px">{{ g.status }}</div>
        <button
          v-for="item in g.items"
          :key="item.id"
          class="tree-row"
          :class="{ on: item.id === ui.activeItem }"
          style="--depth: 0"
          @click="openItem(item.id)"
        >
          <span class="name">{{ item.title }}</span>
        </button>
      </template>
      <p v-if="!factory?.items.length" class="tree-empty">Items the agent works on show up here.</p>
    </div>
  </div>
</template>
