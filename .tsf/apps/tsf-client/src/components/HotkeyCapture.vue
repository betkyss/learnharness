<script setup lang="ts">
// Press Key Combo: listens for the next combo for one hotkey action. Exit or Esc leaves without a change; Save or Enter
// writes it to settings.json. Global hotkeys pause while it is open.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { X } from "@lucide/vue";
import { HOTKEY_ACTIONS, comboKeys, hotkeyError, hotkeyMap, type HotkeyId } from "@tsf/shared";
import { comboOf, isMac } from "../lib/hotkeys";
import { factory, patchSettings, toast, ui } from "../lib/store";

const props = defineProps<{ action: HotkeyId }>();
const emit = defineEmits<{ close: [] }>();

const action = computed(() => HOTKEY_ACTIONS.find((a) => a.id === props.action)!);
const map = computed(() => hotkeyMap(factory.value?.settings.hotkeys));
const combo = ref<string>();
const problem = computed(() => {
  if (!combo.value) return undefined;
  const bad = hotkeyError(combo.value);
  if (bad) return bad;
  const other = HOTKEY_ACTIONS.find((a) => a.id !== props.action && map.value[a.id] === combo.value);
  return other ? `Already the hotkey for ${other.label}.` : undefined;
});

async function save() {
  if (!combo.value || problem.value) return;
  if (await patchSettings({ hotkeys: { [props.action]: combo.value } })) {
    toast(`${action.value.label}: ${comboKeys(combo.value, isMac).join(" ")}`, "ok");
    emit("close");
  }
}
function onKey(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") return emit("close");
  if (e.key === "Enter") return void save();
  combo.value = comboOf(e) ?? combo.value;
}
onMounted(() => {
  ui.capturing = true;
  window.addEventListener("keydown", onKey, true);
});
onUnmounted(() => {
  ui.capturing = false;
  window.removeEventListener("keydown", onKey, true);
});
</script>

<template>
  <div class="backdrop capture-backdrop" @mousedown.self="emit('close')">
    <section class="capture" role="dialog" aria-modal="true" aria-label="Press Key Combo">
      <button class="icon-btn modal-close" aria-label="Exit" @click="emit('close')"><X :size="18" /></button>
      <h3>Press Key Combo</h3>
      <p class="muted">{{ action.label }}</p>
      <div class="capture-keys">
        <template v-if="combo"><kbd v-for="k in comboKeys(combo, isMac)" :key="k">{{ k }}</kbd></template>
        <span v-else class="faint">Waiting for keys</span>
      </div>
      <p v-if="problem" class="note bad">{{ problem }}</p>
      <p v-else class="note faint">Now {{ comboKeys(map[action.id], isMac).join(" ") }}</p>
      <div class="capture-actions">
        <button class="btn" @click="emit('close')">Exit</button>
        <button class="btn primary" :disabled="!combo || !!problem" @click="save">Save</button>
      </div>
    </section>
  </div>
</template>
