<script setup lang="ts">
// Cron: work on a schedule, in two kinds. Cron prompts send the agent a prompt on every run: quick, free form agent
// work. Cron jobs run a durable job file on every run: code based work that calls the classifier, subagents or the agent
// only where it needs them. A job file that suggests a schedule shows here off, until you turn it on.
import { computed, ref } from "vue";
import { CalendarClock, Maximize2, Minimize2, Pencil, Play, Plus, Trash2, Workflow } from "@lucide/vue";
import { LEARNING_JOB, LEARNING_BUDGET, ago, CRON_PRESETS, describeCron, until, type CronStatus } from "@tsf/shared";
import { markdown } from "../../lib/markdown";
import { ask, createCron, deleteCron, factory, openSettings, patchSettings, runCron, toast, updateCron } from "../../lib/store";

/** Jobs whose whole prompt shows, instead of the card's scrolling box. */
const full = ref(new Set<string>());
const toggleFull = (id: string) => (full.value.has(id) ? full.value.delete(id) : full.value.add(id));

/** The user prompt format (the skill's prompts.md): shown in an empty prompt box as the shape to fill. */
const PROMPT_FORMAT = [
  "## Purpose", "", "What one run produces and why it matters.", "",
  "## Variables", "", "- `PAGE`: Pulse", "",
  "## Instructions", "", "- Rules and edge cases that are not steps.", "",
  "## Workflow", "", "1. The steps for one run, using variables by name.", "",
  "## Definition Of Done", "", "- What must be true before the reply, ending with the reply's shape.",
].join("\n");

const entries = computed(() => factory.value?.cron ?? []);
const jobFiles = computed(() => (factory.value?.jobs ?? []).filter((j) => !j.error));
const editing = ref<{ kind: "prompt" | "job"; id: string | "new" }>();
const isEditing = (job: CronStatus) => editing.value?.id === job.id;
const prompts = computed(() => entries.value.filter((j) => j.kind === "prompt" && !isEditing(j)));
const jobs = computed(() => entries.value.filter((j) => j.kind === "job" && !isEditing(j)));
const form = ref({ name: "", schedule: "0 9 * * 1-5", prompt: "", job: "", enabled: true });
const fiveFields = computed(() => form.value.schedule.trim().split(/\s+/).length === 5);
const canSave = computed(() => !!form.value.name.trim() && fiveFields.value && (editing.value?.kind === "job" ? !!form.value.job : !!form.value.prompt.trim()));

function startNew(kind: "prompt" | "job") {
  const job = jobFiles.value[0];
  form.value = { name: kind === "job" ? (job?.name ?? "") : "", schedule: kind === "job" ? (job?.schedule ?? "0 9 * * *") : "0 9 * * 1-5", prompt: "", job: job?.id ?? "", enabled: true };
  editing.value = { kind, id: "new" };
}
function startEdit(job: CronStatus) {
  form.value = { name: job.name, schedule: job.schedule, prompt: job.prompt, job: job.job ?? "", enabled: job.enabled };
  editing.value = { kind: job.kind, id: job.id };
}
function pickJob(id: string) {
  const job = jobFiles.value.find((j) => j.id === id);
  form.value.job = id;
  if (job && (!form.value.name.trim() || jobFiles.value.some((j) => j.name === form.value.name))) form.value.name = job.name;
  if (job?.schedule) form.value.schedule = job.schedule;
}
function confirmLearning() {
  return ask({ title: "Включить ежедневный анализ уроков?",
    message: `В 08:00 МСК внешние модели получат диалоги с MacBook за предыдущие сутки и фрагменты кода и промптов LearnHarness. Бюджет $${LEARNING_BUDGET} на запуск, без уроков $0. Последний ответ может превысить бюджет. Повторных запросов на каждый день не будет.`,
    confirm: "Разрешить и включить" });
}
async function toggle(job: CronStatus) {
  const consent = job.job === LEARNING_JOB && !job.enabled;
  if (consent && !await confirmLearning()) return;
  await updateCron(job.id, { enabled: !job.enabled, allowExternal: consent });
}
async function save() {
  const e = editing.value!;
  const body = e.kind === "job" ? { name: form.value.name, schedule: form.value.schedule, job: form.value.job, enabled: form.value.enabled } : { name: form.value.name, schedule: form.value.schedule, prompt: form.value.prompt, enabled: form.value.enabled };
  const current = entries.value.find(job => job.id === e.id);
  const allowExternal = e.kind === "job" && form.value.job === LEARNING_JOB && body.enabled &&
    !(current?.enabled && current.job === LEARNING_JOB && current.schedule === body.schedule);
  if (allowExternal && !await confirmLearning()) return;
  const ok = e.id === "new" ? await createCron({ ...body, allowExternal }) : await updateCron(e.id, { ...body, allowExternal });
  if (ok) {
    toast(e.id === "new" ? `Scheduled ${form.value.name}` : `Saved ${form.value.name}`, "ok");
    editing.value = undefined;
  }
}
async function run(job: CronStatus) {
  if (job.job === LEARNING_JOB) return openSettings("jobs");
  if (await runCron(job.id)) toast(job.kind === "job" ? `${job.name} started` : `${job.name} sent to the agent`, "ok");
}
async function remove(job: CronStatus) {
  if (await ask({ title: `Delete this cron ${job.kind}?`, message: `"${job.name}" stops running. Its past runs stay in traces.`, confirm: "Delete", danger: true }))
    await deleteCron(job.id);
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Cron</h3>
        <p>Work on a schedule, in {{ factory?.timeZone }}. Cron prompts send the agent a prompt. Cron jobs run a durable job.</p>
      </div>
    </div>

    <div class="card" style="margin-bottom: 18px">
      <div class="card-head">
        <h4>Show Cron Runs</h4>
        <span class="spacer" />
        <button
          class="switch"
          :class="{ on: factory?.settings.showCronRuns }"
          role="switch"
          :aria-checked="!!factory?.settings.showCronRuns"
          aria-label="Show Cron Runs"
          @click="patchSettings({ showCronRuns: !factory?.settings.showCronRuns })"
        />
      </div>
      <p class="desc">
        Every scheduled run in the agent panel, the ones a gate skips too. A run that fires always shows; a skipped one only
        with this on, as one line that counts the skips in a row.
      </p>
    </div>

    <Transition name="tab">
      <div v-if="editing" class="card" style="margin-bottom: 18px; border-color: var(--accent)">
        <div class="form">
          <span class="eyebrow">{{ editing.kind === "job" ? "Cron job" : "Cron prompt" }}</span>
          <div v-if="editing.kind === 'job'" class="field">
            <label for="cron-job">Job</label>
            <select id="cron-job" class="input" :value="form.job" @change="pickJob(($event.target as HTMLSelectElement).value)">
              <option v-for="j in jobFiles" :key="j.id" :value="j.id">{{ j.name }}</option>
            </select>
            <span class="help">{{ jobFiles.find((j) => j.id === form.job)?.description || "A job is a file in .tsf/apps/tsf-server/jobs/." }}</span>
          </div>
          <div class="field">
            <label for="cron-name">Name</label>
            <input id="cron-name" v-model="form.name" class="input" placeholder="Morning pulse" />
          </div>
          <div class="field">
            <label for="cron-schedule">Schedule</label>
            <div class="row" style="display: flex; flex-wrap: wrap; gap: 8px">
              <button v-for="p in CRON_PRESETS" :key="p.schedule" class="btn small" :class="{ primary: form.schedule === p.schedule }" type="button" @click="form.schedule = p.schedule">
                {{ p.label }}
              </button>
            </div>
            <input id="cron-schedule" v-model="form.schedule" class="input mono" placeholder="minute hour day month weekday" />
            <span class="help" :class="{ bad: !fiveFields }">{{ fiveFields ? describeCron(form.schedule) : "Five fields: minute hour day-of-month month day-of-week" }}</span>
          </div>
          <div v-if="editing.kind === 'prompt'" class="field">
            <label for="cron-prompt">User Prompt</label>
            <textarea id="cron-prompt" v-model="form.prompt" class="textarea mono cron-prompt-edit" rows="14" :placeholder="PROMPT_FORMAT" />
            <span class="help">Markdown in the user prompt format: Purpose, Variables, Instructions, Workflow, Definition Of Done.</span>
          </div>
          <div style="display: flex; align-items: center; gap: 10px">
            <button class="switch" :class="{ on: form.enabled }" type="button" role="switch" :aria-checked="form.enabled" aria-label="Enabled" @click="form.enabled = !form.enabled" />
            <span>{{ form.enabled ? "On" : "Off" }}</span>
            <span style="flex: 1" />
            <button class="btn ghost" type="button" @click="editing = undefined">Cancel</button>
            <button class="btn primary" type="button" :disabled="!canSave" @click="save">Save</button>
          </div>
        </div>
      </div>
    </Transition>

    <section class="cron-section">
      <div class="section-head">
        <div>
          <h4><CalendarClock :size="16" />Cron Prompts</h4>
          <p class="desc">Quick, free form agent work. On every run the prompt goes to the agent.</p>
        </div>
        <button v-if="!editing" class="btn small primary" @click="startNew('prompt')"><Plus :size="14" />New cron prompt</button>
      </div>
      <div v-if="!prompts.length && editing?.kind !== 'prompt'" class="empty-note">
        No cron prompts yet. Create one here, or ask the agent: "every weekday at 9:00, check the open TODOs and keep a page of them".
      </div>
      <TransitionGroup name="list" tag="div" class="cards">
        <article v-for="job in prompts" :key="job.id" class="card">
          <div class="card-head">
            <button class="switch" :class="{ on: job.enabled }" role="switch" :aria-checked="job.enabled" :aria-label="`${job.name} on or off`" @click="toggle(job)" />
            <h4>{{ job.name }}</h4>
            <span class="chip" :class="{ accent: job.enabled }">{{ job.description }}</span>
            <span class="spacer" />
            <span v-if="job.enabled && job.nextRun" class="muted" style="font-size: calc(13px * var(--text-scale))">Next {{ until(job.nextRun) }}</span>
            <span v-else-if="!job.enabled" class="faint" style="font-size: calc(13px * var(--text-scale))">Off</span>
          </div>
          <span class="card-label">User Prompt</span>
          <div class="prose prompt-md cron-prompt" :class="{ full: full.has(job.id) }" v-html="markdown(job.prompt)" />
          <div class="meta">
            <span class="cron-expr"><span class="muted">Cron</span><span class="mono">{{ job.schedule }}</span></span>
            <span v-if="job.lastRun">Last run {{ ago(job.lastRun.at) }}, {{ job.lastRun.status }}</span>
            <span v-else>Never run</span>
            <span v-if="job.error" class="bad">{{ job.error }}</span>
          </div>
          <div class="actions">
            <button class="btn small" @click="run(job)"><Play :size="13" />Run now</button>
            <button class="btn small ghost" :aria-expanded="full.has(job.id)" @click="toggleFull(job.id)">
              <component :is="full.has(job.id) ? Minimize2 : Maximize2" :size="13" />{{ full.has(job.id) ? "Show less" : "View all" }}
            </button>
            <button class="btn small ghost" @click="startEdit(job)"><Pencil :size="13" />Edit</button>
            <button class="btn small ghost danger" @click="remove(job)"><Trash2 :size="13" />Delete</button>
          </div>
        </article>
      </TransitionGroup>
    </section>

    <section class="cron-section">
      <div class="section-head">
        <div>
          <h4><Workflow :size="16" />Cron Jobs</h4>
          <p class="desc">Code based work. On every run a durable job runs, calling the classifier, subagents or the agent only where it needs them.</p>
        </div>
        <button v-if="!editing && jobFiles.length" class="btn small primary" @click="startNew('job')"><Plus :size="14" />New cron job</button>
      </div>
      <div v-if="!jobs.length && editing?.kind !== 'job'" class="empty-note">
        {{ jobFiles.length ? "No cron jobs yet. Schedule one of your jobs here." : "No jobs yet. A job is a file in .tsf/apps/tsf-server/jobs/ that your in-loop agent writes." }}
      </div>
      <TransitionGroup name="list" tag="div" class="cards">
        <article v-for="job in jobs" :key="job.id" class="card" :class="{ suggested: job.suggested }">
          <div class="card-head">
            <button class="switch" :class="{ on: job.enabled }" role="switch" :aria-checked="job.enabled" :aria-label="`${job.name} on or off`" @click="toggle(job)" />
            <h4>{{ job.name }}</h4>
            <span class="chip" :class="{ accent: job.enabled }">{{ job.description }}</span>
            <span v-if="job.suggested" class="chip">Suggested by its job</span>
            <span class="spacer" />
            <span v-if="job.enabled && job.nextRun" class="muted" style="font-size: calc(13px * var(--text-scale))">Next {{ until(job.nextRun) }}</span>
            <span v-else-if="!job.enabled" class="faint" style="font-size: calc(13px * var(--text-scale))">Off</span>
          </div>
          <span class="card-label">Job</span>
          <p class="desc"><span class="mono accent">{{ job.job }}</span>&ensp;{{ job.jobInfo?.description }}</p>
          <div class="meta">
            <span class="cron-expr"><span class="muted">Cron</span><span class="mono">{{ job.schedule }}</span></span>
            <span v-if="job.lastRun">Last run {{ ago(job.lastRun.at) }}, {{ job.lastRun.status }}</span>
            <span v-else>Never run</span>
            <span v-if="job.error" class="bad">{{ job.error }}</span>
          </div>
          <div class="actions">
            <button class="btn small" :disabled="!!job.error" @click="run(job)"><Play :size="13" />Run now</button>
            <button class="btn small ghost" @click="openSettings('jobs')"><Workflow :size="13" />Runs</button>
            <button class="btn small ghost" @click="startEdit(job)"><Pencil :size="13" />Edit</button>
            <button v-if="!job.suggested" class="btn small ghost danger" @click="remove(job)"><Trash2 :size="13" />Delete</button>
          </div>
        </article>
      </TransitionGroup>
    </section>
  </div>
</template>
