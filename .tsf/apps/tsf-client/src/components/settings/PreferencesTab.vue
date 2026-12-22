<script setup lang="ts">
// Preferences: what you want more or less of, in words, weighted 1x to 3x either way. Thumbs in any page add to this list,
// the agent adds what you tell it, and you can add your own. Eager ones load into the agent's context when a context
// starts (a restart, a new context, a compaction) or when you load them now; lazy ones load when their condition applies.
import { computed, ref } from "vue";
import { Heart, RefreshCw, ThumbsDown, ThumbsUp, Trash2 } from "@lucide/vue";
import { nextWeight, weightLabel, type Preference } from "@tsf/shared";
import { ago } from "../../lib/clock";
import { createPreference, deletePreference, factory, loadPreferences, openPage, toast, ui, updatePreference } from "../../lib/store";

const list = computed(() => factory.value?.preferences ?? []);
const loaded = computed(() => factory.value?.preferencesLoaded ?? { ids: [], at: 0 });
const pending = computed(() => list.value.filter((p) => !loaded.value.ids.includes(p.id)).length);
const SOURCE = { rating: "Rating", agent: "Agent", user: "You" };

const form = ref({ text: "", weight: 1, load: "eager" as "eager" | "lazy", condition: "" });
async function add() {
  const f = form.value;
  if (await createPreference({ text: f.text, weight: f.weight, load: f.load, condition: f.load === "lazy" ? f.condition : undefined })) {
    form.value = { text: "", weight: 1, load: "eager", condition: "" };
    toast("Saved. It loads into the agent's context at the next context, or load it now.", "ok");
  }
}
async function loadNow() {
  const r = await loadPreferences();
  if (r) toast(`Loaded ${r.eager} eager and ${r.lazy} lazy preferences into the agent's context`, "ok");
}
async function bump(p: Preference, direction: 1 | -1) {
  const weight = nextWeight(p.weight, direction);
  if (weight === 0) await deletePreference(p.id);
  else await updatePreference(p.id, { weight });
}
function openRatedPage(p: Preference) {
  if (!p.page) return;
  ui.settings.open = false;
  openPage(p.page.id);
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Preferences</h3>
        <p>What you want more or less of. The agent learns from every thumb, every correction and every line you add here.</p>
      </div>
      <button class="btn" @click="loadNow"><RefreshCw :size="15" />Load into context now</button>
    </div>

    <div class="card" style="margin-bottom: 18px">
      <p class="desc" style="margin: 0">
        In the agent's context: {{ loaded.ids.length }} of {{ list.length }}, loaded {{ loaded.at ? ago(loaded.at) : "never" }}.
        <template v-if="pending">{{ pending }} more load at the next new context or compaction.</template>
        Eager preferences are always in context; lazy ones load when their condition applies.
      </p>
    </div>

    <div class="card" style="margin-bottom: 18px">
      <div class="form">
        <div class="field">
          <label for="pref-text">What</label>
          <input id="pref-text" v-model="form.text" class="input" placeholder="Lead every report with the one number that moved most" @keydown.enter="form.text.trim() && add()" />
        </div>
        <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
          <div class="segmented" aria-label="Weight">
            <button v-for="w in [-3, -2, -1, 1, 2, 3]" :key="w" type="button" :class="{ on: form.weight === w }" @click="form.weight = w">{{ weightLabel(w) }}</button>
          </div>
          <div class="segmented" aria-label="Load">
            <button type="button" :class="{ on: form.load === 'eager' }" @click="form.load = 'eager'">Eager</button>
            <button type="button" :class="{ on: form.load === 'lazy' }" @click="form.load = 'lazy'">Lazy</button>
          </div>
          <input v-if="form.load === 'lazy'" v-model="form.condition" class="input" style="flex: 1; min-width: 200px" placeholder="When it applies: when building charts" />
          <span style="flex: 1" />
          <button class="btn primary" :disabled="!form.text.trim() || (form.load === 'lazy' && !form.condition.trim())" @click="add">Add</button>
        </div>
      </div>
    </div>

    <div v-if="!list.length" class="empty" style="height: auto; padding: 56px 0">
      <span class="glyph"><Heart :size="28" /></span>
      <h2 style="font-size: calc(18px * var(--text-scale))">No preferences yet</h2>
      <p>Press a thumb on anything in a page, or tell the agent what you like.</p>
    </div>

    <TransitionGroup name="list" tag="div" class="prefs">
      <div v-for="p in list" :key="p.id" class="pref-row">
        <div class="weight" :class="p.weight > 0 ? 'up' : 'down'">
          <button class="icon-btn" title="More like this" @click="bump(p, 1)"><ThumbsUp :size="15" /></button>
          <span class="mono">{{ weightLabel(p.weight) }}</span>
          <button class="icon-btn" title="Less like this" @click="bump(p, -1)"><ThumbsDown :size="15" /></button>
        </div>
        <div class="what">
          <span class="text">{{ p.text }}</span>
          <span class="meta">
            <span class="chip">{{ SOURCE[p.source] }}</span>
            <button v-if="p.page" class="chip link" @click="openRatedPage(p)">{{ p.page.title }}</button>
            <button class="chip" :class="{ accent: p.load === 'eager' }" :title="p.load === 'eager' ? 'Make it lazy' : 'Make it eager'" @click="p.load === 'eager' ? (p.condition ? updatePreference(p.id, { load: 'lazy' }) : toast('Give it a condition first: edit it as lazy in the CLI or ask the agent.', 'warn')) : updatePreference(p.id, { load: 'eager' })">
              {{ p.load === "eager" ? "Eager" : `Lazy: ${p.condition}` }}
            </button>
            <span v-if="loaded.ids.includes(p.id)" class="chip ok">In context</span>
            <span v-else class="chip">Next context</span>
            <span class="faint">{{ ago(p.updatedAt) }}</span>
          </span>
        </div>
        <button class="icon-btn" aria-label="Delete" @click="deletePreference(p.id)"><Trash2 :size="15" /></button>
      </div>
    </TransitionGroup>
  </div>
</template>
