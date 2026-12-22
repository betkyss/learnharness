<script setup lang="ts">
// Settings > Team > Collaboration: your name on the team, and your two colors. Your posts in conversations show your
// name, and every agent reads it from its next request, so "the engineer" is always you and never the Engineer agent.
// Agents write to you as @YourName: those mentions, and the decisions waiting on you, wear your colors. The team's, on
// every member. The agent does the same with tsf_settings engineer_name and engineer_colors, the CLI with tsf team name
// and tsf team colors.
import { computed, ref, watch } from "vue";
import { RotateCcw, Save } from "@lucide/vue";
import { DEFAULT_ENGINEER_COLORS, engineerHandle } from "@tsf/shared";
import { setEngineerColors, setEngineerName, team } from "../../lib/store";

const name = ref(team.value?.settings.engineerName ?? "");
watch(
  () => team.value?.settings.engineerName,
  (next) => (name.value = next ?? ""),
);
const save = () => setEngineerName(name.value);

const saved = computed(() => team.value?.settings.engineerColors ?? DEFAULT_ENGINEER_COLORS);
const primary = ref(saved.value.primary);
const secondary = ref(saved.value.secondary);
watch(saved, (next) => {
  primary.value = next.primary;
  secondary.value = next.secondary;
});
const changed = computed(() => primary.value !== saved.value.primary || secondary.value !== saved.value.secondary);
const handle = computed(() => engineerHandle({ engineerName: name.value }));
const saveColors = () => setEngineerColors({ primary: primary.value, secondary: secondary.value });
function resetColors() {
  primary.value = DEFAULT_ENGINEER_COLORS.primary;
  secondary.value = DEFAULT_ENGINEER_COLORS.secondary;
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Collaboration</h3>
        <p>How the team refers to you. Your posts in conversations carry your name, and every agent reads it from its next request.</p>
      </div>
    </div>
    <div class="form">
      <label class="field-row">
        <span>Your name:</span>
        <input v-model="name" class="input" maxlength="40" placeholder="You" aria-label="Your name" @keydown.enter.prevent="save" />
        <button class="btn primary" :disabled="name.trim() === (team?.settings.engineerName ?? '')" @click="save"><Save :size="14" />Save</button>
      </label>
      <p class="muted" style="margin: 0; font-size: calc(12.5px * var(--text-scale))">Empty shows you as You. Every agent on the team calls you by this name.</p>

      <h4 class="eyebrow" style="margin: var(--s3) 0 0">When you are tagged</h4>
      <p class="muted" style="margin: 0; font-size: calc(12.5px * var(--text-scale))">Agents write to you as @{{ handle }}. Your mentions and the decisions waiting on you wear these two colors.</p>
      <div class="field-row colors">
        <label class="color-pick"><input v-model="primary" type="color" aria-label="Primary color" /><span>Primary</span><span class="mono faint">{{ primary }}</span></label>
        <label class="color-pick"><input v-model="secondary" type="color" aria-label="Secondary color" /><span>Secondary</span><span class="mono faint">{{ secondary }}</span></label>
        <span class="mention you preview" :style="{ '--you-1': primary, '--you-2': secondary }">@{{ handle }}</span>
        <span class="bar-spacer" />
        <button class="btn ghost" title="Back to the default colors" @click="resetColors"><RotateCcw :size="14" />Default</button>
        <button class="btn primary" :disabled="!changed" @click="saveColors"><Save :size="14" />Save</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.field-row { display: flex; align-items: center; gap: 10px; }
.field-row span { flex: none; font-weight: 500; }
.field-row .input { flex: 1; max-width: 320px; }
.colors { flex-wrap: wrap; gap: 14px; }
.color-pick { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.color-pick input[type="color"] { width: 34px; height: 28px; padding: 0; border: 1px solid var(--line); border-radius: 8px; background: none; cursor: pointer; }
.preview { font-size: calc(15px * var(--text-scale)); }
</style>
