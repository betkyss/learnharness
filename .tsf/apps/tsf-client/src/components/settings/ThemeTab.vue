<script setup lang="ts">
// Theme: one click restyles the whole factory, pages included. Built-in themes live in apps/shared/src/themes.ts; custom
// ones in settings.json, made with Create theme here or by the agent's tsf_themes.
import { computed, ref } from "vue";
import { Check, Pencil, Plus, Trash2 } from "@lucide/vue";
import { THEMES, allThemes, type CustomTheme } from "@tsf/shared";
import ThemeEditor from "../ThemeEditor.vue";
import { ask, deleteTheme, factory, patchSettings } from "../../lib/store";

const current = computed(() => factory.value?.settings.theme);
const custom = computed(() => factory.value?.settings.customThemes ?? []);
const themes = computed(() => allThemes(custom.value));
const isCustom = (id: string) => !THEMES.some((t) => t.id === id);
const editor = ref<{ theme?: CustomTheme }>();

function edit(id: string) {
  editor.value = { theme: custom.value.find((t) => t.id === id) };
}
async function remove(id: string, name: string) {
  const message = `"${name}" goes away.${current.value === id ? " The factory switches to the default theme." : ""}`;
  if (await ask({ title: "Delete this theme?", message, confirm: "Delete", danger: true })) await deleteTheme(id);
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Theme</h3>
        <p>Restyles the whole factory and every page. Factory is the default; Create theme makes your own.</p>
      </div>
    </div>
    <div class="themes">
      <div
        v-for="t in themes"
        :key="t.id"
        class="theme-card"
        :class="{ on: current === t.id }"
        role="button"
        tabindex="0"
        @click="patchSettings({ theme: t.id })"
        @keydown.enter="patchSettings({ theme: t.id })"
      >
        <div class="theme-preview" :style="{ background: t.vars.bg }">
          <div class="a" :style="{ background: t.vars.panel, border: `1px solid ${t.vars.line}` }">
            <i :style="{ background: t.vars.text, width: '60%' }" />
            <i :style="{ background: t.vars.muted, width: '85%' }" />
            <i :style="{ background: t.vars.accent, width: '40%' }" />
            <i :style="{ background: t.vars.ok, width: '30%' }" />
          </div>
          <div class="b" :style="{ background: t.vars.raised, border: `1px solid ${t.vars.line}` }">
            <i :style="{ background: t.vars.accent }" />
            <i :style="{ background: t.vars.faint }" />
            <i :style="{ background: t.vars.faint, width: '70%' }" />
          </div>
        </div>
        <div class="theme-name">
          <span>{{ t.name }}</span>
          <span class="theme-meta">
            <template v-if="isCustom(t.id)">
              <button class="icon-btn small" :aria-label="`Edit ${t.name}`" @click.stop="edit(t.id)"><Pencil :size="13" /></button>
              <button class="icon-btn small" :aria-label="`Delete ${t.name}`" @click.stop="remove(t.id, t.name)"><Trash2 :size="13" /></button>
            </template>
            <Check v-if="current === t.id" :size="16" class="accent" />
            <span v-else class="faint" style="font-size: calc(12px * var(--text-scale))">{{ isCustom(t.id) ? "custom" : t.mode }}</span>
          </span>
        </div>
      </div>
      <button class="theme-card theme-create" @click="editor = {}">
        <Plus :size="22" />
        <span>Create theme</span>
      </button>
    </div>
    <ThemeEditor v-if="editor" :theme="editor.theme" @close="editor = undefined" />
  </div>
</template>
