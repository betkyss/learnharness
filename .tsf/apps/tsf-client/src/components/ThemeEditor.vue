<script setup lang="ts">
// Create or edit a custom theme: a name, dark or light, a theme to start from, its thirteen colors, the corner radius and
// the body font, with a live preview. Saves to settings.json through the same API the agent's tsf_themes uses. Global
// hotkeys pause while it is open; Esc leaves without a change.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { X } from "@lucide/vue";
import { THEME_COLORS, allThemes, customToTheme, themeById, themeCss, themeToCustom, type CustomTheme, type ThemeColor } from "@tsf/shared";
import { createTheme, factory, toast, ui, updateTheme } from "../lib/store";

const props = defineProps<{ theme?: CustomTheme }>();
const emit = defineEmits<{ close: [] }>();

const LABELS: Record<ThemeColor, string> = {
  bg: "Background",
  panel: "Panel",
  raised: "Raised",
  line: "Line",
  text: "Text",
  muted: "Muted text",
  faint: "Faint text",
  accent: "Accent",
  accentSoft: "Accent tint",
  onAccent: "Text on accent",
  ok: "Ok",
  warn: "Warn",
  bad: "Bad",
};
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const settings = computed(() => factory.value!.settings);
const themes = computed(() => allThemes(settings.value.customThemes));
const start = props.theme ?? { ...themeToCustom(themeById(settings.value.theme, settings.value.customThemes)), id: "", name: "" };
const draft = ref<Omit<CustomTheme, "id">>({ name: start.name, mode: start.mode, colors: { ...start.colors }, radius: start.radius, font: start.font });
const base = ref(settings.value.theme);
const apply = ref(true);

function startFrom(id: string) {
  base.value = id;
  const t = themeToCustom(themeById(id, settings.value.customThemes));
  draft.value = { ...draft.value, mode: t.mode, colors: { ...t.colors }, radius: t.radius, font: t.font };
}
/** <input type="color"> only takes #rrggbb. */
const six = (hex: string) => (/^#[0-9a-f]{3}$/i.test(hex) ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex.slice(0, 7));
const bad = computed(() => THEME_COLORS.filter((k) => !HEX.test(draft.value.colors[k])));
const preview = computed(() => (bad.value.length ? "" : themeCss(customToTheme({ ...draft.value, id: "preview" }))));

async function save() {
  if (!draft.value.name.trim() || bad.value.length) return;
  const ok = props.theme ? await updateTheme(props.theme.id, draft.value) : await createTheme({ ...draft.value, apply: apply.value });
  if (ok) {
    toast(props.theme ? `Saved ${draft.value.name}` : `Created ${draft.value.name}${apply.value ? ", now in use" : ""}`, "ok");
    emit("close");
  }
}
function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  emit("close");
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
    <section class="theme-editor" role="dialog" aria-modal="true" :aria-label="theme ? 'Edit theme' : 'Create theme'">
      <button class="icon-btn modal-close" aria-label="Exit" @click="emit('close')"><X :size="18" /></button>
      <div class="editor-form">
        <h3>{{ theme ? "Edit theme" : "Create theme" }}</h3>
        <div class="form">
          <div class="field-row">
            <div class="field">
              <label for="theme-name">Name</label>
              <input id="theme-name" v-model="draft.name" class="input" placeholder="Forest" />
            </div>
            <div class="field">
              <label for="theme-base">Start from</label>
              <select id="theme-base" class="select" :value="base" @change="startFrom(($event.target as HTMLSelectElement).value)">
                <option v-for="t in themes" :key="t.id" :value="t.id">{{ t.name }}</option>
              </select>
            </div>
          </div>
          <div class="field-row">
            <div class="field">
              <label>Mode</label>
              <div class="segmented">
                <button :class="{ on: draft.mode === 'dark' }" @click="draft.mode = 'dark'">Dark</button>
                <button :class="{ on: draft.mode === 'light' }" @click="draft.mode = 'light'">Light</button>
              </div>
            </div>
            <div class="field">
              <label>Font</label>
              <div class="segmented">
                <button :class="{ on: draft.font === 'sans' }" @click="draft.font = 'sans'">Sans</button>
                <button :class="{ on: draft.font === 'mono' }" @click="draft.font = 'mono'">Mono</button>
              </div>
            </div>
          </div>
          <div class="field">
            <label for="theme-radius">Corner radius {{ draft.radius }}px</label>
            <input id="theme-radius" v-model.number="draft.radius" type="range" min="0" max="24" step="1" />
          </div>
          <div class="color-grid">
            <label v-for="k in THEME_COLORS" :key="k" class="color-row" :class="{ bad: bad.includes(k) }">
              <input type="color" :value="six(draft.colors[k])" :aria-label="LABELS[k]" @input="draft.colors[k] = ($event.target as HTMLInputElement).value" />
              <span class="name">{{ LABELS[k] }}</span>
              <input v-model="draft.colors[k]" class="input mono hex" spellcheck="false" :aria-label="`${LABELS[k]} hex`" />
            </label>
          </div>
        </div>
      </div>

      <div class="editor-side">
        <div class="theme-live" :style="preview">
          <div class="live-card">
            <div class="live-label">Tests</div>
            <div class="live-value">212</div>
            <div class="live-note">passing on main</div>
          </div>
          <div class="live-card">
            <div class="live-title">Build health</div>
            <p class="live-muted">Three flaky tests this week.</p>
            <div class="live-row">
              <span class="live-badge ok">On track</span>
              <span class="live-badge warn">Flaky</span>
              <span class="live-badge bad">Failing</span>
            </div>
            <div class="live-row">
              <span class="live-btn primary">Rerun</span>
              <span class="live-btn">Details</span>
            </div>
          </div>
        </div>
        <p v-if="bad.length" class="bad" style="font-size: calc(12.5px * var(--text-scale)); margin: 10px 0 0">Fix the hex: {{ bad.map((k) => LABELS[k]).join(", ") }}.</p>
        <div class="editor-actions">
          <label v-if="!theme" class="use-now">
            <button class="switch" :class="{ on: apply }" type="button" role="switch" :aria-checked="apply" aria-label="Use it now" @click="apply = !apply" />
            Use it now
          </label>
          <span class="spacer" />
          <button class="btn" @click="emit('close')">Exit</button>
          <button class="btn primary" :disabled="!draft.name.trim() || bad.length > 0" @click="save">Save</button>
        </div>
      </div>
    </section>
  </div>
</template>
