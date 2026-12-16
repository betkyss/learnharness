<script setup lang="ts">
import { computed, ref } from "vue";
import { LEARNING_BUDGET, LEARNING_JOB, learningWindow, sourceName, type JobRunInfo, type LearningWindow } from "@tsf/shared";
import { factory, runJob } from "../../lib/store";

const props = defineProps<{ resume?: JobRunInfo }>();
const emit = defineEmits<{ started: [run: JobRunInfo] }>();
const source = ref("macbook");
const choice = ref("24h");
const amount = ref(3);
const unit = ref("w");
const from = ref("");
const to = ref("");
const budget = ref(LEARNING_BUDGET);
const busy = ref(false);
const period = computed(() => {
  if (choice.value === "length") return String(amount.value) + unit.value;
  if (choice.value === "dates" || choice.value === "range") return { from: from.value, to: to.value };
  return choice.value;
});
function selected() {
  if (props.resume) return (props.resume.result as { window: LearningWindow }).window;
  return learningWindow({ period: period.value, source: source.value }, Date.now());
}
const error = computed(() => {
  if (typeof budget.value !== "number" || budget.value < 0) return "Укажи бюджет.";
  try { selected(); } catch (e) { return (e as Error).message; }
  return "";
});
const overlap = computed(() => {
  if (props.resume || error.value) return false;
  const w = selected();
  return factory.value?.learningPeriods?.some(r => r.source === w.source && r.start < w.end && w.start < r.end);
});
async function start() {
  if (busy.value || error.value) return;
  busy.value = true;
  try {
    const input = props.resume ? { resumeRunId: props.resume.id } : { period: period.value, source: source.value };
    const run = await runJob(LEARNING_JOB, { ...input, budget: budget.value });
    if (run) emit("started", run);
  } finally { busy.value = false; }
}
</script>

<template>
  <form class="learning-form" @submit.prevent="start">
    <template v-if="!resume">
      <label>Где искать уроки
        <select v-model="source" class="input"><option value="macbook">MacBook</option><option value="local">Этот компьютер</option></select>
      </label>
      <label>Период по Москве
        <select v-model="choice" class="input" @change="from = to = ''">
          <option value="24h">Последние 24 часа</option><option value="length">Последние часы, дни или недели</option>
          <option value="previous-month">Прошлый месяц</option><option value="dates">По датам включительно</option>
          <option value="range">С точностью до минуты</option><option value="all">Вся история</option>
        </select>
      </label>
      <template v-if="choice === 'length'">
        <label>Сколько<input v-model.number="amount" class="input" type="number" min="1" step="1" required /></label>
        <label>Единица времени<select v-model="unit" class="input"><option value="h">Часы</option><option value="d">Дни</option><option value="w">Недели</option></select></label>
      </template>
      <template v-if="choice === 'range' || choice === 'dates'">
        <label>С<input v-model="from" class="input" :type="choice === 'dates' ? 'date' : 'datetime-local'" required /></label>
        <label>По<input v-model="to" class="input" :type="choice === 'dates' ? 'date' : 'datetime-local'" required /></label>
      </template>
    </template>
    <label>{{ resume ? "Дополнительный бюджет, $" : "Бюджет, $" }}
      <input v-model.number="budget" class="input" type="number" min="0" step="0.01" required />
    </label>
    <button class="btn primary" type="submit" :disabled="busy || !!error">{{ resume ? "Продолжить анализ" : "Создать отчёт" }}</button>
    <span v-if="!error" class="notice faint">
      {{ selected().title }} МСК, {{ sourceName(selected().source) }}. Внешние модели получат диалоги и фрагменты кода и промптов LearnHarness.
      Последний ответ может превысить бюджет. Если уроков нет, стоимость $0.
    </span>
    <span v-if="overlap" class="notice warn">Этот период пересекается с прошлым отчётом. Повторный анализ тех же реплик оплачивается заново.</span>
    <span v-if="error && (from && to || typeof budget !== 'number' || budget < 0 || choice === 'length')" class="bad">{{ error }}</span>
  </form>
</template>

<style scoped>
.learning-form { display:flex; flex-wrap:wrap; align-items:flex-end; gap:12px; margin:14px 0 6px }
.learning-form label { display:grid; gap:5px; font-size:calc(13px * var(--text-scale)); min-width:0 }
.learning-form input[type=number] { width:104px }
.learning-form .input { max-width:100% }
.notice { flex-basis:100%; line-height:1.5; font-size:calc(13px * var(--text-scale)) }
</style>
