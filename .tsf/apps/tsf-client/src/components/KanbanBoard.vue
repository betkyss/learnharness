<script setup lang="ts">
// The Kanban board in the left panel: compact status-grouped list or scrollable columns, quick ticket creator,
// status badges, subtask progress, proof count and live MacBook pending-deploy indicator.
import { computed, nextTick, ref, watch } from "vue";
import { CheckSquare, Clock, GitBranch, Image as ImageIcon, Laptop, Plus, ShieldAlert, Sparkles } from "@lucide/vue";
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  type TicketMeta,
  type TicketPriority,
  type TicketStatus,
} from "@tsf/shared";
import BarPulse from "./BarPulse.vue";
import NavItems from "./NavItems.vue";
import { createTicket, factory, openSettings, openTicket, ticketsInOrder, toast, ui } from "../lib/store";

const allTickets = computed(() => factory.value?.tickets ?? []);
const deploy = computed(() => factory.value?.deployTarget);
const orderIndex = computed(() => new Map(ticketsInOrder(factory.value).map((id, i) => [id, i + 1])));

const groups = computed(() =>
  TICKET_STATUSES.map((status) => ({
    status,
    label: TICKET_STATUS_LABELS[status],
    items: allTickets.value.filter((t) => t.status === status),
  })),
);

const visibleListGroups = computed(() => groups.value.filter((g) => g.items.length > 0));

const adding = ref(false);
const titleInput = ref<HTMLInputElement>();
const draft = ref<{ title: string; priority: TicketPriority; status: TicketStatus; description: string }>({
  title: "",
  priority: "normal",
  status: "queue",
  description: "",
});
const busy = ref(false);

async function openCreator() {
  adding.value = true;
  draft.value = { title: "", priority: "normal", status: "queue", description: "" };
  await nextTick();
  titleInput.value?.focus();
}

watch(
  () => ui.newTicket,
  (n) => {
    if (n) void openCreator();
  },
);

async function submit() {
  const title = draft.value.title.trim();
  if (!title || busy.value) return;
  busy.value = true;
  const created = await createTicket({
    title,
    priority: draft.value.priority,
    status: draft.value.status,
    description: draft.value.description.trim(),
  });
  busy.value = false;
  if (created) {
    adding.value = false;
    toast(`Added ticket ${created.title}`, "ok");
  }
}

function badgeFor(t: TicketMeta): { text: string; tone: string } | undefined {
  if (t.status === "done") {
    return t.deployedCommit ? { text: `Deployed ${t.deployedCommit.slice(0, 7)}`, tone: "ok" } : undefined;
  }
  if (t.status === "pending_deploy") return { text: "Waiting MacBook", tone: "warn" };
  if (t.learningRunId) return { text: "Разрешить анализ?", tone: "warn" };
  if (t.gateKind === "command") {
    if (t.gateStatus === "pending") return { text: "Подтвердить команду", tone: "warn" };
    if (t.gateStatus === "running") return { text: "Команда выполняется", tone: "accent" };
    return undefined;
  }
  if (t.localCommitStatus) {
    return { text: t.localCommitStatus === "pending" ? "Локальные правки" : "Слияние приостановлено", tone: "warn" };
  }
  if (t.gateStatus === "pending") {
    return t.gateKind === "question"
      ? { text: "Waiting for answers", tone: "warn" }
      : { text: "Needs approval", tone: "warn" };
  }
  if (t.gateStatus === "answered" || (t.gateKind === "question" && t.gateStatus === "needs_work")) {
    return { text: "Answered", tone: "accent" };
  }
  if (t.gateStatus === "needs_work") return { text: "Needs work", tone: "bad" };
  return undefined;
}
</script>

<template>
  <div class="list-head">
    <BarPulse panel="list" />
    <span class="title">Board</span>
    <NavItems bar="pages" />
  </div>

  <div v-if="deploy && deploy.pendingCount > 0" class="board-deploy-strip" @click="openSettings('kanban')">
    <Laptop :size="14" :class="deploy.reachable ? 'ok' : 'warn'" />
    <span>{{ deploy.pendingCount }} awaiting deploy</span>
    <span class="spacer" />
    <span class="chip" :class="deploy.reachable ? 'ok' : 'warn'">{{ deploy.reachable ? "MacBook online" : "MacBook offline" }}</span>
  </div>

  <Transition name="fade">
    <form v-if="adding" class="ticket-creator" @submit.prevent="submit">
      <input
        ref="titleInput"
        v-model="draft.title"
        class="input"
        placeholder="Ticket title"
        maxlength="120"
        required
        @keydown.esc="adding = false"
      />
      <textarea
        v-model="draft.description"
        class="textarea"
        rows="3"
        placeholder="Goal, details, and Done when criteria (optional)"
        @keydown.meta.enter.prevent="submit"
        @keydown.ctrl.enter.prevent="submit"
      />
      <div class="creator-row">
        <select v-model="draft.priority" class="select small-select" aria-label="Priority">
          <option v-for="p in TICKET_PRIORITIES" :key="p" :value="p">{{ p }}</option>
        </select>
        <select v-model="draft.status" class="select small-select" aria-label="Initial column">
          <option value="queue">Queue</option>
          <option value="plan">Plan</option>
          <option value="in_progress">In Progress</option>
        </select>
        <span class="spacer" />
        <button type="button" class="btn small ghost" @click="adding = false">Cancel</button>
        <button type="submit" class="btn small primary" :disabled="!draft.title.trim() || busy">Add</button>
      </div>
    </form>
  </Transition>

  <div v-if="!allTickets.length" class="board-empty">
    <Sparkles :size="24" class="faint" />
    <p>No tickets on the board yet.</p>
    <button class="btn primary small" @click="openCreator"><Plus :size="14" />New ticket</button>
  </div>

  <div v-else-if="ui.boardView === 'columns'" class="kanban-columns">
    <section v-for="group in groups" :key="group.status" class="kanban-col">
      <header class="kanban-col-head">
        <span class="status-dot" :class="`st-${group.status}`" />
        <span class="eyebrow">{{ group.label }}</span>
        <span class="count">{{ group.items.length }}</span>
      </header>
      <div class="kanban-col-body">
        <button
          v-for="t in group.items"
          :key="t.id"
          class="ticket-card"
          :class="{ on: ui.activeTicket === t.id, unread: ui.updatedTickets.includes(t.id) }"
          @click="openTicket(t.id)"
        >
          <div class="ticket-card-top">
            <span class="priority-dot" :class="`pr-${t.priority}`" :title="`Priority ${t.priority}`" />
            <span class="ticket-title">{{ t.title }}</span>
            <kbd v-if="(orderIndex.get(t.id) ?? 99) <= 9" class="ticket-key">{{ orderIndex.get(t.id) }}</kbd>
          </div>
          <div class="ticket-card-meta">
            <span v-if="t.planTotal" class="meta-pill"><CheckSquare :size="12" />{{ t.planDone }}/{{ t.planTotal }}</span>
            <span v-if="t.proofCount" class="meta-pill"><ImageIcon :size="12" />{{ t.proofCount }}</span>
            <span v-if="t.branch" class="meta-pill mono"><GitBranch :size="12" />{{ t.branch.replace(/^tsf\//, "") }}</span>
            <span v-if="badgeFor(t)" class="chip mini" :class="badgeFor(t)!.tone">
              <ShieldAlert v-if="t.gateStatus === 'pending'" :size="11" />
              <Clock v-else-if="t.status === 'pending_deploy'" :size="11" />
              {{ badgeFor(t)!.text }}
            </span>
          </div>
        </button>
      </div>
    </section>
  </div>

  <div v-else class="kanban-list">
    <section v-for="group in visibleListGroups" :key="group.status" class="kanban-group">
      <header class="kanban-group-head">
        <span class="status-dot" :class="`st-${group.status}`" />
        <span class="eyebrow">{{ group.label }}</span>
        <span class="count">{{ group.items.length }}</span>
      </header>
      <button
        v-for="t in group.items"
        :key="t.id"
        class="ticket-row"
        :class="{ on: ui.activeTicket === t.id, unread: ui.updatedTickets.includes(t.id) }"
        @click="openTicket(t.id)"
      >
        <span class="priority-dot" :class="`pr-${t.priority}`" :title="`Priority ${t.priority}`" />
        <div class="ticket-row-main">
          <div class="ticket-row-line">
            <span class="ticket-title">{{ t.title }}</span>
            <span v-if="ui.updatedTickets.includes(t.id)" class="unread-dot" aria-label="Updated" />
          </div>
          <div class="ticket-card-meta">
            <span v-if="t.planTotal" class="meta-pill"><CheckSquare :size="12" />{{ t.planDone }}/{{ t.planTotal }}</span>
            <span v-if="t.proofCount" class="meta-pill"><ImageIcon :size="12" />{{ t.proofCount }}</span>
            <span v-if="badgeFor(t)" class="chip mini" :class="badgeFor(t)!.tone">{{ badgeFor(t)!.text }}</span>
          </div>
        </div>
        <kbd v-if="(orderIndex.get(t.id) ?? 99) <= 9" class="ticket-key">{{ orderIndex.get(t.id) }}</kbd>
      </button>
    </section>
  </div>
</template>
