<script setup lang="ts">
// Traces, costs and tokens in one place: big numbers for the period, where the money and the calls went, and every run
// with its model and tool steps. Search and filter by time and source. Refreshes as the agent works.
import { computed, onMounted, ref, watch } from "vue";
import { Check, ChevronLeft, ChevronRight, CircleAlert, LoaderCircle, Search, Square, Wrench } from "@lucide/vue";
import { duration, gradeOf, modelLabel, relativeDates, tokens, usd, type TraceDetail, type TracesPage, type TraceSource } from "@tsf/shared";
import { ago } from "../../lib/clock";
import TierBadge from "../TierBadge.vue";
import { factory, getTrace, getTraces } from "../../lib/store";

const RANGES = [
  { label: "1h", hours: 1 },
  { label: "24h", hours: 24 },
  { label: "7d", hours: 168 },
  { label: "30d", hours: 720 },
  { label: "All", hours: 0 },
];
const SOURCE_LABEL: Record<TraceSource, string> = { answer: "Answer", chat: "Chat", cron: "Cron", page: "Page", job: "Job", subagent: "Subagent", team: "Team" };
const SOURCES: { label: string; value?: TraceSource }[] = [{ label: "All" }, ...(["chat", "answer", "cron", "page", "job", "subagent", "team"] as const).map((value) => ({ label: SOURCE_LABEL[value], value }))];

const hours = ref(24);
const source = ref<TraceSource>();
const q = ref("");
/** Runs per page, kept in this browser: pages keep the table short however many runs pile up. */
const PAGE_SIZES = [20, 50, 100] as const;
const savedSize = Number(localStorage.getItem("tsf.tracesPageSize"));
const size = ref<number>((PAGE_SIZES as readonly number[]).includes(savedSize) ? savedSize : 20);
/** The page shown, from 0. */
const current = ref(0);
const page = ref<TracesPage>();
const loading = ref(false);
const open = ref<number>();
const detail = ref<TraceDetail>();

const stack = computed(() => factory.value?.settings.models.stack ?? []);
const tiers = computed(() => factory.value?.settings.models.showAsTiers !== false);
const label = (model: string) => modelLabel(stack.value, model, tiers.value);

async function load() {
  loading.value = true;
  const result = await getTraces({ hours: hours.value, source: source.value, q: q.value.trim() || undefined, limit: size.value, offset: current.value * size.value });
  loading.value = false;
  if (result) page.value = result;
  if (open.value !== undefined) detail.value = await getTrace(open.value);
}
let timer: ReturnType<typeof setTimeout> | undefined;
const later = () => {
  clearTimeout(timer);
  timer = setTimeout(load, 250);
};
/** A new filter or page size starts again at the first page. */
watch([hours, source, size], () => (current.value === 0 ? void load() : (current.value = 0)));
watch(size, (n) => localStorage.setItem("tsf.tracesPageSize", String(n)));
watch(current, load);
watch(q, () => {
  current.value = 0;
  later();
});
watch(() => [factory.value?.spend.total, factory.value?.agent.status], later);
onMounted(load);

const pages = computed(() => Math.max(1, Math.ceil((page.value?.total ?? 0) / size.value)));
const first = computed(() => current.value * size.value + 1);
const last = computed(() => current.value * size.value + (page.value?.runs.length ?? 0));
/** The page buttons: the first, the last and the ones around the current page, with a gap where pages are skipped. */
const pageButtons = computed(() => {
  const n = pages.value;
  const c = current.value;
  const keep = [...new Set([0, c - 1, c, c + 1, n - 1])].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
  return keep.flatMap((i, k) => (k && i - keep[k - 1] > 1 ? ["gap" as const, i] : [i]));
});

async function toggle(id: number) {
  if (open.value === id) {
    open.value = undefined;
    return;
  }
  open.value = id;
  detail.value = undefined;
  detail.value = await getTrace(id);
}

const s = computed(() => page.value?.stats);
const maxModelCost = computed(() => Math.max(1e-9, ...(s.value?.byModel.map((m) => m.cost) ?? [0])));
const maxToolCalls = computed(() => Math.max(1, ...(s.value?.byTool.map((t) => t.calls) ?? [0])));
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Traces, costs and tokens</h3>
        <p>Every run of the agent: what started it, the model and tool steps, tokens and spend.</p>
      </div>
    </div>

    <div class="filters">
      <label class="search">
        <Search :size="15" />
        <input v-model="q" class="input" placeholder="Search prompts, answers and tools" aria-label="Search traces" />
      </label>
      <div class="segmented" role="radiogroup" aria-label="Time range">
        <button v-for="r in RANGES" :key="r.label" :class="{ on: hours === r.hours }" @click="hours = r.hours">{{ r.label }}</button>
      </div>
      <div class="segmented" role="radiogroup" aria-label="Source">
        <button v-for="o in SOURCES" :key="o.label" :class="{ on: source === o.value }" @click="source = o.value">{{ o.label }}</button>
      </div>
      <LoaderCircle v-if="loading" :size="16" class="spin faint" />
    </div>

    <div v-if="s" class="stats">
      <div class="stat accent"><div class="label">Spend</div><div class="value">{{ usd(s.cost) }}</div><div class="note">{{ s.runs }} runs</div></div>
      <div class="stat">
        <div class="label">Tokens in</div>
        <div class="value">{{ tokens(s.tokens.input + s.tokens.cacheRead + s.tokens.cacheWrite) }}</div>
        <div class="note">{{ tokens(s.tokens.cacheRead) }} from cache</div>
      </div>
      <div class="stat"><div class="label">Tokens out</div><div class="value">{{ tokens(s.tokens.output) }}</div><div class="note">answers and thinking</div></div>
      <div class="stat"><div class="label">Tool calls</div><div class="value">{{ s.toolCalls }}</div><div class="note">{{ s.byTool.length }} tools used</div></div>
      <div class="stat"><div class="label">Errors</div><div class="value" :class="{ bad: s.errors }">{{ s.errors }}</div><div class="note">models and tools</div></div>
      <div class="stat"><div class="label">Avg run</div><div class="value">{{ duration(s.avgDurationMs) || "0s" }}</div><div class="note">start to answer</div></div>
    </div>

    <div v-if="s && (s.byModel.length || s.byTool.length)" class="breakdowns">
      <div class="breakdown">
        <h4 class="eyebrow">Spend by model</h4>
        <div v-for="m in s.byModel" :key="m.model" class="brow">
          <span><TierBadge v-if="tiers && gradeOf(stack, m.model)" :grade="gradeOf(stack, m.model)!" /><span v-else class="mono" style="font-size: calc(12px * var(--text-scale))">{{ label(m.model) }}</span></span>
          <span class="track"><span :style="{ width: `${(100 * m.cost) / maxModelCost}%` }" /></span>
          <span class="n">{{ usd(m.cost) }}</span>
        </div>
      </div>
      <div class="breakdown">
        <h4 class="eyebrow">Calls by tool</h4>
        <div v-for="t in s.byTool.slice(0, 8)" :key="t.name" class="brow">
          <span class="mono" style="font-size: calc(12px * var(--text-scale))">{{ t.name }}</span>
          <span class="track"><span :style="{ width: `${(100 * t.calls) / maxToolCalls}%` }" /></span>
          <span class="n">{{ t.calls }}<template v-if="t.errors">, <span class="bad">{{ t.errors }} failed</span></template></span>
        </div>
        <p v-if="!s.byTool.length" class="faint" style="font-size: calc(13px * var(--text-scale)); margin: 0">No tool calls in this range</p>
      </div>
    </div>

    <table v-if="page?.runs.length" class="runs">
      <colgroup>
        <col style="width: 40px" /><col style="width: 84px" /><col style="width: 150px" /><col /><col style="width: 168px" />
        <col style="width: 56px" /><col style="width: 72px" /><col style="width: 86px" /><col style="width: 70px" />
      </colgroup>
      <thead>
        <tr><th /><th>When</th><th>From</th><th>Prompt</th><th>Model</th><th class="num">Tools</th><th class="num">Tokens</th><th class="num">Cost</th><th class="num">Time</th></tr>
      </thead>
      <tbody>
        <template v-for="run in page.runs" :key="run.id">
          <tr class="run" :class="{ open: open === run.id }" @click="toggle(run.id)">
            <td>
              <LoaderCircle v-if="run.status === 'running'" :size="14" class="spin accent" />
              <CircleAlert v-else-if="run.status === 'error'" :size="14" class="bad" />
              <Square v-else-if="run.status === 'aborted'" :size="13" class="faint" />
              <Check v-else :size="14" class="ok" />
            </td>
            <td class="muted" style="white-space: nowrap">{{ ago(run.startedAt) }}</td>
            <td><span class="chip" :class="{ accent: run.source !== 'chat' }">{{ run.source === "chat" ? "You" : `${SOURCE_LABEL[run.source]} ${run.label}` }}</span></td>
            <td class="prompt-cell" :title="run.prompt">{{ run.prompt }}</td>
            <td style="white-space: nowrap">
              <TierBadge v-if="tiers && run.models[0] && gradeOf(stack, run.models[0])" :grade="gradeOf(stack, run.models[0])!" />
              <span v-else class="mono faint" style="font-size: calc(12px * var(--text-scale))">{{ run.models.map(label).join(", ") }}</span>
            </td>
            <td class="num">{{ run.toolCalls }}</td>
            <td class="num">{{ tokens(run.tokens.input + run.tokens.cacheRead + run.tokens.cacheWrite + run.tokens.output) }}</td>
            <td class="num">{{ usd(run.cost) }}</td>
            <td class="num muted">{{ duration(run.endedAt - run.startedAt) }}</td>
          </tr>
          <tr v-if="open === run.id">
            <td colspan="9" class="steps-cell" style="padding: 0">
              <div class="steps">
                <div v-if="!detail" class="muted" style="padding: 12px 0"><LoaderCircle :size="14" class="spin" /></div>
                <template v-else>
                  <div v-for="step in detail.steps" :key="step.id" class="step">
                    <span>
                      <Wrench v-if="step.kind === 'tool'" :size="14" :class="step.isError ? 'bad' : 'faint'" />
                      <ChevronRight v-else :size="14" :class="step.isError ? 'bad' : 'accent'" />
                    </span>
                    <span class="what">
                      <template v-if="step.kind === 'model'">{{ label(step.name) }}</template>
                      <template v-else>{{ step.name }}</template>
                    </span>
                    <span class="preview">{{ relativeDates(`${step.args ? `${step.args}\n` : ""}${step.preview}`) }}</span>
                    <span class="figures">
                      <template v-if="step.tokens">{{ tokens(step.tokens.input + step.tokens.cacheRead) }} in {{ tokens(step.tokens.output) }} out<br />{{ usd(step.cost) }}<br /></template>
                      {{ duration(step.durationMs) }}
                    </span>
                  </div>
                  <div v-if="!detail.steps.length" class="muted" style="padding: 12px 0">No steps yet.</div>
                </template>
              </div>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
    <div v-else-if="page" class="empty" style="height: auto; padding: 64px 0">
      <h2 style="font-size: calc(18px * var(--text-scale))">No runs here</h2>
      <p>Message the agent or run a cron job, then come back.</p>
    </div>
    <div v-if="page && page.total" class="pager">
      <span class="faint">{{ first }} to {{ last }} of {{ page.total }} runs</span>
      <span class="spacer" />
      <div class="segmented" role="radiogroup" aria-label="Runs per page">
        <button v-for="n in PAGE_SIZES" :key="n" role="radio" :aria-checked="size === n" :class="{ on: size === n }" @click="size = n">{{ n }}</button>
      </div>
      <div class="pages">
        <button class="btn small ghost" :disabled="current === 0" @click="current--"><ChevronLeft :size="14" />Previous</button>
        <template v-for="(p, i) in pageButtons" :key="`${i}-${p}`">
          <span v-if="p === 'gap'" class="faint gap">…</span>
          <button v-else class="btn small" :class="{ primary: p === current }" :aria-current="p === current ? 'page' : undefined" @click="current = p">{{ p + 1 }}</button>
        </template>
        <button class="btn small ghost" :disabled="current >= pages - 1" @click="current++">Next<ChevronRight :size="14" /></button>
      </div>
    </div>
  </div>
</template>
