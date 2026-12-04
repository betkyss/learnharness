<script setup lang="ts">
// Animations: motion in the factory. One switch per animation (sliding panels, typing caret, press feedback, tool check
// pop, unread dot, counting numbers), and the bar pulse: how a panel's header shows that the panel updated, picked from a
// list with a live preview. Saves to settings.json `animations`, so the agent (tsf_settings) and the CLI
// (tsf settings set animations.caret=off, animations.bar-pulse=sweep) can change them too.
import { computed, nextTick, ref } from "vue";
import { Droplet, Play, Sparkles } from "@lucide/vue";
import { ANIMATION_SWITCHES, BAR_PULSES, type Animations, type BarPulse as BarPulseStyle } from "@tsf/shared";
import BarPulse from "../BarPulse.vue";
import { factory, patchSettings } from "../../lib/store";

const animations = computed(() => factory.value!.settings.animations as Animations);
const current = computed(() => BAR_PULSES.find((p) => p.id === animations.value.barPulse) ?? BAR_PULSES[1]);

// The preview plays the picked style right away, before the saved setting comes back from the server.
const preview = ref(0);
const picked = ref<BarPulseStyle>();
const shown = computed(() => picked.value ?? animations.value.barPulse);
async function pick(style: BarPulseStyle) {
  picked.value = style;
  await nextTick();
  preview.value++;
  await patchSettings({ animations: { barPulse: style } });
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Animations</h3>
        <p>Motion in the factory. Changes save to <span class="mono">settings.json</span>, so the agent can change them too.</p>
      </div>
    </div>
    <div class="cards">
      <article class="card">
        <div class="card-head">
          <h4><Sparkles :size="18" />Motion</h4>
        </div>
        <div class="motion-rows">
          <div v-for="a in ANIMATION_SWITCHES" :key="a.id" class="motion-row">
            <div>
              <div class="name">{{ a.label }}</div>
              <div class="desc">{{ a.description }}</div>
            </div>
            <button
              class="switch"
              :class="{ on: animations[a.id] }"
              role="switch"
              :aria-checked="animations[a.id]"
              :aria-label="`${a.label} on or off`"
              @click="patchSettings({ animations: { [a.id]: !animations[a.id] } })"
            />
          </div>
        </div>
      </article>

      <article class="card">
        <div class="card-head">
          <h4><Droplet :size="18" />Bar pulse</h4>
          <span class="spacer" />
          <select class="select pulse-select" :value="animations.barPulse" aria-label="Bar pulse style" @change="pick(($event.target as HTMLSelectElement).value as BarPulseStyle)">
            <option v-for="p in BAR_PULSES" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </div>
        <p class="desc">How a panel's header shows that the panel updated: the list, the open page or the agent. {{ current.description }}</p>
        <div class="pulse-preview">
          <BarPulse :trigger="preview" :pulse="shown" />
          <span class="title">Preview</span>
          <span class="spacer" />
          <button class="btn small ghost" :disabled="shown === 'off'" @click="preview++"><Play :size="13" />Play</button>
        </div>
      </article>
    </div>
  </div>
</template>
