<script setup lang="ts">
import { computed, ref } from "vue";
import { GitCommitHorizontal, LoaderCircle, RefreshCw, ShieldAlert } from "@lucide/vue";
import { localCommitNextStep, type LocalCommitDecision, type LocalCommitRequest } from "@tsf/shared";
import { answerLocalCommit, factory, localCommitDiff, toast } from "../lib/store";

const props = defineProps<{ ticketId: string; request: LocalCommitRequest }>();
const pending = computed(() => props.request.status === "pending");
const titles = {
  pending: "Слияние заблокировано",
  failed: "Слияние остановлено",
  committed: "Локальный коммит создан",
  deferred: "Слияние отложено",
};
const submitting = ref(false);
const busy = computed(() => submitting.value || factory.value?.deployTarget.deploying);
const loading = ref(false);
const diff = ref<string>();
const expanded = ref(false);

async function toggleDiff() {
  expanded.value = !expanded.value;
  if (!expanded.value || diff.value !== undefined) return;
  loading.value = true;
  const result = await localCommitDiff(props.ticketId, props.request.key);
  loading.value = false;
  diff.value = result?.diff;
  if (!result) expanded.value = false;
}

async function submit(decision: LocalCommitDecision) {
  if (busy.value) return;
  submitting.value = true;
  const result = await answerLocalCommit(props.ticketId, props.request.key, decision);
  submitting.value = false;
  if (result) toast(result.message, result.status === "deployed" ? "ok" : "info", 6000);
}
</script>

<template>
  <section class="ticket-banner gate-pending local-commit">
    <div class="banner-head">
      <ShieldAlert :size="18" class="warn" />
      <strong>{{ titles[request.status] }}</strong>
      <span class="chip mono">{{ request.branch }}</span>
    </div>
    <template v-if="pending">
      <p class="gate-question">{{ request.summary }}</p>
      <ul class="mono">
        <li v-for="file in request.files" :key="file">{{ file }}</li>
      </ul>
      <div>
        <button class="btn small" :aria-expanded="expanded" :disabled="loading" @click="toggleDiff">
          <LoaderCircle v-if="loading" :size="14" class="spin" />
          {{ expanded ? "Скрыть diff" : "Посмотреть diff" }}
        </button>
      </div>
      <pre v-if="expanded && diff" class="mono" tabindex="0">{{ diff }}</pre>
      <div class="commit-message"><GitCommitHorizontal :size="16" /><code>{{ request.message }}</code></div>
      <p class="gate-question">{{ localCommitNextStep(request) }}</p>
    </template>
    <p v-if="request.committed" class="gate-question">Коммит {{ request.committed.slice(0, 9) }} сохранён в {{ request.branch }}.</p>
    <p v-if="request.error" class="gate-question">{{ request.error }}</p>
    <div class="gate-actions">
      <button class="btn primary" :disabled="busy" @click="submit(pending ? 'commit' : 'retry')">
        <LoaderCircle v-if="submitting" :size="15" class="spin" />
        <RefreshCw v-else-if="!pending" :size="15" />
        {{ pending ? "Закоммитить и продолжить" : "Повторить слияние" }}
      </button>
      <button v-if="pending" class="btn" :disabled="busy" @click="submit('defer')">Отложить</button>
    </div>
  </section>
</template>
