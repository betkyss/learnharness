<script setup lang="ts">
// Tool Summary: a cheap, fast model sums up the agent's tool calls in the agent panel. Tune it here: how many calls one
// summary covers, how many lines it shows, the tier and thinking that write it, and its prompt: the default one or the
// one custom prompt, kept side by side. The agent changes the same fields with tsf_settings tool_summary.
import { computed, onMounted, ref, watch } from "vue";
import { Save } from "@lucide/vue";
import { GRADES, TOOL_SUMMARY_LINES_MAX, TOOL_SUMMARY_PROMPT_MAX, tierLabel, usd, type ToolSummary, type ToolSummaryTotal } from "@tsf/shared";
import { ago } from "../../lib/clock";
import { api, factory, patchSettings, setExtension, summaries } from "../../lib/store";

const EVERY = [1, 2, 3, 5, 10];
const LINES = Array.from({ length: TOOL_SUMMARY_LINES_MAX }, (_, i) => i + 1);
const THINKING = ["off", "low", "medium", "high"] as const;

const settings = computed(() => factory.value!.settings.toolSummary);
const enabled = computed(() => !factory.value!.settings.agent.disabledExtensions.includes("tool-summary"));
const shipped = ref("");
const draft = ref("");
const saved = computed(() => settings.value.prompt.trim().length > 0);
const custom = computed(() => settings.value.custom && saved.value);
const current = computed(() => (custom.value ? settings.value.prompt : shipped.value));
const dirty = computed(() => draft.value.trim() !== current.value.trim());

// Every summary in the panel's conversation, newest first: the top 8 show, to judge a prompt or tier change by what it writes.
const all = computed(() => {
  const seen = new Map<number, ToolSummary>();
  for (const s of summaries.values()) seen.set(s.id, s);
  return [...seen.values()].sort((a, b) => b.id - a.id);
});
const recent = computed(() => all.value.slice(0, 8));

// What every summary has cost: the server's total when the tab opened, plus the ones written since.
const base = ref<ToolSummaryTotal & { after: number }>({ cost: 0, count: 0, after: Infinity });
const total = computed(() => {
  const since = all.value.filter((s) => s.id > base.value.after);
  return { cost: base.value.cost + since.reduce((n, s) => n + s.cost, 0), count: base.value.count + since.length };
});

onMounted(async () => {
  const [prompt, sum] = await Promise.all([api.call<{ shipped: string }>("toolSummaryPrompt"), api.call<ToolSummaryTotal>("toolSummaryTotal")]);
  shipped.value = prompt.shipped;
  base.value = { ...sum, after: all.value[0]?.id ?? 0 };
  draft.value = current.value;
});
watch(current, (text) => {
  if (!dirty.value) draft.value = text;
});

/** Pick which prompt runs; the textarea shows it. */
const use = async (on: boolean) => {
  await patchSettings({ toolSummary: { custom: on } });
  draft.value = current.value;
};
/** Saving keeps one custom prompt: it replaces the saved one and runs. The default text saved as is just runs the default. */
const save = () =>
  patchSettings({ toolSummary: draft.value.trim() === shipped.value.trim() ? { custom: false } : { prompt: draft.value, custom: true } });
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Tool Summary</h3>
        <p>A fast model sums up the agent's tool calls in one line in the agent panel. Click a line to see the calls under it.</p>
      </div>
      <button class="switch" :class="{ on: enabled }" role="switch" :aria-checked="enabled" aria-label="Tool Summary on or off" @click="setExtension('tool-summary', !enabled)" />
    </div>
    <div class="cards" :style="{ opacity: enabled ? 1 : 0.6 }">
      <article class="card">
        <div class="setting-line">
          <span class="label">Every</span>
          <div class="segmented">
            <button v-for="n in EVERY" :key="n" :class="{ on: settings.every === n }" @click="patchSettings({ toolSummary: { every: n } })">{{ n === 1 ? "1 call" : `${n} calls` }}</button>
          </div>
        </div>
        <div class="setting-line">
          <span class="label">Lines</span>
          <div class="segmented">
            <button v-for="n in LINES" :key="n" :class="{ on: settings.lines === n }" :title="`Show up to ${n} ${n === 1 ? 'line' : 'lines'} of each summary`" @click="patchSettings({ toolSummary: { lines: n } })">{{ n }}</button>
          </div>
        </div>
        <div class="setting-line">
          <span class="label">Tier</span>
          <div class="segmented">
            <button v-for="g in GRADES" :key="g" :class="{ on: settings.model === g }" :title="tierLabel(g)" @click="patchSettings({ toolSummary: { model: g } })">{{ g }}</button>
          </div>
        </div>
        <div class="setting-line">
          <span class="label">Thinking</span>
          <div class="segmented">
            <button v-for="t in THINKING" :key="t" :class="{ on: settings.thinking === t }" @click="patchSettings({ toolSummary: { thinking: t } })">{{ t }}</button>
          </div>
        </div>
      </article>
      <article class="card">
        <div class="card-head">
          <h4>Prompt</h4>
          <button class="chip" :class="{ accent: !custom }" :aria-pressed="!custom" title="Run the default prompt" @click="use(false)">Default prompt</button>
          <button v-if="saved" class="chip" :class="{ accent: custom }" :aria-pressed="custom" title="Run your custom prompt" @click="use(true)">Custom prompt</button>
          <span class="spacer" />
          <span class="faint small">{{ draft.length }} of {{ TOOL_SUMMARY_PROMPT_MAX }}</span>
        </div>
        <textarea v-model="draft" class="textarea mono" rows="10" spellcheck="false" :maxlength="TOOL_SUMMARY_PROMPT_MAX" aria-label="Tool Summary prompt" />
        <div style="display: flex; gap: 10px; justify-content: flex-end; margin-top: 10px">
          <button class="btn primary" :disabled="!dirty" :title="saved ? 'Replace the custom prompt with this text and run it' : 'Save this text as the custom prompt and run it'" @click="save">
            <Save :size="14" />Save
          </button>
        </div>
      </article>
      <article class="card">
        <div class="card-head">
          <h4>Recent lines</h4>
          <span class="spacer" />
          <span class="faint small">All summaries</span>
          <span class="mono" :title="`${total.count} summaries`">{{ usd(total.cost) }}</span>
        </div>
        <p v-if="!recent.length" class="faint">No summaries yet. They show here as the agent works.</p>
        <div v-for="s in recent" :key="s.id" class="setting-line" style="align-items: baseline">
          <span class="faint small" style="min-width: 64px">{{ ago(s.at) }}</span>
          <span style="flex: 1">{{ s.text }}</span>
          <span class="faint small mono">{{ usd(s.cost) }}</span>
        </div>
      </article>
    </div>
  </div>
</template>
