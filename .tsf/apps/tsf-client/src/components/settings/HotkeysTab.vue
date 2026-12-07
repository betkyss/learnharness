<script setup lang="ts">
// Hotkeys: every action and its key combo. Edit opens Press Key Combo. Combos save to settings.json, so the agent
// (tsf_settings) and the CLI (tsf settings set hotkey.<action>=<combo>) can change them too.
import { computed, ref } from "vue";
import { FIXED_HOTKEYS, HOTKEY_ACTIONS, HOTKEY_GROUPS, comboKeys, hotkeyMap, type HotkeyId } from "@tsf/shared";
import HotkeyCapture from "../HotkeyCapture.vue";
import { isMac } from "../../lib/hotkeys";
import { factory } from "../../lib/store";

const map = computed(() => hotkeyMap(factory.value?.settings.hotkeys));
const editing = ref<HotkeyId>();
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Hotkeys</h3>
        <p>
          Keys without {{ isMac ? "Cmd" : "Ctrl" }} work when the message box does not have focus. Press
          <kbd v-for="k in comboKeys(map.message, isMac)" :key="k">{{ k }}</kbd> to jump into it and <kbd>Esc</kbd> to leave. Edit changes a combo.
        </p>
      </div>
    </div>
    <section v-for="g in HOTKEY_GROUPS" :key="g" class="hotkey-group">
      <h4 class="eyebrow">{{ g }}</h4>
      <div class="hotkeys">
        <div v-for="a in HOTKEY_ACTIONS.filter((a) => a.group === g)" :key="a.id" class="hotkey">
          <span>{{ a.label }}</span>
          <span class="keys">
            <kbd v-for="k in comboKeys(map[a.id], isMac)" :key="k">{{ k }}</kbd>
            <button class="btn small ghost" :aria-label="`Edit the hotkey for ${a.label}`" @click="editing = a.id">Edit</button>
          </span>
        </div>
        <div v-for="h in FIXED_HOTKEYS.filter((h) => h.group === g)" :key="h.label" class="hotkey">
          <span>{{ h.label }}</span>
          <span class="keys">
            <template v-for="(k, i) in h.keys" :key="k">
              <span v-if="i" class="faint" style="font-size: calc(12px * var(--text-scale))">to</span>
              <kbd>{{ k }}</kbd>
            </template>
          </span>
        </div>
      </div>
    </section>
    <HotkeyCapture v-if="editing" :action="editing" @close="editing = undefined" />
  </div>
</template>
