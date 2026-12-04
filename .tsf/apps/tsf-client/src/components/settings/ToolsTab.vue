<script setup lang="ts">
// Tools: every tool the agent can call, by extension. One click turns a tool off; the agent stops seeing it from its next
// request. Search narrows the list. Description and Params turn each part of a tool on or off (Title Only turns both off
// for a compact grid), and Params show each tool's definition (name, parameters, return type) as minimal JSON,
// TypeScript or Python. The view choices are kept in this browser.
import { computed, ref, watch } from "vue";
import { Search } from "@lucide/vue";
import { toolSignature, type SignatureFormat } from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import { highlightCode } from "../../lib/highlight";
import { factory, setTool } from "../../lib/store";

const FORMATS: { id: SignatureFormat; label: string; lang: string }[] = [
  { id: "json", label: "Minimal JSON", lang: "json" },
  { id: "typescript", label: "TypeScript", lang: "typescript" },
  { id: "python", label: "Python", lang: "python" },
];
const saved = localStorage.getItem("tsf.toolFormat") as SignatureFormat | null;
const format = ref<SignatureFormat>(FORMATS.some((f) => f.id === saved) ? saved! : "json");
watch(format, (f) => localStorage.setItem("tsf.toolFormat", f));

const view = ref<{ description: boolean; params: boolean }>({ description: true, params: true, ...JSON.parse(localStorage.getItem("tsf.toolView") || "{}") });
watch(view, (v) => localStorage.setItem("tsf.toolView", JSON.stringify(v)), { deep: true });
const titleOnly = computed(() => !view.value.description && !view.value.params);

const query = ref("");
const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (factory.value?.extensions ?? [])
    .filter((e) => e.tools.length)
    .map((e) => ({
      ...e,
      tools: factory.value!.tools.filter(
        (t) => t.extension === e.name && (!q || `${t.name} ${t.description} ${e.title}`.toLowerCase().includes(q)),
      ),
    }))
    .filter((g) => g.tools.length);
});
const definitions = computed(() => {
  if (!view.value.params) return new Map<string, string>();
  const lang = FORMATS.find((f) => f.id === format.value)!.lang;
  return new Map((factory.value?.tools ?? []).map((t) => [t.name, highlightCode(toolSignature(t.name, t.parameters, format.value), lang)]));
});
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3><CoreFourIcon part="tools" :size="24" />Tools</h3>
        <p>Every tool the agent can call, grouped by the extension it comes from. Turn any tool off with one click; it applies from the agent's next request.</p>
      </div>
    </div>

    <div class="tool-toolbar">
      <label class="tool-search">
        <Search :size="14" class="faint" />
        <input v-model="query" class="input" placeholder="Search tools" aria-label="Search tools" />
      </label>
      <div class="segmented toggles" role="group" aria-label="Show">
        <button :class="{ on: titleOnly }" :aria-pressed="titleOnly" @click="view = { description: false, params: false }">Title Only</button>
        <button :class="{ on: view.description }" :aria-pressed="view.description" @click="view.description = !view.description">Description</button>
        <button :class="{ on: view.params }" :aria-pressed="view.params" @click="view.params = !view.params">Params</button>
      </div>
      <div v-if="view.params" class="segmented" role="radiogroup" aria-label="Definition format">
        <button v-for="f in FORMATS" :key="f.id" role="radio" :aria-checked="format === f.id" :class="{ on: format === f.id }" @click="format = f.id">
          {{ f.label }}
        </button>
      </div>
    </div>

    <div class="tool-list" :class="{ compact: titleOnly }">
      <section v-for="g in groups" :key="g.name" class="tool-group">
        <h4 class="eyebrow">{{ g.title }}<span v-if="!g.enabled" class="warn"> extension off</span></h4>
        <div class="items">
          <div v-for="tool in g.tools" :key="tool.name" class="tool-item" :class="{ off: !tool.enabled }" :title="titleOnly ? tool.description : undefined">
            <div class="tool-text">
              <div class="name">{{ tool.name }}</div>
              <div v-if="view.description" class="desc">{{ tool.description }}</div>
              <pre v-if="view.params" class="sig hljs"><code v-html="definitions.get(tool.name)" /></pre>
            </div>
            <button
              class="switch"
              :class="{ on: tool.enabled }"
              role="switch"
              :aria-checked="tool.enabled"
              :aria-label="`${tool.name} on or off`"
              :disabled="!g.enabled"
              @click="setTool(tool.name, !tool.enabled)"
            />
          </div>
        </div>
      </section>
      <p v-if="!groups.length" class="muted" style="text-align: center; margin: 32px 0">No tools match "{{ query }}".</p>
    </div>
  </div>
</template>
