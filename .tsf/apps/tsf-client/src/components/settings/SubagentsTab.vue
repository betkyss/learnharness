<script setup lang="ts">
// Subagents: one-off specialized agents for one task each, with their own tier, specialization, tools and a spend and time
// budget that code enforces. The defaults apply when the agent (subagent_run) or a job leaves a field out. Open one to
// read its task, its answer and its whole run. Start one here to try a specialization by hand.
import { computed, ref, watch } from "vue";
import { Bot, Briefcase, GitFork, LoaderCircle, Play, Square, User, X } from "@lucide/vue";
import { GRADES, duration, usd, type Grade, type SubagentInfo, type TranscriptItem } from "@tsf/shared";
import { ago } from "../../lib/clock";
import TierBadge from "../TierBadge.vue";
import ToolCall from "../ToolCall.vue";
import { markdown } from "../../lib/markdown";
import { factory, getSubagent, patchSettings, runSubagent, stopSubagent, toast, ui } from "../../lib/store";

const s = computed(() => factory.value!.settings.subagents);
const list = computed(() => factory.value?.subagents ?? []);
const running = computed(() => list.value.filter((x) => x.status === "running").length);
const THINKING = ["off", "low", "medium", "high"] as const;

const open = ref<string | null>(ui.focusSubagent);
const detail = ref<SubagentInfo & { budget: string; items: TranscriptItem[] }>();
async function load() {
  detail.value = open.value ? await getSubagent(open.value) : undefined;
}
watch(open, load, { immediate: true });
watch(() => ui.focusSubagent, (id) => id && (open.value = id));
watch(() => list.value.find((x) => x.id === open.value)?.status + String(list.value.find((x) => x.id === open.value)?.spend), load);

const pct = (n: number) => `${Math.min(100, Math.round(n * 100))}%`;
const timeUsed = (x: SubagentInfo) => ((x.endedAt ?? Date.now()) - x.startedAt) / x.maxMs;
const PARENT = { agent: { label: "Agent", icon: Bot }, job: { label: "Job", icon: Briefcase }, user: { label: "You", icon: User } };

const form = ref({ open: false, name: "", systemPrompt: "", prompt: "", model: s.value.model as Grade, maxSpend: s.value.maxSpend, maxMinutes: s.value.maxMinutes });
async function start() {
  const f = form.value;
  const info = await runSubagent({ name: f.name, prompt: f.prompt, systemPrompt: f.systemPrompt || undefined, model: f.model, maxSpend: f.maxSpend, maxMinutes: f.maxMinutes });
  if (info) {
    toast(`Started ${info.name}`, "ok");
    form.value.open = false;
    open.value = info.id;
  }
}
const setNumber = (key: "maxSpend" | "maxMinutes" | "maxRunning", value: string) => {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) void patchSettings({ subagents: { [key]: n } });
};
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Subagents</h3>
        <p>One-off agents for one task each, with their own tier, prompt and tools, inside a budget code enforces. {{ running }} running.</p>
      </div>
      <button class="btn primary" @click="form.open = !form.open"><GitFork :size="15" />Start a subagent</button>
    </div>

    <div class="card" style="margin-bottom: 18px">
      <div class="card-head"><h4>Defaults</h4><span class="faint" style="font-size: calc(12px * var(--text-scale))">When a call leaves a field out</span></div>
      <div class="setting-line" style="margin-top: 12px">
        <span class="label">Tier</span>
        <div class="segmented">
          <button v-for="g in GRADES" :key="g" :class="{ on: s.model === g }" @click="patchSettings({ subagents: { model: g } })">{{ g }}</button>
        </div>
      </div>
      <div class="setting-line">
        <span class="label">Thinking</span>
        <div class="segmented">
          <button v-for="t in THINKING" :key="t" :class="{ on: s.thinking === t }" @click="patchSettings({ subagents: { thinking: t } })">{{ t }}</button>
        </div>
      </div>
      <div class="setting-line">
        <span class="label">Budget</span>
        <label class="inline-field">$<input class="input small" type="number" min="0.01" step="0.05" :value="s.maxSpend" @change="setNumber('maxSpend', ($event.target as HTMLInputElement).value)" /></label>
        <label class="inline-field"><input class="input small" type="number" min="1" step="1" :value="s.maxMinutes" @change="setNumber('maxMinutes', ($event.target as HTMLInputElement).value)" />minutes</label>
        <label class="inline-field">up to<input class="input small" type="number" min="1" max="12" step="1" :value="s.maxRunning" @change="setNumber('maxRunning', ($event.target as HTMLInputElement).value)" />at once</label>
      </div>
    </div>

    <Transition name="tab">
      <div v-if="form.open" class="card" style="margin-bottom: 18px; border-color: var(--accent)">
        <div class="form">
          <div class="field-row">
            <div class="field" style="flex: 1">
              <label for="sa-name">Name</label>
              <input id="sa-name" v-model="form.name" class="input" placeholder="Funnel analyst" />
            </div>
            <div class="field">
              <label>Tier</label>
              <div class="segmented"><button v-for="g in GRADES" :key="g" type="button" :class="{ on: form.model === g }" @click="form.model = g">{{ g }}</button></div>
            </div>
          </div>
          <div class="field">
            <label for="sa-system">Specialization</label>
            <textarea id="sa-system" v-model="form.systemPrompt" class="textarea" rows="3" placeholder="You are a product analyst. You read event data with SQL and explain what moved and why, in plain words." />
          </div>
          <div class="field">
            <label for="sa-prompt">Task</label>
            <textarea id="sa-prompt" v-model="form.prompt" class="textarea mono" rows="6" placeholder="## Purpose&#10;&#10;...&#10;&#10;## Definition Of Done&#10;&#10;- ..." />
          </div>
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
            <label class="inline-field">$<input v-model.number="form.maxSpend" class="input small" type="number" min="0.01" step="0.05" /></label>
            <label class="inline-field"><input v-model.number="form.maxMinutes" class="input small" type="number" min="1" step="1" />minutes</label>
            <span style="flex: 1" />
            <button class="btn ghost" type="button" @click="form.open = false">Cancel</button>
            <button class="btn primary" type="button" :disabled="!form.name.trim() || !form.prompt.trim()" @click="start"><Play :size="14" />Start</button>
          </div>
        </div>
      </div>
    </Transition>

    <div v-if="!list.length" class="empty" style="height: auto; padding: 56px 0">
      <span class="glyph"><GitFork :size="28" /></span>
      <h2 style="font-size: calc(18px * var(--text-scale))">No subagents yet</h2>
      <p>Ask the agent: "start three Lightweight subagents to compare these libraries in parallel, 10 cents each".</p>
    </div>

    <div class="subagents">
      <button v-for="x in list" :key="x.id" class="subagent-row" :class="{ on: open === x.id }" @click="open = open === x.id ? null : x.id">
        <LoaderCircle v-if="x.status === 'running'" :size="14" class="spin accent" />
        <GitFork v-else :size="14" :class="x.status === 'done' ? 'ok' : x.status === 'failed' ? 'bad' : 'faint'" />
        <span class="name">{{ x.name }}</span>
        <TierBadge :grade="x.model" />
        <span class="chip"><component :is="PARENT[x.parent.kind].icon" :size="12" />{{ PARENT[x.parent.kind].label }}</span>
        <span v-if="x.stopReason" class="chip warn">Stopped: {{ x.stopReason }}</span>
        <span class="spacer" />
        <span class="budget" :title="`${usd(x.spend)} of ${usd(x.maxSpend)}, ${duration((x.endedAt ?? Date.now()) - x.startedAt)} of ${duration(x.maxMs)}`">
          <span class="track"><span :class="{ warn: x.spend / x.maxSpend >= 0.8 }" :style="{ width: pct(x.spend / x.maxSpend) }" /></span>
          <span class="track"><span :class="{ warn: timeUsed(x) >= 0.8 }" :style="{ width: pct(timeUsed(x)) }" /></span>
        </span>
        <span class="mono muted">{{ usd(x.spend) }}</span>
        <span class="faint">{{ ago(x.startedAt) }}</span>
      </button>
    </div>

    <Transition name="tab">
      <div v-if="detail && open" class="card subagent-detail">
        <div class="card-head">
          <h4><GitFork :size="16" />{{ detail.name }}</h4>
          <span class="chip mono">{{ detail.id }}</span>
          <span class="chip" :class="{ accent: detail.status === 'running', ok: detail.status === 'done', bad: detail.status === 'failed' }">{{ detail.status }}</span>
          <span class="spacer" />
          <button v-if="detail.status === 'running'" class="btn small ghost danger" @click="stopSubagent(detail.id)"><Square :size="12" />Stop</button>
          <button class="icon-btn" aria-label="Close" @click="open = null"><X :size="16" /></button>
        </div>
        <p class="desc">{{ detail.budget }}. Extensions {{ detail.extensions.join(", ") }}{{ detail.tools.length ? `, tools ${detail.tools.join(", ")}` : "" }}.</p>
        <template v-if="detail.systemPrompt">
          <span class="card-label">Specialization</span>
          <div class="prose prompt-md" v-html="markdown(detail.systemPrompt)" />
        </template>
        <span class="card-label">Task</span>
        <div class="prose prompt-md cron-prompt" v-html="markdown(detail.prompt)" />
        <template v-if="detail.result">
          <span class="card-label">Answer</span>
          <div class="prose" v-html="markdown(detail.result)" />
        </template>
        <span class="card-label">Run</span>
        <div class="subagent-run">
          <template v-for="item in detail.items" :key="`${item.kind}:${item.id}`">
            <template v-if="item.kind === 'assistant'">
              <template v-for="(block, i) in item.blocks" :key="i">
                <div v-if="block.type === 'text'" class="prose" v-html="markdown(block.text)" />
                <ToolCall v-else-if="block.type === 'tool'" :call="block.call" />
              </template>
            </template>
          </template>
        </div>
      </div>
    </Transition>
  </div>
</template>
