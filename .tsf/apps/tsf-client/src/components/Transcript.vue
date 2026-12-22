<script setup lang="ts">
// The conversation: your messages, cron runs and page buttons as inputs; the agent's text, thinking and tool calls.
// A compaction that starts shows as a divider where the conversation stood, until the compacted context replaces it.
// Sticks to the bottom while new work streams in, unless you scrolled up to read.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ArrowDown, Brain, CalendarClock, ChevronRight, GitFork, LayoutDashboard, LoaderCircle, MessagesSquare, Workflow } from "@lucide/vue";
import { sourceLabel, type InputSource, type ToolCallView, type ToolSummary } from "@tsf/shared";
import ToolCall from "./ToolCall.vue";
import ToolSummaryRow from "./ToolSummaryRow.vue";
import { markdown } from "../lib/markdown";
import { highlightMentions } from "../lib/mentions";
import { accentOf, agent, factory, summaries, ui } from "../lib/store";

const scroller = ref<HTMLElement>();
const inner = ref<HTMLElement>();
/** Follow new content to the bottom. Only scrolling up yourself turns it off; reaching the bottom again turns it on. */
const atBottom = ref(true);
const items = computed(() => agent.value.items);
const keyOf = (item: { kind: string; id: unknown }) => `${item.kind}:${item.id}`;

const SOURCE_ICON = { answer: MessagesSquare, cron: CalendarClock, page: LayoutDashboard, subagent: GitFork, job: Workflow, team: MessagesSquare } as const;
/** A team message's chip wears its sender's accent. */
const teamAccent = (source: InputSource) => {
  const accent = source.type === "team" && source.from ? accentOf(source.from) : undefined;
  return accent ? { "--chip": accent } : {};
};
/** Inputs from a schedule, a job, a subagent or a teammate carry long prompts: they start collapsed to their first line. */
const collapses = (source?: InputSource) => !!source && source.type !== "page";

// Tool Summary: a finished summary stands in for the calls it covers, at the place of its first call.
const summarizing = computed(() => factory.value?.extensions.some((e) => e.name === "tool-summary" && e.enabled) ?? false);
const callViews = computed(() => {
  const map = new Map<string, ToolCallView>();
  for (const item of items.value) {
    if (item.kind === "tool") map.set(item.call.callId, item.call);
    else if (item.kind === "assistant") for (const b of item.blocks) if (b.type === "tool") map.set(b.call.callId, b.call);
  }
  return map;
});
const ready = (s: ToolSummary) => s.callIds.every((id) => ["done", "error"].includes(callViews.value.get(id)?.status ?? "done"));
const summaryFor = (callId: string) => {
  const s = summarizing.value ? summaries.get(callId) : undefined;
  return s && ready(s) ? s : undefined;
};
const summaryCalls = (s: ToolSummary) => s.callIds.map((id) => callViews.value.get(id)).filter((c): c is ToolCallView => !!c);

// Each running compaction is marked after the item that was last when it started.
const startedAfter = ref(new Map<number, string | undefined>());
watch(
  () => agent.value.compactions.map((c) => c.taskId).join(","),
  () => {
    const running = new Set(agent.value.compactions.map((c) => c.taskId));
    const next = new Map([...startedAfter.value].filter(([id]) => running.has(id)));
    const last = items.value.filter((i) => !(i.kind === "assistant" && i.streaming)).at(-1);
    for (const id of running) if (!next.has(id)) next.set(id, last ? keyOf(last) : undefined);
    startedAfter.value = next;
  },
  { immediate: true },
);
const compactionsAfter = (key: string) => agent.value.compactions.filter((c) => startedAfter.value.get(c.taskId) === key);
/** Running compactions whose item is gone from view show at the end. */
const compactionsAtEnd = computed(() => {
  const keys = new Set(items.value.map(keyOf));
  return agent.value.compactions.filter((c) => !keys.has(startedAfter.value.get(c.taskId) ?? ""));
});
const compactionText = (blocking: boolean) =>
  blocking ? "Compaction started. The next request waits for the summary." : "Background compaction started. The agent keeps working.";

/** Settings > Model: thinking opens in full, shows as a closed entry, or hides. */
const thinking = computed(() => factory.value?.settings.models.thinkingDisplay ?? "entry");
const waiting = computed(() => agent.value.running && !agent.value.generating && !items.value.some((i) => i.kind === "tool" || (i.kind === "assistant" && i.streaming)));

/** Cron kick-offs start collapsed: the job and its first line. A click opens the full prompt. */
const openCron = ref(new Set<string>());
function toggleCron(key: string) {
  const next = new Set(openCron.value);
  if (!next.delete(key)) next.add(key);
  openCron.value = next;
}
/** The first line of the job's own prompt (under "## Job"), else the first line that is not a heading. */
function cronSummary(text: string): string {
  const lines = text.split("\n").map((l) => l.trim());
  const job = lines.findIndex((l) => /^##\s+Job\b/i.test(l));
  const pick = (from: number) => lines.slice(from).find((l) => l && !l.startsWith("#") && !l.startsWith("-"));
  return ((job >= 0 ? pick(job + 1) : undefined) ?? pick(0) ?? "").replace(/[*_`]/g, "");
}

/** With Show Cron Runs on: each job's skipped scheduled runs since it last fired, as one line at the end. */
const skipped = computed(() => (factory.value?.settings.showCronRuns ? (factory.value?.cron ?? []).filter((j) => j.enabled && j.skipped) : []));
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const cache = new Map<string, string>();
function html(text: string): string {
  let out = cache.get(text);
  if (out === undefined) {
    out = highlightMentions(markdown(text));
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
    cache.set(text, out);
  }
  return out;
}

let lastTop = 0;
function onScroll() {
  const el = scroller.value!;
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
  if (el.scrollTop < lastTop - 2 && gap > 2) atBottom.value = false;
  else if (gap < 24) atBottom.value = true;
  lastTop = el.scrollTop;
}
function toBottom(smooth = true) {
  const el = scroller.value;
  if (!el) return;
  atBottom.value = true;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "instant" });
}
// Any growth of the conversation (a new message, streaming text, thinking or a tool result opening, highlighted code)
// keeps the bottom in view, before the frame paints.
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(() => atBottom.value && toBottom(false));
  if (inner.value) observer.observe(inner.value);
  if (scroller.value) observer.observe(scroller.value);
  toBottom(false);
});
onUnmounted(() => observer?.disconnect());
// A member switch swaps the whole conversation, so the scroll it causes is not the engineer scrolling up: open the new
// member at its newest message and keep following it while its items load.
watch(
  () => ui.switched,
  () => {
    lastTop = 0;
    atBottom.value = true;
    void nextTick(() => toBottom(false));
  },
);
</script>

<template>
  <div ref="scroller" class="transcript" @scroll="onScroll">
    <div ref="inner" class="transcript-inner">
      <div v-if="agent.ready && !items.length" class="empty" style="height: auto; padding: 64px 0">
        <h2 style="font-size: calc(18px * var(--text-scale))">Your factory agent is ready</h2>
        <p>Ask about this codebase, have it build a page, or give it a job to run on a schedule.</p>
      </div>
      <template v-for="item in items" :key="`${item.kind}:${item.id}`">
        <div v-if="item.kind === 'user'" class="msg user" :class="{ 'from-source': item.source }">
          <div v-if="item.source" class="source">
            <span class="chip accent" :class="{ 'role-chip': item.source.type === 'team' }" :style="teamAccent(item.source)">
              <component :is="SOURCE_ICON[item.source.type]" :size="13" />
              {{ sourceLabel(item.source) }}
            </span>
          </div>
          <template v-if="collapses(item.source)">
            <button
              class="cron-entry"
              :aria-expanded="openCron.has(keyOf(item))"
              :title="openCron.has(keyOf(item)) ? 'Hide the prompt' : 'Show the full prompt'"
              @click="toggleCron(keyOf(item))"
            >
              <ChevronRight :size="14" class="chevron" :class="{ open: openCron.has(keyOf(item)) }" />
              <span class="summary">{{ cronSummary(item.text) }}</span>
            </button>
            <div v-if="openCron.has(keyOf(item))" class="prose cron-text" v-html="html(item.text)" />
          </template>
          <span v-else-if="item.text" class="text">{{ item.text }}</span>
          <div v-if="item.images?.length" class="msg-images">
            <a v-for="src in item.images" :key="src" :href="src" target="_blank" rel="noopener"><img :src="src" alt="Attached image" /></a>
          </div>
        </div>
        <div v-else-if="item.kind === 'assistant'" class="msg agent" :class="{ streaming: item.streaming }">
          <template v-for="(block, i) in item.blocks" :key="i">
            <div v-if="block.type === 'text'" class="prose" v-html="html(block.text)" />
            <details
              v-else-if="block.type === 'thinking' && thinking !== 'hide'"
              :key="`${i}-${thinking}`"
              class="thinking"
              :class="{ live: item.streaming && i === item.blocks.length - 1 }"
              :open="thinking === 'full'"
            >
              <summary><Brain :size="13" /><span class="label">Thinking</span></summary>
              <div class="body">{{ block.text }}</div>
            </details>
            <template v-else-if="block.type === 'tool'">
              <ToolSummaryRow v-if="summaryFor(block.call.callId)?.callIds[0] === block.call.callId" :summary="summaryFor(block.call.callId)!" :calls="summaryCalls(summaryFor(block.call.callId)!)" />
              <ToolCall v-else-if="!summaryFor(block.call.callId)" :call="block.call" />
            </template>
          </template>
          <div v-if="item.error" class="error">{{ item.error }}</div>
        </div>
        <ToolCall v-else-if="item.kind === 'tool'" :call="item.call" />
        <div v-else class="msg event">{{ item.text }}</div>
        <div v-for="c in compactionsAfter(keyOf(item))" :key="`compacting-${c.taskId}`" class="msg event live">
          <LoaderCircle :size="13" class="spin" />{{ compactionText(c.blocking) }}
        </div>
      </template>
      <div v-for="c in compactionsAtEnd" :key="`compacting-${c.taskId}`" class="msg event live">
        <LoaderCircle :size="13" class="spin" />{{ compactionText(c.blocking) }}
      </div>
      <div v-for="job in skipped" :key="`skip:${job.id}`" class="msg user from-source cron-skip">
        <div class="source">
          <span class="chip"><CalendarClock :size="13" />Cron {{ job.name }}</span>
        </div>
        <button class="cron-entry" :aria-expanded="openCron.has(`skip:${job.id}`)" title="Show the job's prompt" @click="toggleCron(`skip:${job.id}`)">
          <ChevronRight :size="14" class="chevron" :class="{ open: openCron.has(`skip:${job.id}`) }" />
          <span class="summary">Skipped at {{ clock(job.skipped!.at) }}: {{ job.skipped!.reason }}{{ job.skipped!.count > 1 ? `, ${job.skipped!.count} in a row` : "" }}</span>
        </button>
        <div v-if="openCron.has(`skip:${job.id}`)" class="prose cron-text" v-html="html(job.prompt)" />
      </div>
      <div v-if="waiting" class="msg agent muted" style="display: flex; align-items: center; gap: 10px; font-size: calc(13px * var(--text-scale))">
        <LoaderCircle :size="15" class="spin accent" />Working
      </div>
      <div v-if="agent.retry" class="msg agent warn" style="font-size: calc(13px * var(--text-scale))">Retrying after a provider error: {{ agent.retry.error }}</div>
    </div>
  </div>
  <Transition name="fade">
    <button v-if="!atBottom" class="btn small jump" @click="toBottom()"><ArrowDown :size="14" />Latest</button>
  </Transition>
</template>
