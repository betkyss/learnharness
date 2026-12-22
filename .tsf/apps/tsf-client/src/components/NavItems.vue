<script setup lang="ts">
// One nav bar's items, after its title: the visible items of `bar` in settings.json `navBars`, in order and at their
// width. Settings > Nav Bars arranges them; the agent does the same with tsf_settings.
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  Clock,
  Columns2,
  Columns3,
  FolderPlus,
  Laptop,
  List,
  LoaderCircle,
  MessageSquarePlus,
  Minimize2,
  PanelLeft,
  PanelRight,
  Plus,
  Settings,
  SquareDashed,
  WifiOff,
} from "@lucide/vue";
import { DEFAULT_NAV_BARS, duration, navItemInfo, navItemTab, tokens, until, usd, type NavBarId, type NavItemId } from "@tsf/shared";
import ContextBar from "./ContextBar.vue";
import CountUp from "./CountUp.vue";
import CoreFourIcon from "./CoreFourIcon.vue";
import JobRunner from "./JobRunner.vue";
import ModelPicker from "./ModelPicker.vue";
import ConversationFilter from "./team/ConversationFilter.vue";
import { keyLabel } from "../lib/hotkeys";
import { settingsTab } from "../lib/settings-tabs";
import {
  ask,
  closePage,
  compact,
  factory,
  openSettings,
  requestNewFolder,
  requestNewTicket,
  resetContext,
  setViewMode,
  toast,
  toggleBoardView,
  togglePanel,
  ui,
} from "../lib/store";

const props = defineProps<{ bar: NavBarId }>();
// An item for another kind of list (the Lead's conversation filter on a pages list) takes no room.
const items = computed(() =>
  (factory.value?.settings.navBars ?? DEFAULT_NAV_BARS)[props.bar].filter((n) => n.visible && (factory.value?.member.list === "kanban" || !["macbookStatus","boardView","modeSwitch","newTicket"].includes(n.id)) && (n.id !== "conversationFilter" || factory.value?.member.list === "conversations")),
);
/** The top bar's buttons are full size; the panel heads use small ones. */
const small = computed(() => props.bar !== "global");
const size = computed(() => (small.value ? 16 : 18));
/** Panel bar buttons carry a short label after the icon; the top bar keeps icons only. */
const labeled = small;

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval>;
onMounted(() => (timer = setInterval(() => (now.value = Date.now()), 15_000)));
onUnmounted(() => clearInterval(timer));

const agent = computed(() => factory.value?.agent);
const deploy = computed(() => factory.value?.deployTarget);
const hasActiveItem = computed(() => (ui.viewMode === "board" ? !!ui.activeTicket : !!ui.activePage));
const next = computed(() => (factory.value?.cron ?? []).filter((j) => j.nextRun).sort((a, b) => a.nextRun! - b.nextRun!)[0]);
const working = computed(() => ui.connection === "live" && agent.value && agent.value.status !== "idle");
const used = computed(() => {
  const c = factory.value?.agent.context;
  return c && c.window ? Math.round((c.tokens / c.window) * 100) : 0;
});

/** Usage items: the figure, how to write it, and the word after it. */
const count = (n: number) => String(Math.round(n));
const metric = (id: NavItemId): { value: number; format: (n: number) => string; unit: string } | undefined => {
  const f = factory.value;
  if (!f) return undefined;
  const t = f.today.tokens;
  const input = t.input + t.cacheRead + t.cacheWrite;
  switch (id) {
    case "spendTotal": return { value: f.spend.total, format: usd, unit: "all time" };
    case "runsToday": return { value: f.today.runs, format: count, unit: f.today.runs === 1 ? "run" : "runs" };
    case "toolCallsToday": return { value: f.today.toolCalls, format: count, unit: f.today.toolCalls === 1 ? "tool call" : "tool calls" };
    case "tokensIn": return { value: input, format: tokens, unit: "in" };
    case "tokensOut": return { value: t.output, format: tokens, unit: "out" };
    case "tokensTotal": return { value: input + t.output, format: tokens, unit: "tokens" };
    case "avgRun": return { value: f.today.avgDurationMs, format: (n) => (n ? duration(n) : "none"), unit: "avg run" };
    default: return undefined;
  }
};
const shortcut = (id: NavItemId) => settingsTab(navItemTab(id));

async function compactNow() {
  if (await compact()) toast("Compacting in the background", "ok");
}
async function newSession() {
  const ok = await ask({
    title: "Start a new session?",
    message: "The agent starts a new context and forgets this conversation. It stays stored in traces.",
    confirm: "New session",
  });
  if (!ok) return;
  if (await resetContext()) toast("New session started", "ok");
}
</script>

<template>
  <template v-for="(item, i) in items" :key="`${item.id}-${i}`">
    <span v-if="item.id === 'spacer'" class="bar-spacer" />
    <div v-else class="bar-item" :class="[`w-${item.width}`, `bar-${item.id}`]">
      <div v-if="item.id === 'status'" class="status" :class="{ working }" role="status">
        <template v-if="ui.connection === 'offline'">
          <WifiOff :size="15" class="warn" /><span>Reconnecting to the factory</span>
        </template>
        <template v-else-if="ui.connection === 'connecting' || !agent">
          <LoaderCircle :size="15" class="spin" /><span>Connecting</span>
        </template>
        <template v-else-if="working">
          <LoaderCircle :size="15" class="spin accent" />
          <span class="activity">{{ agent!.activity ?? "Working" }}</span>
          <span v-if="agent!.queued" class="chip">{{ agent!.queued }} queued</span>
        </template>
        <template v-else>
          <Clock :size="15" />
          <span>Idle</span>
          <span v-if="next" class="faint activity">{{ next.name }} {{ until(next.nextRun, now) }}</span>
        </template>
      </div>

      <button
        v-else-if="item.id === 'macbookStatus' && deploy"
        class="bar-chip chip"
        :class="deploy.deploying ? 'accent' : deploy.pendingCount ? (deploy.reachable ? 'ok' : 'warn') : ''"
        :title="`MacBook (${deploy.host}) deploy status (${keyLabel('kanban')})`"
        @click="openSettings('kanban')"
      >
        <LoaderCircle v-if="deploy.deploying" :size="13" class="spin" />
        <Laptop v-else :size="13" />
        <span v-if="deploy.deploying">Deploying</span>
        <span v-else-if="deploy.pendingCount">{{ deploy.pendingCount }} pending</span>
        <span v-else>{{ deploy.host }}</span>
      </button>

      <div v-else-if="item.id === 'modeSwitch'" class="segmented bar-mode-switch" role="tablist" aria-label="Workspace view">
        <button role="tab" :aria-selected="ui.viewMode === 'board'" :class="{ on: ui.viewMode === 'board' }" @click="setViewMode('board')">Board</button>
        <button role="tab" :aria-selected="ui.viewMode === 'pages'" :class="{ on: ui.viewMode === 'pages' }" @click="setViewMode('pages')">Pages</button>
      </div>

      <button
        v-else-if="item.id === 'boardView' && ui.viewMode === 'board'"
        class="icon-btn"
        :class="{ small }"
        :title="ui.boardView === 'list' ? 'Switch to columns view' : 'Switch to compact list view'"
        aria-label="Toggle board view"
        @click="toggleBoardView()"
      >
        <Columns2 v-if="ui.boardView === 'list'" :size="size" />
        <List v-else :size="size" />
      </button>

      <button
        v-else-if="item.id === 'newTicket' && ui.viewMode === 'board'"
        class="icon-btn"
        :class="{ small, labeled }"
        title="New ticket"
        aria-label="New ticket"
        @click="requestNewTicket()"
      >
        <Plus :size="size" /><span v-if="labeled" class="btn-label">New</span>
      </button>

      <span v-else-if="item.id === 'spend' && factory" class="spend" title="Spend today, from traces">
        <strong><CountUp :value="factory.spend.today" :format="usd" /></strong><span class="faint">today</span>
      </span>

      <JobRunner v-else-if="item.id === 'runJob'" :small="small" :size="size" />
      <template v-else-if="item.id === 'panels'">
        <button class="icon-btn" :class="{ on: ui.layout.list, small, labeled }" :title="`List (${keyLabel('list')})`" aria-label="Toggle the list" @click="togglePanel('list')">
          <PanelLeft :size="size" /><span v-if="labeled" class="btn-label">List</span>
        </button>
        <button class="icon-btn" :class="{ on: ui.layout.page, small, labeled }" :title="`Page (${keyLabel('page')})`" aria-label="Toggle the page" @click="togglePanel('page')">
          <Columns3 :size="size" /><span v-if="labeled" class="btn-label">Page</span>
        </button>
        <button class="icon-btn" :class="{ on: ui.layout.agent, small, labeled }" :title="`Agent (${keyLabel('agent')})`" aria-label="Toggle the agent" @click="togglePanel('agent')">
          <PanelRight :size="size" /><span v-if="labeled" class="btn-label">Agent</span>
        </button>
      </template>

      <button v-else-if="item.id === 'settings'" class="icon-btn" :class="{ small, labeled }" :title="`Settings (${keyLabel('settings')})`" aria-label="Settings" @click="openSettings()">
        <Settings :size="size" /><span v-if="labeled" class="btn-label">Settings</span>
      </button>

      <button
        v-else-if="item.id === 'unselect'"
        class="icon-btn"
        :class="{ small, labeled }"
        :title="`Unselect (${keyLabel('unfocus')})`"
        :aria-label="factory?.member.list === 'conversations' ? 'Close the open conversation' : 'Unselect the open page'"
        :disabled="factory?.member.list === 'conversations' ? !ui.activeConversation : !ui.activePage"
        @click="closePage()"
      >
        <SquareDashed :size="size" /><span v-if="labeled" class="btn-label">Unselect</span>
      </button>

      <ConversationFilter v-else-if="item.id === 'conversationFilter' && factory?.member.list === 'conversations'" />
      <button v-else-if="item.id === 'newFolder' && factory?.member.id !== 'analyst' && ui.viewMode === 'pages' && factory?.settings.pages.folders !== false" class="icon-btn" :class="{ small, labeled }" title="New folder" aria-label="New folder" @click="requestNewFolder()">
        <FolderPlus :size="size" /><span v-if="labeled" class="btn-label">New folder</span>
      </button>

      <ModelPicker v-else-if="item.id === 'model'" />

      <span v-else-if="metric(item.id)" class="spend metric" :title="navItemInfo(item.id).description">
        <strong><CountUp :value="metric(item.id)!.value" :format="metric(item.id)!.format" /></strong><span class="faint">{{ metric(item.id)!.unit }}</span>
      </span>

      <button
        v-else-if="shortcut(item.id)"
        class="icon-btn"
        :class="{ small, labeled }"
        :title="`${shortcut(item.id)!.label} (${keyLabel(shortcut(item.id)!.hotkey)})`"
        :aria-label="`Open ${shortcut(item.id)!.label}`"
        @click="openSettings(shortcut(item.id)!.id)"
      >
        <CoreFourIcon v-if="shortcut(item.id)!.part" :part="shortcut(item.id)!.part" :size="size + 2" />
        <component :is="shortcut(item.id)!.icon" v-else :size="size" />
        <span v-if="labeled" class="btn-label">{{ shortcut(item.id)!.label }}</span>
      </button>

      <button v-else-if="item.id === 'compact'" class="icon-btn" :class="{ small, labeled }" title="Compact now" aria-label="Compact now" @click="compactNow">
        <Minimize2 :size="size" /><span v-if="labeled" class="btn-label">Compact</span>
      </button>

      <button v-else-if="item.id === 'context' && agent" class="bar-chip chip" :title="`Context (${keyLabel('context')})`" @click="openSettings('context')">
        {{ used }}% context
      </button>

      <ContextBar v-else-if="item.id === 'contextBar' && agent" />

      <button v-else-if="item.id === 'newSession'" class="icon-btn" :class="{ small, labeled }" title="New session" aria-label="New session" @click="newSession">
        <MessageSquarePlus :size="size" /><span v-if="labeled" class="btn-label">New session</span>
      </button>
    </div>
  </template>
</template>
