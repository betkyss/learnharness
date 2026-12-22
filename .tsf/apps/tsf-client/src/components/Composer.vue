<script setup lang="ts">
// The message box. Enter sends, Shift Enter adds a line. While the agent works, a message queues after the run or steers
// into it, as "When busy" says; Stop ends the run. Settings opens Settings > Agent settings. Images dropped on it upload
// to the server and go with the next message, which the agent reads them from. Up and Down walk the prompt history. @
// opens the member picker: a mention tells this agent which member you mean.
import { computed, nextTick, ref, watch } from "vue";
import { ImagePlus, LoaderCircle, SendHorizontal, SlidersHorizontal, Square, X } from "@lucide/vue";
import MentionMenu from "./team/MentionMenu.vue";
import { keyLabel } from "../lib/hotkeys";
import { useMentions } from "../lib/mentions";
import { usePromptHistory } from "../lib/prompt-history";
import { abort, agent, factory, openSettings, send, toast, ui, uploadImage } from "../lib/store";

function onInput() {
  grow();
  mentions.update();
  prompts.onInput();
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
/** Images waiting to go with the next message: the server's file name, and where it shows. */
const attached = ref<{ file: string; url: string; name: string }[]>([]);
const uploading = ref(0);
const dropping = ref(false);
let depth = 0;

const carriesFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
function dragEnter(e: DragEvent) {
  if (!carriesFiles(e)) return;
  depth += 1;
  dropping.value = true;
}
function dragLeave() {
  depth = Math.max(0, depth - 1);
  if (!depth) dropping.value = false;
}
async function drop(e: DragEvent) {
  depth = 0;
  dropping.value = false;
  const files = [...(e.dataTransfer?.files ?? [])];
  const images = files.filter((f) => IMAGE_TYPES.includes(f.type));
  if (images.length < files.length) toast("Only png, jpg, webp and gif images can be attached", "bad");
  for (const file of images) {
    uploading.value += 1;
    const saved = await uploadImage(file);
    uploading.value -= 1;
    if (saved) attached.value.push({ file: saved.file, url: saved.url, name: file.name });
  }
  box.value?.focus();
}

const text = ref("");
const box = ref<HTMLTextAreaElement>();
const prompts = usePromptHistory("tsf.promptHistory", text, box, () => grow());
/** Mentions in this agent's own box: every member but this one, and @all. */
const mentions = useMentions(box, text, () => (factory.value ? [factory.value.member.id] : []));
const busy = computed(() => agent.value.running);
const mode = computed(() => factory.value?.settings.agent.whenBusy ?? "steer");

function grow() {
  const el = box.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
}
async function submit() {
  const content = text.value.trim();
  const images = attached.value;
  if ((!content && !images.length) || uploading.value) return;
  prompts.sent(content);
  text.value = "";
  attached.value = [];
  await nextTick();
  grow();
  const result = await send(content, undefined, undefined, images.length ? images.map((a) => a.file) : undefined);
  if (!result) {
    text.value = content;
    attached.value = images;
  }
}
async function stop() {
  if (await abort()) toast("Stopped the agent");
}
function onKey(e: KeyboardEvent) {
  if (mentions.onKey(e)) return;
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void submit();
    return;
  }
  // Up on the first line and Down on the last walk the history, as in a shell. Anywhere else they move the caret.
  prompts.onKey(e);
}
watch(
  () => ui.composerFocus,
  async () => {
    await nextTick();
    box.value?.focus();
  },
);
</script>

<template>
  <div class="composer" :class="{ dropping }" @dragenter.prevent="dragEnter" @dragover.prevent @dragleave="dragLeave" @drop.prevent="drop">
    <div v-if="dropping" class="drop-zone"><ImagePlus :size="16" />Drop images to attach them</div>
    <div v-if="attached.length || uploading" class="attached">
      <figure v-for="(a, i) in attached" :key="a.file" class="attached-image" :title="a.name">
        <img :src="a.url" :alt="a.name" />
        <button class="remove" :aria-label="`Remove ${a.name}`" @click="attached.splice(i, 1)"><X :size="12" /></button>
      </figure>
      <span v-for="n in uploading" :key="`up-${n}`" class="attached-image pending"><LoaderCircle :size="16" class="spin" /></span>
    </div>
    <div class="composer-box">
      <MentionMenu v-if="mentions.open.value" :options="mentions.options.value" :index="mentions.index.value" @pick="mentions.pick" />
      <textarea
        ref="box"
        data-composer
        v-model="text"
        rows="1"
        :placeholder="busy ? (mode === 'steer' ? 'Steer the current run' : 'Queue a message for after this run') : `Message ${factory?.settings.agentName || 'the agent'}`"
        aria-label="Message the agent"
        @input="onInput"
        @keydown="onKey"
        @click="mentions.update"
        @blur="mentions.close"
      />
    </div>
    <div class="composer-actions">
      <button class="btn small ghost" :title="`Agent settings (${keyLabel('agentSettings')})`" @click="openSettings('agent')">
        <SlidersHorizontal :size="14" />Settings
      </button>
      <span class="spacer" />
      <button class="btn small" :disabled="!busy" :title="`Stop (${keyLabel('stop')})`" @click="stop"><Square :size="14" />Stop</button>
      <button class="btn primary small" :disabled="(!text.trim() && !attached.length) || uploading > 0" title="Send (Enter)" @click="submit"><SendHorizontal :size="14" />Send</button>
    </div>
  </div>
</template>
