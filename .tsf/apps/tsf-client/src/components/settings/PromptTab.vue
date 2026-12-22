<script setup lang="ts">
// System prompt: the rendered prompt the agent's next request carries, section by section, as markdown; the editable
// SYSTEM_PROMPT.md behind its first section; and snippets, pieces appended after it while enabled. Changes apply from the
// next request. The agent does the same with tsf_settings and tsf_snippets.
import { computed, onMounted, ref, watch } from "vue";
import { Pencil, Plus, Puzzle, Save, Trash2, Undo2 } from "@lucide/vue";
import { tokens, type PromptInfo, type Snippet } from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import { markdown } from "../../lib/markdown";
import { highlightMentions } from "../../lib/mentions";
import { ask, createSnippet, deleteSnippet, factory, getPrompt, setPrompt, toast, updateSnippet } from "../../lib/store";

const info = ref<PromptInfo>();
const mode = ref<"rendered" | "edit" | "snippets">("rendered");
const draft = ref("");
const dirty = computed(() => info.value && draft.value !== info.value.template);

async function load() {
  const next = await getPrompt();
  if (!next) return;
  info.value = next;
  if (!dirty.value || mode.value === "rendered") draft.value = next.template;
}
async function save() {
  const next = await setPrompt(draft.value);
  if (next) {
    info.value = next;
    draft.value = next.template;
    mode.value = "rendered";
    toast("System prompt saved. It applies from the next request.", "ok");
  }
}
// ---------------------------------------------------------------- snippets

const snippets = computed(() => factory.value?.settings.snippets ?? []);
const editing = ref<string | "new">();
const form = ref({ title: "", text: "", enabled: true });

function startNew() {
  form.value = { title: "", text: "", enabled: true };
  editing.value = "new";
}
function startEdit(s: Snippet) {
  form.value = { title: s.title, text: s.text, enabled: s.enabled };
  editing.value = s.id;
}
async function saveSnippet() {
  const ok = editing.value === "new" ? await createSnippet(form.value) : await updateSnippet(editing.value!, form.value);
  if (ok) {
    toast(`Saved ${form.value.title}. It applies from the next request.`, "ok");
    editing.value = undefined;
  }
}
async function removeSnippet(s: Snippet) {
  if (await ask({ title: "Delete this snippet?", message: `"${s.title}" leaves the system prompt from the next request.`, confirm: "Delete", danger: true }))
    await deleteSnippet(s.id);
}

onMounted(load);
watch(() => [factory.value?.settings, factory.value?.extensions], load, { deep: false });
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3><CoreFourIcon part="prompt" :size="24" />Prompt</h3>
        <p v-if="info">
          {{ tokens(info.tokens) }} tokens across {{ info.sections.length }} sections. Custom sections are yours: SYSTEM_PROMPT.md and
          snippets. Extension sections come from each extension's prompt.md.
        </p>
      </div>
      <div class="segmented">
        <button :class="{ on: mode === 'rendered' }" @click="mode = 'rendered'">Rendered</button>
        <button :class="{ on: mode === 'edit' }" @click="mode = 'edit'"><Pencil :size="12" style="vertical-align: -1px; margin-right: 4px" />Edit</button>
        <button :class="{ on: mode === 'snippets' }" @click="mode = 'snippets'"><Puzzle :size="12" style="vertical-align: -1px; margin-right: 4px" />Snippets</button>
      </div>
    </div>

    <Transition name="tab" mode="out-in">
      <div v-if="mode === 'rendered' && info" key="rendered" class="prompt-sections">
        <section v-for="sec in info.sections" :key="sec.key" class="prompt-section">
          <div class="head">
            <span class="chip" :class="{ accent: sec.kind === 'custom' }" :title="sec.kind === 'custom' ? 'Written for this factory' : 'From an extension'">
              {{ sec.kind === "custom" ? "Custom" : "Extension" }}
            </span>
            <strong style="font-size: calc(13px * var(--text-scale))">{{ sec.source }}</strong>
            <span class="mono faint" style="font-size: calc(11.5px * var(--text-scale))">{{ sec.origin }}</span>
            <span class="spacer" style="flex: 1" />
            <span class="faint" style="font-size: calc(12px * var(--text-scale))">{{ tokens(sec.text.length / 4) }} tokens</span>
          </div>
          <div class="prose prompt-md" v-html="highlightMentions(markdown(sec.text))" />
        </section>
      </div>
      <div v-else-if="mode === 'snippets'" key="snippets">
        <div class="spread" style="display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px">
          <p class="muted" style="margin: 0; font-size: calc(13px * var(--text-scale))">Markdown appended after SYSTEM_PROMPT.md while on, in this order. Same variables as the prompt.</p>
          <button v-if="!editing" class="btn primary" @click="startNew"><Plus :size="15" />New snippet</button>
        </div>

        <Transition name="tab">
          <div v-if="editing" class="card" style="margin-bottom: 18px; border-color: var(--accent)">
            <div class="form">
              <div class="field">
                <label for="snippet-title">Title</label>
                <input id="snippet-title" v-model="form.title" class="input" placeholder="Release rules" />
              </div>
              <div class="field">
                <label for="snippet-text">Text</label>
                <textarea id="snippet-text" v-model="form.text" class="textarea mono" rows="10" spellcheck="false" placeholder="## Release rules&#10;&#10;Never tag a release on a Friday." />
              </div>
              <div style="display: flex; align-items: center; gap: 10px">
                <button class="switch" :class="{ on: form.enabled }" type="button" role="switch" :aria-checked="form.enabled" aria-label="Enabled" @click="form.enabled = !form.enabled" />
                <span>{{ form.enabled ? "On" : "Off" }}</span>
                <span style="flex: 1" />
                <button class="btn ghost" type="button" @click="editing = undefined">Cancel</button>
                <button class="btn primary" type="button" :disabled="!form.title.trim() || !form.text.trim()" @click="saveSnippet"><Save :size="14" />Save</button>
              </div>
            </div>
          </div>
        </Transition>

        <div v-if="!snippets.length && !editing" class="empty" style="height: auto; padding: 64px 0">
          <span class="glyph"><Puzzle :size="28" /></span>
          <h2 style="font-size: calc(18px * var(--text-scale))">No snippets yet</h2>
          <p>Add one here, or ask the agent: "add a snippet that says we never deploy on Fridays".</p>
        </div>

        <TransitionGroup name="list" tag="div" class="cards">
          <article v-for="s in snippets" :key="s.id" class="card">
            <div class="card-head">
              <button class="switch" :class="{ on: s.enabled }" role="switch" :aria-checked="s.enabled" :aria-label="`${s.title} on or off`" @click="updateSnippet(s.id, { enabled: !s.enabled })" />
              <h4>{{ s.title }}</h4>
              <span class="chip mono">{{ s.id }}</span>
              <span class="spacer" />
              <span class="faint" style="font-size: calc(12px * var(--text-scale))">{{ tokens(s.text.length / 4) }} tokens</span>
            </div>
            <div class="prose prompt-md" style="margin-top: 12px" :style="{ opacity: s.enabled ? 1 : 0.5 }" v-html="highlightMentions(markdown(s.text))" />
            <div class="actions">
              <button class="btn small ghost" @click="startEdit(s)"><Pencil :size="13" />Edit</button>
              <button class="btn small ghost danger" @click="removeSnippet(s)"><Trash2 :size="13" />Delete</button>
            </div>
          </article>
        </TransitionGroup>
      </div>
      <div v-else-if="info" key="edit" class="form">
        <p class="muted" style="margin: 0; font-size: calc(13px * var(--text-scale))">
          Variables: <span class="mono" v-pre>{{factory_name}}</span>, <span class="mono" v-pre>{{workspace}}</span>,
          <span class="mono" v-pre>{{root_dir}}</span>, <span class="mono" v-pre>{{tsf_dir}}</span>, <span class="mono" v-pre>{{time_zone}}</span>.
          Write the factory's mission under "Mission".
        </p>
        <textarea v-model="draft" class="textarea prompt-editor" spellcheck="false" aria-label="SYSTEM_PROMPT.md" />
        <div style="display: flex; gap: 10px; justify-content: flex-end">
          <button class="btn ghost" :disabled="!dirty" @click="draft = info.template"><Undo2 :size="14" />Revert</button>
          <button class="btn primary" :disabled="!dirty" @click="save"><Save :size="14" />Save</button>
        </div>
      </div>
    </Transition>
  </div>
</template>
