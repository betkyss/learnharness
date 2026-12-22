<script setup lang="ts">
// Jobs: durable jobs, one file each in .tsf/apps/tsf-server/jobs/. Each run is a list of steps (code, classifier, subagent,
// agent), saved as it goes, so a restart picks it up at the step it was on. Run one now, follow it step by step, or
// schedule it in Cron. The agent does the same with jobs_list, jobs_run and jobs_read.
import { computed, ref, watch } from "vue";
import { Bot, Braces, Check, CircleAlert, GitFork, LoaderCircle, Play, Square, Tags, Workflow } from "@lucide/vue";
import LearningDiagnostics from "./LearningDiagnostics.vue";
import LearningRun from "./LearningRun.vue";
import { LEARNING_JOB, ago, clip, describeCron, duration, relativeDates, usd, type JobRunInfo, type JobStepKind } from "@tsf/shared";
import { switchMember, factory, getJobRun, openLearning, openSettings, openTicket, runJob, stopJobRun, toast, ui } from "../../lib/store";

const jobs = computed(() => factory.value?.jobs ?? []);
const extra = ref<JobRunInfo>();
const runs = computed(() => {
  const recent = factory.value?.jobRuns ?? [];
  return extra.value && !recent.some(r => r.id === extra.value!.id) ? [extra.value, ...recent] : recent;
});
function report(run: JobRunInfo) {
  const result = run.result as { pageId?: string; remaining?: boolean; benchmark?: unknown } | undefined;
  const root = result?.pageId?.match(/^learning-friction-(\d+)$/)?.[1];
  if (root && !result?.benchmark) {
    const current = factory.value?.learningPeriods?.find(x => x.id === Number(root));
    if (!current) return;
    if (current.run !== run.id) return { ...result, remaining: false };
  }
  return result;
}
const requests = computed(() => factory.value?.tickets.filter(t => t.learningRunId && t.status === "review") ?? []);
function showRequest(id: string) {
  ui.settings.open = false;
  openTicket(id);
}
const started = (r: JobRunInfo) => { open.value = r.id; toast("Запущен анализ №" + r.id, "ok"); };
const open = ref<number | undefined>(ui.focusJobRun ?? undefined);
watch(() => ui.focusJobRun, async id => {
  if (!id) return;
  open.value = id;
  if (!runs.value.some(r => r.id === id)) extra.value = await getJobRun(id);
}, { immediate: true });
const shown = computed(() => runs.value.find((r) => r.id === open.value));

const KIND: Record<JobStepKind, { label: string; icon: unknown }> = {
  code: { label: "Code", icon: Braces },
  classify: { label: "Classifier", icon: Tags },
  subagent: { label: "Subagent", icon: GitFork },
  agent: { label: "Agent", icon: Bot },
};
const scheduled = (id: string) => (factory.value?.cron ?? []).find((c) => c.job === id && !c.suggested);

async function start(id: string, name: string) {
  const run = await runJob(id);
  if (run) {
    open.value = run.id;
    toast(`${name} started: run ${run.id}`, "ok");
  }
}
async function stop(run: JobRunInfo) {
  if (await stopJobRun(run.id)) toast(`Stopped run ${run.id}`);
}
function openSubagent(id: string, member?: string) {
  if (member && member !== ui.member) switchMember(member);
  ui.focusSubagent = id;
  openSettings("subagents");
}
const took = (run: { startedAt: number; endedAt?: number }) => duration((run.endedAt ?? Date.now()) - run.startedAt) || "0s";
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Jobs</h3>
        <p>Prebuilt workflows of code plus agents. Your in-loop agent writes them in <span class="mono">apps/tsf-server/jobs/</span>; the factory runs them.</p>
      </div>
    </div>

    <div v-if="!jobs.length" class="empty" style="height: auto; padding: 56px 0">
      <span class="glyph"><Workflow :size="28" /></span>
      <h2 style="font-size: calc(18px * var(--text-scale))">No jobs yet</h2>
      <p>Ask your in-loop agent to write one: "/tsf add a job that checks the build every hour and only wakes the agent when it fails".</p>
    </div>

    <div class="cards">
      <article v-for="job in jobs" :key="job.id" class="card">
        <div class="card-head">
          <h4><Workflow :size="16" />{{ job.name }}</h4>
          <span class="chip mono">{{ job.id }}</span>
          <span v-if="scheduled(job.id)" class="chip accent">{{ scheduled(job.id)!.enabled ? describeCron(scheduled(job.id)!.schedule) : "Scheduled, off" }}</span>
          <span v-else-if="job.schedule" class="chip">Suggests {{ describeCron(job.schedule) }}</span>
          <span class="spacer" />
          <button v-if="job.id !== LEARNING_JOB" class="btn small" :disabled="!!job.error" @click="start(job.id, job.name)"><Play :size="13" />Run now</button>
          <button class="btn small ghost" @click="openSettings('cron')">Schedule</button>
        </div>
        <p class="desc">{{ job.description }}</p>
        <p v-if="job.error" class="desc bad">Does not load: {{ job.error }}</p>
        <LearningRun v-if="job.id === LEARNING_JOB && !job.error" @started="started" />
        <template v-if="job.id === LEARNING_JOB">
          <button v-for="ticket in requests" :key="ticket.id" class="btn small" @click="showRequest(ticket.id)">
            Открыть тикет по запуску №{{ ticket.learningRunId }}
          </button>
        </template>
        <div class="meta"><span class="mono faint">{{ job.file }}</span></div>
      </article>
    </div>

    <h4 v-if="runs.length" class="eyebrow" style="margin: 28px 0 10px">Runs</h4>
    <table v-if="runs.length" class="runs">
      <colgroup><col style="width: 40px" /><col style="width: 160px" /><col style="width: 90px" /><col /><col style="width: 84px" /><col style="width: 92px" /><col style="width: 70px" /></colgroup>
      <thead><tr><th /><th>Job</th><th>From</th><th>Summary</th><th>When</th><th class="num">Cost</th><th class="num">Time</th></tr></thead>
      <tbody>
        <template v-for="run in runs" :key="run.id">
          <tr class="run" :class="{ open: open === run.id }" @click="open = open === run.id ? undefined : run.id">
            <td>
              <LoaderCircle v-if="run.status === 'running'" :size="14" class="spin accent" />
              <CircleAlert v-else-if="run.status === 'failed'" :size="14" class="bad" />
              <Square v-else-if="run.status === 'stopped'" :size="13" class="faint" />
              <Check v-else :size="14" class="ok" />
            </td>
            <td>{{ run.jobName }} <span class="faint mono">#{{ run.id }}</span></td>
            <td><span class="chip" :class="{ accent: run.trigger !== 'user' }">{{ { agent: "Agent", cron: "Cron", user: "You" }[run.trigger] }}</span></td>
            <td class="prompt-cell" :title="run.summary ?? run.error">{{ run.error ?? run.summary ?? (run.status === "running" ? `${run.steps.length} steps so far` : "") }}</td>
            <td class="muted" style="white-space: nowrap">{{ ago(run.startedAt) }}</td>
            <td class="num">{{ usd(run.cost) }}</td>
            <td class="num muted">{{ took(run) }}</td>
          </tr>
          <tr v-if="open === run.id && shown">
            <td colspan="7" class="steps-cell" style="padding: 0">
              <div v-if="shown.jobId === LEARNING_JOB" style="padding: 12px">
                <p>{{ shown.error ?? shown.summary }}</p>
                <LearningDiagnostics :run="shown" />
                <button v-if="report(shown)?.pageId" class="btn" @click="openLearning(report(shown)!.pageId!)">Открыть отчёт</button>
                <LearningRun v-if="report(shown)?.remaining" :resume="shown" @started="started" />
              </div>
              <div class="steps">
                <div v-for="step in shown.steps" :key="step.key" class="step">
                  <span>
                    <LoaderCircle v-if="step.status === 'running'" :size="14" class="spin accent" />
                    <component :is="KIND[step.kind].icon" v-else :size="14" :class="step.status === 'failed' ? 'bad' : 'accent'" />
                  </span>
                  <span class="what">{{ step.key }}<br /><span class="faint">{{ KIND[step.kind].label }}</span></span>
                  <span class="preview">{{ step.note ? relativeDates(clip(step.note, 400)) : step.status === "running" ? "Working" : "" }}<template v-if="step.subagentId">&ensp;<button class="btn small ghost" @click.stop="openSubagent(step.subagentId, shown.traceMember)">{{ step.subagentId }}</button></template></span>
                  <span class="figures">{{ step.cost ? usd(step.cost) : "" }}<br />{{ took(step) }}</span>
                </div>
                <div v-if="!shown.steps.length" class="muted" style="padding: 12px 0">No steps yet.</div>
                <div v-if="shown.error" class="step"><span><CircleAlert :size="14" class="bad" /></span><span class="what bad">Error</span><span class="preview">{{ shown.error }}</span><span /></div>
                <div v-if="shown.status === 'running'" style="padding: 10px 0"><button class="btn small ghost danger" @click.stop="stop(shown)"><Square :size="12" />Stop run</button></div>
              </div>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>
