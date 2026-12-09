<script setup lang="ts">
// The message box. Enter sends, Shift Enter adds a line. While the agent works, a message queues after the run or steers
// into it, as "When busy" says; Stop ends the run. Settings opens Settings > Agent settings. Images dropped on it upload
// to the server and go with the next message, which the agent reads them from. Up and Down walk the prompt history.
import { computed, nextTick, ref, watch } from "vue";
import { ImagePlus, LoaderCircle, SendHorizontal, SlidersHorizontal, Square, X } from "@lucide/vue";
import { keyLabel } from "../lib/hotkeys";
import { abort, agent, factory, openSettings, send, toast, ui, uploadImage } from "../lib/store";

/** Prompt history: what you sent, and what you cleared without sending, newest last, kept in this browser. */
const HISTORY_KEY = "tsf.promptHistory";
const HISTORY_MAX = 100;
const history: string[] = (() => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
})();
/** Where Up and Down are: history.length is the draft being written. */
let cursor = history.length;
let draft = "";
/** The fullest text since the box was last empty: what clearing it saves, not the last letter left. */
let typed = "";

function remember(entry: string) {
  const prompt = entry.trim();
  if (!prompt) return;
  const seen = history.lastIndexOf(prompt);
  if (seen >= 0) history.splice(seen, 1);
  history.push(prompt);
  if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  cursor = history.length;
}

/** Step through the history; past the newest entry the draft comes back. False when there is nowhere to go. The caret
 * lands where the next press in the same direction keeps walking: the start going back, the end going forward. */
function recall(step: -1 | 1): boolean {
  const next = cursor + step;
  if (next < 0 || next > history.length) return false;
  if (cursor === history.length) draft = text.value;
  cursor = next;
  text.value = cursor === history.length ? draft : history[cursor];
  typed = text.value;
  void nextTick(() => {
    grow();
    const el = box.value;
    if (el) el.selectionStart = el.selectionEnd = step < 0 ? 0 : el.value.length;
  });
  return true;
}

/** Whether the caret is on the box's first or last line as shown, wrapped lines counted: a hidden copy of the box with
 * zero-width marks at the start, the caret and the end says which line each sits on. */
function caretLines(el: HTMLTextAreaElement): { first: boolean; last: boolean } {
  const style = getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const key of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "wordSpacing", "lineHeight", "textTransform", "textIndent", "tabSize"] as const)
    mirror.style[key] = style[key];
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`,
  });
  const mark = () => Object.assign(document.createElement("span"), { textContent: "\u200b" });
  const [start, caret, end] = [mark(), mark(), mark()];
  mirror.append(start, el.value.slice(0, el.selectionStart), caret, el.value.slice(el.selectionStart), end);
  document.body.append(mirror);
  const lines = { first: Math.abs(caret.offsetTop - start.offsetTop) < 2, last: Math.abs(caret.offsetTop - end.offsetTop) < 2 };
  mirror.remove();
  return lines;
}

/** Typing makes the text the draft again; emptying the box saves what it held. Editing a recalled prompt makes it the
 * draft, and the draft it replaces goes into the history, so Up still finds it. */
function onInput() {
  grow();
  if (cursor !== history.length) {
    remember(draft);
    draft = "";
  }
  cursor = history.length;
  if (!text.value) {
    remember(typed);
    typed = "";
  } else if (text.value.length >= typed.length) typed = text.value;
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
  remember(content);
  typed = "";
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
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void submit();
    return;
  }
  // Up on the first line and Down on the last walk the history, as in a shell. Anywhere else they move the caret.
  const el = box.value;
  if (!el || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || el.selectionStart !== el.selectionEnd) return;
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  const lines = caretLines(el);
  if (e.key === "ArrowUp" && lines.first && recall(-1)) e.preventDefault();
  else if (e.key === "ArrowDown" && lines.last && recall(1)) e.preventDefault();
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
      <textarea
        ref="box"
        v-model="text"
        rows="1"
        :placeholder="busy ? (mode === 'steer' ? 'Steer the current run' : 'Queue a message for after this run') : `Message ${factory?.settings.agentName || 'the agent'}`"
        aria-label="Message the agent"
        @input="onInput"
        @keydown="onKey"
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
