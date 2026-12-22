<script setup lang="ts">
// Settings > Team > Conversations: every conversation on the team, the archived ones too. Archive takes one out of the
// Lead's list; Unarchive brings it back; Open shows it in the center. The Lead does the same with team_conversations,
// the CLI with tsf conversations archive and unarchive.
import { computed, onMounted, ref, watch } from "vue";
import { Archive, ArchiveRestore, MessagesSquare, Search, SquareArrowOutUpRight } from "@lucide/vue";
import { type Conversation } from "@tsf/shared";
import { ago } from "../../lib/clock";
import RoleChip from "../team/RoleChip.vue";
import { archiveConversation, conversations, listConversations, roleOf, showConversation } from "../../lib/store";

const all = ref<Conversation[]>([]);
const filter = ref<"all" | "active" | "archived">("all");
const q = ref("");

async function load() {
  all.value = (await listConversations("include")) ?? [];
}
onMounted(load);
// The Lead's list moves with the team stream: reload when it changes.
watch(conversations, load);

const rows = computed(() => {
  const needle = q.value.trim().toLowerCase();
  return all.value.filter(
    (c) =>
      (filter.value === "all" || (filter.value === "archived") === !!c.archivedAt) &&
      (!needle || c.title.toLowerCase().includes(needle) || c.id.toLowerCase() === needle || (c.summary ?? "").toLowerCase().includes(needle) || (c.last?.text ?? "").toLowerCase().includes(needle)),
  );
});
const count = (f: "all" | "active" | "archived") => (f === "all" ? all.value.length : all.value.filter((c) => (f === "archived") === !!c.archivedAt).length);

async function toggle(c: Conversation) {
  if (await archiveConversation(c.id, !c.archivedAt)) await load();
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Conversations</h3>
        <p>Every conversation on the team. Archive takes one out of the Lead's list; it stays here, and a new message brings it back.</p>
      </div>
    </div>
    <div class="lead-conv-tools">
      <div class="segmented" role="radiogroup" aria-label="Show">
        <button v-for="f in ['all', 'active', 'archived'] as const" :key="f" :class="{ on: filter === f }" :aria-checked="filter === f" role="radio" @click="filter = f">
          {{ f[0].toUpperCase() + f.slice(1) }} <span class="faint">{{ count(f) }}</span>
        </button>
      </div>
      <label class="lead-conv-search"><Search :size="14" class="faint" /><input v-model="q" class="input" placeholder="Search titles, summaries and messages" aria-label="Search conversations" /></label>
    </div>
    <div v-if="!rows.length" class="empty" style="height: auto; padding: 56px 0">
      <span class="glyph"><MessagesSquare :size="28" /></span>
      <h2 style="font-size: calc(18px * var(--text-scale))">{{ all.length ? "Nothing matches" : "No conversations yet" }}</h2>
      <p>{{ all.length ? "Try another filter or search." : "Ask the Lead to get the team working." }}</p>
    </div>
    <div class="lead-conv-rows">
      <article v-for="c in rows" :key="c.id" class="lead-conv-row" :class="{ archived: !!c.archivedAt }">
        <div class="lead-conv-main">
          <div class="lead-conv-title">
            <span class="mono faint">{{ c.id }}</span>
            <strong>{{ c.title }}</strong>
            <span v-if="c.archivedAt" class="chip small">archived {{ ago(c.archivedAt) }}</span>
          </div>
          <div class="lead-conv-sub">
            <RoleChip v-for="p in c.participants" :id="p" :key="p" />
            <span class="faint small">{{ c.status }}, {{ c.kind }}, {{ c.messageCount }} {{ c.messageCount === 1 ? "message" : "messages" }}, {{ ago(c.updatedAt) }}</span>
          </div>
          <p class="lead-conv-text">{{ c.summary ?? (c.last ? `${roleOf(c.last.from)}: ${c.last.text}` : "") }}</p>
        </div>
        <div class="lead-conv-actions">
          <button class="btn small ghost" @click="showConversation(c.id)"><SquareArrowOutUpRight :size="13" />Open</button>
          <button class="btn small ghost" @click="toggle(c)">
            <component :is="c.archivedAt ? ArchiveRestore : Archive" :size="13" />{{ c.archivedAt ? "Unarchive" : "Archive" }}
          </button>
        </div>
      </article>
    </div>
  </div>
</template>
