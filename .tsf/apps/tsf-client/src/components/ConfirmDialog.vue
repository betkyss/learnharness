<script setup lang="ts">
// The factory's confirm dialog, in the theme: a question, Cancel, and the action. `ask()` in the store opens it and
// resolves true or false. While open, global hotkeys pause; Enter confirms and Esc cancels.
import { nextTick, ref, watch } from "vue";
import { ui } from "../lib/store";

const action = ref<HTMLButtonElement>();

function answer(ok: boolean) {
  const q = ui.ask;
  ui.ask = null;
  q?.resolve(ok);
}
function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape" && e.key !== "Enter") return;
  e.preventDefault();
  e.stopPropagation();
  answer(e.key === "Enter");
}
watch(
  () => ui.ask,
  (q, before) => {
    if (q && !before) {
      ui.capturing = true;
      window.addEventListener("keydown", onKey, true);
      void nextTick(() => action.value?.focus());
    } else if (!q && before) {
      ui.capturing = false;
      window.removeEventListener("keydown", onKey, true);
    }
  },
);
</script>

<template>
  <Transition name="fade">
    <div v-if="ui.ask" class="backdrop confirm-backdrop" @mousedown.self="answer(false)">
      <section class="confirm" role="alertdialog" aria-modal="true" :aria-label="ui.ask.title">
        <h3>{{ ui.ask.title }}</h3>
        <p class="muted">{{ ui.ask.message }}</p>
        <div class="confirm-actions">
          <button class="btn ghost" @click="answer(false)">Cancel</button>
          <button ref="action" class="btn primary" :class="{ danger: ui.ask.danger }" @click="answer(true)">{{ ui.ask.confirm }}</button>
        </div>
      </section>
    </div>
  </Transition>
</template>
