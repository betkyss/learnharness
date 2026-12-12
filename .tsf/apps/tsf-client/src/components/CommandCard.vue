<script setup lang="ts">
import { computed, ref } from "vue";
import { CheckCircle2, LoaderCircle, ShieldAlert, Terminal } from "@lucide/vue";
import { ago, COMMAND_OUTCOMES, type CommandDecision, type TicketGate } from "@tsf/shared";
import { answerCommand } from "../lib/store";

const props = defineProps<{ ticketId: string; gate: TicketGate }>();
const command = computed(() => props.gate.command!);
const pending = computed(() => props.gate.status === "pending");
const running = computed(() => props.gate.status === "running");
const busy = ref(false);

async function submit(decision: CommandDecision) {
  if (busy.value || !pending.value) return;
  busy.value = true;
  const accepted = await answerCommand(props.ticketId, command.value.key, decision);
  if (!accepted) busy.value = false;
}
</script>

<template>
  <section class="ticket-banner command-card" :class="!command.outcome ? 'gate-pending' : command.outcome === 'succeeded' ? 'gate-approved' : 'gate-rejected'">
    <div class="banner-head" aria-live="polite">
      <Terminal v-if="pending" :size="18" class="warn" />
      <LoaderCircle v-else-if="running" :size="18" class="spin" />
      <CheckCircle2 v-else-if="command.outcome === 'succeeded'" :size="18" class="ok" />
      <ShieldAlert v-else :size="18" class="bad" />
      <strong>{{ command.outcome ? COMMAND_OUTCOMES[command.outcome] : running ? "Выполняется команда" : "Выполнить команду?" }}</strong>
      <span class="spacer" />
      <span class="faint">{{ ago(gate.answeredAt ?? gate.askedAt) }}</span>
    </div>
    <p class="gate-question">{{ gate.question }}</p>
    <p v-if="pending" class="gate-question">{{ command.impact }}</p>
    <div class="mono command-context">
      <div>{{ command.account }}</div>
      <div>{{ command.cwd }}</div>
      <div>{{ command.branch }} &nbsp; {{ gate.commit.slice(0, 9) }}</div>
    </div>
    <details :open="pending || running">
      <summary>Команда Bash</summary>
      <pre class="mono" tabindex="0">{{ command.script }}</pre>
    </details>
    <pre v-if="gate.note" class="mono" tabindex="0">{{ gate.note }}</pre>
    <div v-if="pending" class="gate-actions">
      <button class="btn primary" :disabled="busy" @click="submit('run')">Выполнить один раз</button>
      <button class="btn" :disabled="busy" @click="submit('decline')">Отклонить</button>
    </div>
  </section>
</template>
