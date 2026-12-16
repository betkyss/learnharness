<script setup lang="ts">
import { computed } from "vue";
import { sourceName, usd, type JobRunInfo, type LearningWindow } from "@tsf/shared";
import { factory } from "../../lib/store";

interface Result {
  window: LearningWindow;
  preliminary?: boolean;
  severityOnly?: boolean;
  verificationOnly?: boolean;
  errors: string[];
  metrics: Record<string,number>;
  costs: { total: number; classify: number; agent: number; subagent: number; repair?: number; global?: number; verification?: number; severity?: number };
}
const props = defineProps<{ run: JobRunInfo }>();
const data = computed(() => props.run.result as Result | undefined);
const legacy = computed(() => factory.value?.learningPeriods?.find(p => p.run === props.run.id)?.legacyMetrics);
const m = computed(() => ({ ...data.value?.metrics, ...legacy.value }));
const costs = computed(() => data.value?.costs);
const issues = computed(() => {
  const counts = new Map<string,number>();
  for (const raw of data.value?.errors ?? []) {
    const reason = raw.replace(/^[a-f0-9]{20}(, [a-f0-9]{20})* — /,"")
      .replace("отклонена находка с ошибкой полей или доказательств","Не удалось подтвердить находку по исходным репликам");
    counts.set(reason,(counts.get(reason) ?? 0)+1);
  }
  return [...counts];
});
</script>

<template>
  <div v-if="data?.metrics && costs" class="quality">
    <template v-if="!data.severityOnly && !data.verificationOnly">
    <strong>{{ sourceName(data.window.source) }}, {{ data.window.title }} МСК</strong>
    <div>Уроков — {{ m.chats }}, сообщений — {{ m.messages }}, проверок — {{ m.checks }}</div>
    <div>Секций — {{ m.sections }}, оценено — {{ m.assessed }}, отобрано — {{ m.selected }}, исследовано — {{ m.investigated }}</div>
    <div v-if="m.unprocessed">Осталось обработать секций — {{ m.unprocessed }}</div>
    <div v-if="m.raw != null">Находок — {{ m.raw }}, исправлено — {{ m.repaired }}, отклонено — {{ m.rejected }}, повторов — {{ m.duplicates }}</div>
    <div v-if="m.pendingRepair">Ожидают исправления ссылок — {{ m.pendingRepair }}</div>
    <div>Уникальных эпизодов — {{ m.findings }}, проблем — {{ m.problems }}, повторяющихся — {{ m.recurring }}</div>
    </template>
    <div v-if="m.unchecked != null">
      По исходникам подтверждено — {{ m.problems }}, уже исправлено — {{ m.fixed }},
      недостаточно доказательств — {{ m.uncertain }}, осталось проверить — {{ m.unchecked }}.
      Расход на проверку — {{ usd(costs.verification ?? 0) }}.
    </div>
    <div v-if="m.graded != null">
      Критичность определена для {{ m.graded }} из {{ m.problems }} проблем.
      Недостаточно данных — {{ m.insufficient }}, без оценки — {{ m.ungraded }}.
      <span v-if="m.reused">Сохранено прежних оценок — {{ m.reused }}.</span>
      Расход на оценку — {{ usd(costs.severity ?? 0) }}.
    </div>
    <div v-if="legacy || data.preliminary" class="warn">Предварительная группировка. Проверка между частями не завершена.</div>
    <div v-if="!data.severityOnly && !data.verificationOnly" class="muted">
      Отбор секций {{ usd(costs.classify - (costs.severity ?? 0)) }}, исследования {{ usd(costs.subagent - (costs.repair ?? 0)) }},
      исправление ссылок {{ usd(costs.repair ?? 0) }}, обобщение {{ usd(costs.agent - (costs.global ?? 0) - (costs.verification ?? 0)) }},
      сопоставление и проверка {{ usd(costs.global ?? 0) }}. Всего за запуск {{ usd(costs.total) }}.
    </div>
    <div v-for="[reason,n] of issues" :key="reason" class="warn">{{ reason }} — {{ n }}</div>
  </div>
</template>

<style scoped>
.quality { display:grid; gap:5px; margin:10px 0 16px; line-height:1.55; white-space:normal; overflow-wrap:anywhere }
</style>
