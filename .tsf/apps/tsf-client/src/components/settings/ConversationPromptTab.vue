<script setup lang="ts">
// Settings > Team > Conversation Prompt: how the team talks, in one file every member's prompt carries
// (prompt_engineering/team/CONVERSATION_PROMPT.md). When to respond, @mentions, keeping messages short. Every member reads
// it from its next request. The agent does the same with tsf_settings conversation_prompt, the CLI with tsf team prompt.
import { computed, onMounted, ref } from "vue";
import { Pencil, Save, Undo2 } from "@lucide/vue";
import { tokens } from "@tsf/shared";
import { markdown } from "../../lib/markdown";
import { getConversationPrompt, setConversationPrompt, toast } from "../../lib/store";

const info = ref<{ path: string; template: string }>();
const mode = ref<"read" | "edit">("read");
const draft = ref("");
const dirty = computed(() => !!info.value && draft.value !== info.value.template);

async function load() {
  const next = await getConversationPrompt();
  if (!next) return;
  info.value = next;
  draft.value = next.template;
}
async function save() {
  const next = await setConversationPrompt(draft.value);
  if (!next) return;
  info.value = next;
  draft.value = next.template;
  mode.value = "read";
  toast("Conversation prompt saved. Every member reads it from its next request.", "ok");
}
onMounted(load);
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Conversation Prompt</h3>
        <p>How the team talks: when each member responds, @mentions, short messages. One place, in every member's system prompt.</p>
      </div>
      <div class="segmented">
        <button :class="{ on: mode === 'read' }" @click="mode = 'read'">Read</button>
        <button :class="{ on: mode === 'edit' }" @click="mode = 'edit'"><Pencil :size="12" style="vertical-align: -1px; margin-right: 4px" />Edit</button>
      </div>
    </div>
    <template v-if="info">
      <p class="mono faint" style="margin: 0 0 12px; font-size: calc(11.5px * var(--text-scale))">{{ info.path }}, {{ tokens(info.template.length / 4) }} tokens</p>
      <div v-if="mode === 'read'" class="prose prompt-md" v-html="markdown(info.template)" />
      <div v-else class="form">
        <p class="muted" style="margin: 0; font-size: calc(13px * var(--text-scale))">
          Each member fills in its own: <span class="mono" v-pre>{{member_handle}}</span>, <span class="mono" v-pre>{{member_role}}</span>,
          <span class="mono" v-pre>{{team_name}}</span>, and the system prompt's variables.
        </p>
        <textarea v-model="draft" class="textarea prompt-editor" spellcheck="false" aria-label="CONVERSATION_PROMPT.md" />
        <div style="display: flex; gap: 10px; justify-content: flex-end">
          <button class="btn ghost" :disabled="!dirty" @click="draft = info.template"><Undo2 :size="14" />Revert</button>
          <button class="btn primary" :disabled="!dirty" @click="save"><Save :size="14" />Save</button>
        </div>
      </div>
    </template>
  </div>
</template>
