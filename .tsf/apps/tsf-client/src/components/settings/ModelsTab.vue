<script setup lang="ts">
// Model, one of the core four: the tier the agent runs on now with its thinking level, and the stack of tiers and grades.
// With Full Model Names off (the default), real model names never show; turn it on to see and change them. Agent
// settings has the same switch.
import { computed, ref } from "vue";
import { Eye } from "@lucide/vue";
import { THINKING_LEVELS, tokens, type Grade, type StackModel, type Thinking, type ThinkingDisplay } from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import TierBadge from "../TierBadge.vue";
import { factory, patchSettings, toast } from "../../lib/store";

const state = computed(() => factory.value!);
const s = computed(() => state.value.settings);
const THINKING_DISPLAY_LABELS: { id: ThinkingDisplay; label: string }[] = [
  { id: "full", label: "Full Thinking" },
  { id: "entry", label: "Show Entry" },
  { id: "hide", label: "Hide" },
];
const current = computed(() => state.value.agent.model);
const drafts = ref<Record<string, string>>({});

const price = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${n % 1 ? n.toFixed(1) : n}`);

function stackWith(grade: Grade, change: Partial<StackModel>): StackModel[] {
  return s.value.models.stack.map((row) => (row.grade === grade ? { ...row, ...change } : row));
}
async function setModel(grade: Grade) {
  const id = drafts.value[grade]?.trim();
  if (!id || id === s.value.models.stack.find((r) => r.grade === grade)?.model) return;
  if (await patchSettings({ models: { stack: stackWith(grade, { model: id }) } })) toast(`${grade} now runs ${id}`, "ok");
  delete drafts.value[grade];
}
const setDefaultThinking = (grade: Grade, thinking: Thinking) => patchSettings({ models: { stack: stackWith(grade, { thinking }) } });
const use = (row: StackModel) => patchSettings({ agent: { model: row.grade, thinking: row.thinking } });
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3><CoreFourIcon part="model" :size="24" />Model</h3>
        <p>Models show as a tier and a grade, never by name. The stack maps each grade to a model on OpenRouter; change the mapping and every factory screen follows.</p>
      </div>
    </div>

    <div class="cards">
      <div class="card">
        <div class="card-head">
          <TierBadge :grade="current.grade" :model="current.model" large />
          <span class="spacer" />
          <span class="eyebrow">Running now</span>
        </div>
        <div v-if="current.thinkingLevels.length > 1" class="setting-line" style="margin-top: 18px">
          <span class="label wide">Thinking</span>
          <div class="segmented">
            <button v-for="level in current.thinkingLevels" :key="level" :class="{ on: state.agent.thinking === level }" @click="patchSettings({ agent: { thinking: level } })">
              {{ level }}
            </button>
          </div>
        </div>
        <p v-else class="desc">This model has no thinking levels.</p>
        <div class="setting-line" style="margin-top: 14px">
          <span class="label wide">Thinking in chat</span>
          <div class="segmented" role="radiogroup" aria-label="Thinking in chat">
            <button
              v-for="d in THINKING_DISPLAY_LABELS"
              :key="d.id"
              role="radio"
              :aria-checked="s.models.thinkingDisplay === d.id"
              :class="{ on: s.models.thinkingDisplay === d.id }"
              @click="patchSettings({ models: { thinkingDisplay: d.id } })"
            >
              {{ d.label }}
            </button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h4>Model stack</h4></div>
        <div style="margin-top: 12px">
          <div
            v-for="m in state.models"
            :key="m.grade"
            class="stack-row"
            :style="{ opacity: m.available ? 1 : 0.55 }"
          >
            <div>
              <TierBadge :grade="m.grade" :model="m.model" />
              <input
                v-if="!s.models.showAsTiers"
                class="input mono"
                style="margin-top: 8px; font-size: calc(12px * var(--text-scale)); padding: 6px 10px"
                :value="drafts[m.grade] ?? m.model"
                :aria-label="`Model for ${m.grade}`"
                @input="drafts[m.grade] = ($event.target as HTMLInputElement).value"
                @keydown.enter="setModel(m.grade)"
                @blur="setModel(m.grade)"
              />
            </div>
            <div class="muted" style="font-size: calc(12.5px * var(--text-scale)); font-variant-numeric: tabular-nums">
              <template v-if="m.available">
                {{ tokens(m.contextWindow) }} context<br />{{ price(m.cost.input) }} in {{ price(m.cost.output) }} out per M
                <Eye v-if="m.vision" :size="12" style="margin-left: 6px; vertical-align: -1px" />
              </template>
              <span v-else class="warn">Not on OpenRouter</span>
            </div>
            <select class="select stack-thinking" :value="m.thinking" :aria-label="`Default thinking for ${m.grade}`" @change="setDefaultThinking(m.grade, ($event.target as HTMLSelectElement).value as Thinking)">
              <option v-for="level in THINKING_LEVELS" :key="level" :value="level">{{ level }}</option>
            </select>
            <div class="stack-action">
              <span v-if="m.grade === current.grade" class="chip accent">Current</span>
              <button v-else class="btn small" :disabled="!m.available" @click="use(m)">Use</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h4>Full Model Names</h4>
          <span class="spacer" />
          <button
            class="switch"
            :class="{ on: !s.models.showAsTiers }"
            role="switch"
            :aria-checked="!s.models.showAsTiers"
            aria-label="Full Model Names"
            @click="patchSettings({ models: { showAsTiers: !s.models.showAsTiers } })"
          />
        </div>
        <p class="desc">On: each tier shows its real model name, and you can change which model each grade runs. Off: only SOTA, Workhorse and Lightweight with a grade.</p>
      </div>
    </div>
  </div>
</template>
