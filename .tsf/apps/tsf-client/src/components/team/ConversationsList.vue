<script setup lang="ts">
// The Lead's list: every conversation on the team that is not archived, newest activity first. Each row: its id and
// title with how long ago; the last message (or, once closed, its summary); then who is in it, and its status, kind and
// message count. The filter (all, open, waiting, done) is a nav bar item in this list's bar.
import { computed } from "vue";
import { MessageSquare, MessagesSquare, Scale, User, Users } from "@lucide/vue";
import { plainText } from "@tsf/shared";
import { ago } from "../../lib/clock";
import BarPulse from "../BarPulse.vue";
import NavItems from "../NavItems.vue";
import RoleChip from "./RoleChip.vue";
import { conversations, openConversation, roleOf, ui } from "../../lib/store";

const rows = computed(() => conversations.value.filter((c) => ui.conversationFilter === "all" || c.status === ui.conversationFilter));
</script>

<template>
  <div class="list">
    <div class="list-head">
      <BarPulse panel="list" />
      <span class="title">Conversations</span>
      <NavItems bar="pages" />
    </div>
    <div class="tree conv-list" role="list" aria-label="Conversations">
      <button
        v-for="c in rows"
        :key="c.id"
        class="conv-row"
        :class="{ on: c.id === ui.activeConversation, done: c.status === 'done' }"
        role="listitem"
        @click="openConversation(c.id)"
      >
        <span class="conv-top">
          <span class="conv-id mono">{{ c.id }}</span>
          <span class="conv-title">{{ c.title }}</span>
          <span v-if="c.decisionsOpen" class="decide-chip" :title="`${c.decisionsOpen} ${c.decisionsOpen === 1 ? 'decision waits' : 'decisions wait'} on you`"><Scale :size="11" />Decide</span>
          <span class="faint small" :data-at="c.updatedAt">{{ ago(c.updatedAt) }}</span>
        </span>
        <span v-if="c.summary || c.last" class="conv-last">
          <template v-if="c.status === 'done' && c.summary">{{ plainText(c.summary) }}</template>
          <template v-else-if="c.last"><strong>{{ roleOf(c.last.from) }}</strong> {{ plainText(c.last.text) }}</template>
        </span>
        <span class="conv-foot">
          <span class="conv-chips"><RoleChip v-for="p in c.participants" :id="p" :key="p" /></span>
          <span class="conv-meta">
            <span class="conv-status" :class="c.status"><span class="dot" />{{ c.status }}</span>
            <span class="conv-fact" :title="c.kind === 'group' ? 'Three or more agents' : 'Two agents'"><component :is="c.kind === 'group' ? Users : User" :size="12" />{{ c.kind }}</span>
            <span class="conv-fact" :title="`${c.messageCount} ${c.messageCount === 1 ? 'message' : 'messages'}`"><MessageSquare :size="12" />{{ c.messageCount }}</span>
          </span>
        </span>
      </button>
      <div v-if="!rows.length" class="tree-empty conv-empty">
        <MessagesSquare :size="16" />
        <span>{{ conversations.length ? `No ${ui.conversationFilter} conversations.` : "The team's conversations show up here." }}</span>
      </div>
    </div>
  </div>
</template>
