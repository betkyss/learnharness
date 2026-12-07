<script setup lang="ts">
// Pick the grade the agent runs on. Each row is a tier and grade with its context window and price; picking one also
// sets that grade's default thinking level. Applies from the agent's next request.
import { computed } from "vue";
import { Check, Eye } from "@lucide/vue";
import { tokens, type ModelView } from "@tsf/shared";
import TierBadge from "./TierBadge.vue";
import { factory, patchSettings, toast } from "../lib/store";

const models = computed(() => factory.value?.models ?? []);
const current = computed(() => factory.value?.settings.agent.model);

async function pick(m: ModelView) {
  if (m.grade === current.value) return;
  const ok = await patchSettings({ agent: { model: m.grade, thinking: m.thinking } });
  if (ok) toast(`${m.tier} ${m.grade} from the next request`, "ok");
}
const price = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${n % 1 ? n.toFixed(1) : n}`);
</script>

<template>
  <div class="tier-list" role="listbox" aria-label="Model tier">
    <button
      v-for="m in models"
      :key="m.grade"
      class="pick-row"
      :class="{ on: m.grade === current, unavailable: !m.available }"
      role="option"
      :aria-selected="m.grade === current"
      :disabled="!m.available"
      @click="pick(m)"
    >
      <TierBadge :grade="m.grade" :model="m.model" :provider="m.provider" />
      <span class="meta">
        <template v-if="m.available">
          {{ tokens(m.contextWindow) }} context<br />
          <template v-if="m.provider === 'openai-codex'">Codex subscription</template>
          <template v-else-if="m.provider === 'antigravity'">Antigravity subscription</template>
          <template v-else>{{ price(m.cost.input) }} in {{ price(m.cost.output) }} out</template>
        </template>
        <template v-else>{{ m.provider === "openai-codex" ? "not in OpenAI Codex" : m.provider === "antigravity" ? "not in Antigravity" : "not on OpenRouter" }}</template>
      </span>
      <Check v-if="m.grade === current" :size="15" class="accent" />
      <Eye v-else-if="m.vision" :size="13" class="faint" />
      <span v-else />
    </button>
    <p class="tier-foot">Grades map to models in <span class="mono">.tsf/settings.json</span> under <span class="mono">models.stack</span>.</p>
  </div>
</template>
