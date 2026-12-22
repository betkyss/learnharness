<script setup lang="ts">
// The Lead's center: the open conversation as a chat room. Each message carries its sender's role chip in the sender's
// accent, its text with @mentions in the mentioned member's accent, and its refs as links that switch to that member and
// open the item. The head shows who is in it, its status, Rename and Close. The composer posts as the Engineer: @ opens
// the member picker, and a message reaches who it mentions (@all: everyone), or with no mention everyone in it.
import { computed, nextTick, ref, watch } from "vue";
import { Archive, ArchiveRestore, Check, MessagesSquare, Pencil, RotateCcw, Send, Users } from "@lucide/vue";
import { ENGINEER, mentionHandle, parseMentions } from "@tsf/shared";
import { ago } from "../../lib/clock";
import BarPulse from "../BarPulse.vue";
import NavItems from "../NavItems.vue";
import DecisionCard from "./DecisionCard.vue";
import MentionMenu from "./MentionMenu.vue";
import RoleChip from "./RoleChip.vue";
import { markdown } from "../../lib/markdown";
import { highlightMentions, useMentions } from "../../lib/mentions";
import { usePromptHistory } from "../../lib/prompt-history";
import {
  archiveConversation,
  closeConversation,
  conversations,
  openRef,
  postMessage,
  renameConversation,
  reopenConversation,
  roleOf,
  send,
  team,
  thread,
  ui,
} from "../../lib/store";

const open = computed(() => (ui.activeConversation && thread.value?.id === ui.activeConversation ? thread.value : undefined));
const others = computed(() => (open.value?.participants ?? []).filter((p) => p !== ENGINEER));

/** First requests for the Lead: the team at work in one sentence. */
const SUGGESTIONS = [
  "What can each member of the team do?",
  "Ask Member 1 and Member 2 for a one-card page on their specialty",
];
function suggest(text: string) {
  ui.layout.agent = true;
  void send(text);
}

// ---------------------------------------------------------------- the thread

const scroller = ref<HTMLElement>();
const toBottom = () => nextTick(() => scroller.value && (scroller.value.scrollTop = scroller.value.scrollHeight));
// A conversation opens at its newest message. New messages follow only when you are already at the bottom, so reading
// back up the thread (or answering a decision there) never jumps. Measured before the DOM updates.
const nearBottom = () => !scroller.value || scroller.value.scrollHeight - scroller.value.scrollTop - scroller.value.clientHeight < 40;
watch(
  () => [open.value?.id, open.value?.messages.length] as const,
  ([id], prev) => (id !== prev?.[0] || nearBottom()) && toBottom(),
  { immediate: true },
);
const html = (text: string) => highlightMentions(markdown(text));

// ---------------------------------------------------------------- rename and close

const renaming = ref(false);
const title = ref("");
const titleInput = ref<HTMLInputElement>();
async function startRename() {
  if (!open.value) return;
  title.value = open.value.title;
  renaming.value = true;
  await nextTick();
  titleInput.value?.select();
}
async function finishRename() {
  const id = open.value?.id;
  renaming.value = false;
  if (id && title.value.trim() && title.value.trim() !== open.value?.title) await renameConversation(id, title.value.trim());
}

const closing = ref(false);
const summary = ref("");
const summaryInput = ref<HTMLInputElement>();
async function startClose() {
  closing.value = true;
  summary.value = "";
  await nextTick();
  summaryInput.value?.focus();
}
async function finishClose() {
  const id = open.value?.id;
  if (!id || !summary.value.trim()) return;
  if (await closeConversation(id, summary.value.trim())) closing.value = false;
}

// ---------------------------------------------------------------- the composer

const draft = ref("");
const input = ref<HTMLTextAreaElement>();
const mentions = useMentions(input, draft);
/** Up on the first line and Down on the last walk what you posted, like the agent's message box. */
const posts = usePromptHistory("tsf.postHistory", draft, input);
function onInput() {
  mentions.update();
  posts.onInput();
}
/** Who the post reaches, as the server will read it: the members it mentions, or everyone in the conversation. */
const reaches = computed(() => {
  const members = (team.value?.members ?? []).map((m) => ({ id: m.id, role: m.role, agentName: m.agentName }));
  const found = draft.value.includes("@") ? parseMentions(draft.value, members) : { all: false, ids: [] as string[] };
  if (found.all) return { label: "everyone on the team", ids: members.map((m) => m.id) };
  if (found.ids.length) return { label: "", ids: found.ids };
  return { label: "everyone in it", ids: others.value };
});
watch(
  () => open.value?.id,
  () => {
    draft.value = "";
    closing.value = false;
    renaming.value = false;
  },
);
const placeholder = computed(() => `Post as ${roleOf("engineer")}. @ mentions a member: ${[...others.value.map((p) => `@${mentionHandle(roleOf(p))}`), "@all"].join(", ")}`);
const sending = ref(false);
async function post() {
  const id = open.value?.id;
  const text = draft.value.trim();
  if (!id || !text || sending.value) return;
  sending.value = true;
  try {
    if (await postMessage(id, text)) {
      posts.sent(text);
      draft.value = "";
      void toBottom();
    }
  } finally {
    sending.value = false;
  }
}
function onKey(e: KeyboardEvent) {
  if (mentions.onKey(e)) return;
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void post();
    return;
  }
  posts.onKey(e);
}
/** Start a mention from the button: an @ at the caret. */
function mention() {
  const el = input.value;
  if (!el) return;
  const at = el.selectionStart ?? draft.value.length;
  const gap = at && !/\s$/.test(draft.value.slice(0, at)) ? " " : "";
  draft.value = `${draft.value.slice(0, at)}${gap}@${draft.value.slice(at)}`;
  void nextTick(() => {
    el.focus();
    el.selectionStart = el.selectionEnd = at + gap.length + 1;
    mentions.update();
  });
}
</script>

<template>
  <div v-if="open" class="page-head conv-head">
    <BarPulse panel="page" />
    <input v-if="renaming" ref="titleInput" v-model="title" class="conv-rename" aria-label="Conversation title" @keydown.enter.prevent="finishRename" @keydown.esc.prevent.stop="renaming = false" @blur="finishRename" />
    <span v-else class="title" title="Double-click to rename" @dblclick="startRename">{{ open.title }}</span>
    <span class="chip small" :class="{ ok: open.status === 'done', warn: open.status === 'waiting' }">{{ open.status }}</span>
    <span v-if="open.archivedAt" class="chip small">archived</span>
    <span class="faint small">{{ open.id }}, {{ open.kind }}</span>
    <span class="conv-chips"><RoleChip v-for="p in open.participants" :id="p" :key="p" /></span>
    <span class="bar-spacer" />
    <button class="icon-btn small labeled" title="Rename" aria-label="Rename the conversation" @click="startRename"><Pencil :size="15" /><span class="btn-label">Rename</span></button>
    <button v-if="open.status === 'done'" class="icon-btn small labeled" aria-label="Reopen the conversation" @click="reopenConversation(open.id)"><RotateCcw :size="15" /><span class="btn-label">Reopen</span></button>
    <button v-else class="icon-btn small labeled" aria-label="Close the conversation" @click="startClose"><Check :size="15" /><span class="btn-label">Close</span></button>
    <button
      class="icon-btn small labeled"
      :aria-label="open.archivedAt ? 'Unarchive: back in the list' : 'Archive: out of the list'"
      :title="open.archivedAt ? 'Back in the list' : 'Out of the list; Settings > Team > Conversations keeps it'"
      @click="archiveConversation(open.id, !open.archivedAt)"
    >
      <component :is="open.archivedAt ? ArchiveRestore : Archive" :size="15" /><span class="btn-label">{{ open.archivedAt ? "Unarchive" : "Archive" }}</span>
    </button>
    <NavItems bar="center" />
  </div>
  <div v-else-if="ui.layout.page && conversations.length" class="page-head"><BarPulse panel="page" /><NavItems bar="center" /></div>
  <div class="page-stage">
    <Transition name="fade" mode="out-in">
      <div v-if="open" :key="open.id" class="conv-stage">
        <div v-if="closing" class="conv-close">
          <input ref="summaryInput" v-model="summary" class="input" placeholder="One line: where it landed" aria-label="Summary" @keydown.enter.prevent="finishClose" @keydown.esc.prevent.stop="closing = false" />
          <button class="btn small primary" :disabled="!summary.trim()" @click="finishClose">Close it</button>
          <button class="btn small ghost" @click="closing = false">Cancel</button>
        </div>
        <div v-if="open.status === 'done' && open.summary" class="conv-summary"><Check :size="14" /> {{ open.summary }}</div>
        <div ref="scroller" class="conv-thread">
          <p v-if="open.earlier" class="faint small conv-earlier">{{ open.earlier }} earlier messages</p>
          <div v-for="m in open.messages" :key="m.id" class="conv-msg" :class="{ engineer: m.from === 'engineer', asks: m.decision && !m.decision.answer }">
            <div class="conv-msg-head">
              <RoleChip :id="m.from" />
              <span class="faint small">to {{ m.to.map(roleOf).join(", ") }}</span>
              <span class="faint small" :data-at="m.at">{{ ago(m.at) }}</span>
            </div>
            <div class="prose" v-html="html(m.text)" />
            <DecisionCard v-if="m.decision" :message="m" :conversation="open.id" />
            <div v-for="u in m.undelivered ?? []" :key="u.member" class="conv-undelivered" :title="u.error">
              Not delivered to {{ roleOf(u.member) }}: {{ u.error.replace(/^\w*Error: /, "") }}. A restart retries it.
            </div>
            <div v-if="m.refs.length" class="conv-refs">
              <button v-for="r in m.refs" :key="`${r.member}:${r.item}`" class="chip small conv-ref" :title="`Open ${r.item} in ${roleOf(r.member)}`" @click="openRef(r)">
                {{ roleOf(r.member) }}: {{ r.title ?? r.item }}
              </button>
            </div>
          </div>
        </div>
        <div class="conv-composer">
          <div class="conv-to">
            <Users :size="14" class="faint" />
            <span class="faint small">Reaches</span>
            <RoleChip v-for="p in reaches.ids" :id="p" :key="p" />
            <span class="faint small">{{ reaches.label }}</span>
            <span class="bar-spacer" />
            <button class="btn small ghost" title="Mention a member: they respond" @click="mention">@ Mention</button>
          </div>
          <div class="conv-input">
            <MentionMenu v-if="mentions.open.value" :options="mentions.options.value" :index="mentions.index.value" @pick="mentions.pick" />
            <textarea
              ref="input"
              v-model="draft"
              class="textarea"
              rows="2"
              :placeholder="placeholder"
              aria-label="Post in the conversation"
              @input="onInput"
              @click="mentions.update"
              @keyup="(e) => ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && mentions.update()"
              @keydown="onKey"
              @blur="mentions.close"
            />
            <button class="icon-btn" :disabled="!draft.trim() || sending" title="Post (Enter)" aria-label="Post" @click="post"><Send :size="17" /></button>
          </div>
        </div>
      </div>
      <div v-else-if="conversations.length && !ui.activeConversation" class="empty">
        <div class="empty-label">SMALL AGENT TEAM</div>
        <span class="glyph"><MessagesSquare :size="30" /></span>
        <h2>No conversation open</h2>
        <p>Open one from the list, or press 1 to 9.</p>
      </div>
      <div v-else-if="!conversations.length" class="empty">
        <div class="empty-label">SMALL AGENT TEAM</div>
        <span class="glyph"><MessagesSquare :size="30" /></span>
        <h2>Ask your Lead to get the team working.</h2>
        <p>The Lead hands work to the member whose lane fits. Every handoff shows up here as a conversation.</p>
        <div class="suggestions">
          <button v-for="s in SUGGESTIONS" :key="s" class="suggestion" @click="suggest(s)">{{ s }}</button>
        </div>
      </div>
    </Transition>
  </div>
</template>
