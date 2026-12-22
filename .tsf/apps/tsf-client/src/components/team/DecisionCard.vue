<script setup lang="ts">
// A decision an agent asked the engineer for, as its own card in the thread: the question, then the controls its kind
// takes (Yes and No, one option, several options, or an amount on a slider), and Other for the engineer's own words.
// Once answered it shows the answer and when. The answer goes back to whoever asked, as the engineer's message.
import { computed, nextTick, ref } from "vue";
import { Check, Scale, X } from "@lucide/vue";
import { decisionAnswerText, type DecisionReply, type TeamMessage } from "@tsf/shared";
import { ago } from "../../lib/clock";
import { decide, roleOf } from "../../lib/store";

const props = defineProps<{ message: TeamMessage; conversation: string }>();
const d = computed(() => props.message.decision!);
const answered = computed(() => d.value.answer);
const KIND = { "yes-no": "Yes or no", choice: "Pick one", multi: "Pick any", amount: "How much" } as const;

const busy = ref(false);
async function answer(reply: DecisionReply) {
  if (busy.value || answered.value) return;
  busy.value = true;
  try {
    if (await decide(props.conversation, props.message.id, reply)) other.value = null;
  } finally {
    busy.value = false;
  }
}

// Multi: the options picked so far, kept in the options' order.
const picked = ref<string[]>([]);
const toggle = (o: string) => (picked.value = (d.value.options ?? []).filter((x) => (x === o ? !picked.value.includes(o) : picked.value.includes(x))));

// Amount: the slider, at the agent's suggestion to start.
const amount = ref(d.value.default ?? d.value.min ?? 0);
const decimals = computed(() => (String(d.value.step ?? 1).split(".")[1] ?? "").length);
const fmt = (n: number) => `${n.toFixed(decimals.value)}${d.value.unit ? ` ${d.value.unit}` : ""}`;

// Other: the engineer's own words, confirmed in place.
const other = ref<string | null>(null);
const otherBox = ref<HTMLTextAreaElement>();
async function openOther() {
  other.value = other.value ?? "";
  await nextTick();
  otherBox.value?.focus();
}
function onOtherKey(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (other.value?.trim()) void answer({ other: other.value.trim() });
  } else if (e.key === "Escape") {
    e.stopPropagation();
    other.value = null;
  }
}
</script>

<template>
  <div v-if="answered?.ignored" class="decision-ignored faint small"><X :size="12" />Ignored: {{ d.question }}, {{ ago(answered.at) }}</div>
  <div v-else-if="answered?.withdrawn" class="decision-ignored faint small">
    <X :size="12" />Withdrawn by {{ roleOf(message.from) }}, {{ ago(answered.at) }}: {{ d.question }} {{ answered.reasoning }}
  </div>
  <div v-else class="decision" :class="{ done: answered, busy }" role="group" :aria-label="`Decision: ${d.question}`">
    <div class="decision-head">
      <span class="decision-badge"><Scale :size="13" />{{ answered ? "Decided" : `Decision for ${roleOf("engineer")}` }}</span>
      <span class="decision-kind faint small">{{ KIND[d.kind] }}</span>
      <button v-if="!answered" class="icon-btn small decision-x" title="Ignore: close it unanswered" aria-label="Ignore the decision" :disabled="busy" @click="answer({ ignored: true })"><X :size="15" /></button>
    </div>
    <div class="decision-q">{{ d.question }}</div>

    <div v-if="answered" class="decision-answer">
      <Check :size="15" /><span>{{ decisionAnswerText(d, answered) }}</span><span class="faint small">{{ ago(answered.at) }}</span>
    </div>
    <template v-else>
      <div v-if="d.kind === 'yes-no'" class="decision-row">
        <button class="btn primary" :disabled="busy" @click="answer({ value: 'Yes' })">Yes</button>
        <button class="btn" :disabled="busy" @click="answer({ value: 'No' })">No</button>
        <button class="btn ghost" :class="{ on: other !== null }" @click="openOther">Other</button>
      </div>

      <div v-else-if="d.kind === 'choice'" class="decision-options">
        <button v-for="(o, i) in d.options" :key="o" class="decision-option" :disabled="busy" @click="answer({ value: o })">
          <span class="decision-n mono">{{ i + 1 }}</span>{{ o }}
        </button>
        <button class="decision-option ghost" :class="{ on: other !== null }" @click="openOther"><span class="decision-n mono">+</span>Other</button>
      </div>

      <template v-else-if="d.kind === 'multi'">
        <div class="decision-options">
          <button v-for="o in d.options" :key="o" class="decision-option" :class="{ on: picked.includes(o) }" :aria-pressed="picked.includes(o)" @click="toggle(o)">
            <span class="decision-check"><Check v-if="picked.includes(o)" :size="12" /></span>{{ o }}
          </button>
        </div>
        <div class="decision-row">
          <button class="btn primary" :disabled="busy || !picked.length" @click="answer({ value: picked })">Confirm {{ picked.length || "" }}</button>
          <button class="btn ghost" :class="{ on: other !== null }" @click="openOther">Other</button>
        </div>
      </template>

      <template v-else>
        <div class="decision-amount">
          <span class="faint small mono">{{ fmt(d.min ?? 0) }}</span>
          <input v-model.number="amount" type="range" :min="d.min" :max="d.max" :step="d.step" :aria-label="d.question" />
          <span class="faint small mono">{{ fmt(d.max ?? 100) }}</span>
          <span class="decision-value mono">{{ fmt(amount) }}</span>
        </div>
        <div class="decision-row">
          <button class="btn primary" :disabled="busy" @click="answer({ value: amount })">Confirm {{ fmt(amount) }}</button>
          <button class="btn ghost" :class="{ on: other !== null }" @click="openOther">Other</button>
        </div>
      </template>

      <div v-if="other !== null" class="decision-other">
        <textarea ref="otherBox" v-model="other" class="textarea" rows="2" placeholder="Your answer, in your own words" aria-label="Other answer" @keydown="onOtherKey" />
        <div class="decision-row">
          <button class="btn small primary" :disabled="busy || !other.trim()" @click="answer({ other: other.trim() })">Confirm</button>
          <button class="btn small ghost" @click="other = null">Cancel</button>
        </div>
      </div>
    </template>
  </div>
</template>
