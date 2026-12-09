<script setup lang="ts">
// Harness: the pi-durable extensions that make up the agent's harness, each a bundle of tools and a prompt section from
// .tsf/apps/tsf-server/harness_engineering/. Turning one off removes its tools and its section from the next request.
import { computed } from "vue";
import { Lock } from "@lucide/vue";
import { factory, openSettings, setExtension } from "../../lib/store";

const extensions = computed(() => factory.value?.extensions ?? []);
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Harness</h3>
        <p>The extensions that create your harness live in <span class="mono">harness_engineering/</span>.</p>
      </div>
    </div>
    <div class="cards">
      <article v-for="e in extensions" :key="e.name" class="card" :style="{ opacity: e.enabled ? 1 : 0.6 }">
        <div class="card-head">
          <h4>{{ e.title }}</h4>
          <span class="chip mono">{{ e.name }}</span>
          <span class="spacer" />
          <span v-if="e.locked" class="faint" title="Always on"><Lock :size="15" /></span>
          <button v-else class="switch" :class="{ on: e.enabled }" role="switch" :aria-checked="e.enabled" :aria-label="`${e.title} on or off`" @click="setExtension(e.name, !e.enabled)" />
        </div>
        <p class="desc">{{ e.description }}</p>
        <div v-if="e.tools.length" class="meta">
          <span v-for="t in e.tools" :key="t" class="chip mono">{{ t }}</span>
        </div>
        <button v-if="e.name === 'tool-summary'" class="btn small ghost" style="margin-top: 12px" @click="openSettings('toolSummary')">Tool Summary settings</button>
      </article>
    </div>
  </div>
</template>
