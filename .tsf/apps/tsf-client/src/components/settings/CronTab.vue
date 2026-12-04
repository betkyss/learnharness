<script setup lang="ts">
// Cron: scheduled prompts. Each job is a schedule plus the prompt the agent gets on every run.
import { computed, ref } from "vue";
import { CalendarClock, Maximize2, Minimize2, Pencil, Play, Plus, Trash2 } from "@lucide/vue";
import { ago, CRON_PRESETS, describeCron, until, type CronStatus } from "@tsf/shared";
import { markdown } from "../../lib/markdown";
import { ask, createCron, deleteCron, factory, patchSettings, runCron, toast, updateCron } from "../../lib/store";

/** The user prompt format (the skill's prompts.md): shown in an empty prompt box as the shape to fill. */
/** Jobs whose whole prompt shows, instead of the card's scrolling box. */
const full = ref(new Set<string>());
const toggleFull = (id: string) => (full.value.has(id) ? full.value.delete(id) : full.value.add(id));

const PROMPT_FORMAT = [
  "## Purpose", "", "What one run produces and why it matters.", "",
  "## Variables", "", "- `PAGE`: Pulse", "",
  "## Instructions", "", "- Rules and edge cases that are not steps.", "",
  "## Workflow", "", "1. The steps for one run, using variables by name.", "",
  "## Definition Of Done", "", "- What must be true before the reply, ending with the reply's shape.",
].join("\n");

const jobs = computed(() => factory.value?.cron ?? []);
const editing = ref<string | "new">();
/** The job being edited shows only as the form above the list. */
const shown = computed(() => jobs.value.filter((j) => j.id !== editing.value));
const form = ref({ name: "", schedule: "0 9 * * 1-5", prompt: "", enabled: true });
const fiveFields = computed(() => form.value.schedule.trim().split(/\s+/).length === 5);

function startNew() {
  form.value = { name: "", schedule: "0 9 * * 1-5", prompt: "", enabled: true };
  editing.value = "new";
}
function startEdit(job: CronStatus) {
  form.value = { name: job.name, schedule: job.schedule, prompt: job.prompt, enabled: job.enabled };
  editing.value = job.id;
}
async function save() {
  const ok = editing.value === "new" ? await createCron(form.value) : await updateCron(editing.value!, form.value);
  if (ok) {
    toast(editing.value === "new" ? `Scheduled ${form.value.name}` : `Saved ${form.value.name}`, "ok");
    editing.value = undefined;
  }
}
async function run(job: CronStatus) {
  if (await runCron(job.id)) toast(`${job.name} sent to the agent`, "ok");
}
async function remove(job: CronStatus) {
  if (await ask({ title: "Delete this cron job?", message: `"${job.name}" stops running. Its past runs stay in traces.`, confirm: "Delete", danger: true }))
    await deleteCron(job.id);
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Cron</h3>
        <p>Scheduled prompts. On every run the job's prompt goes to the agent, in {{ factory?.timeZone }}.</p>
      </div>
      <button v-if="!editing" class="btn primary" @click="startNew"><Plus :size="15" />New job</button>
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
          <div class="field">
            <label for="cron-prompt">User Prompt</label>
            <textarea id="cron-prompt" v-model="form.prompt" class="textarea mono cron-prompt-edit" rows="14" :placeholder="PROMPT_FORMAT" />
            <span class="help">Markdown in the user prompt format: Purpose, Variables, Instructions, Workflow, Definition Of Done.</span>
          </div>
          <div style="display: flex; align-items: center; gap: 10px">
            <button class="switch" :class="{ on: form.enabled }" type="button" role="switch" :aria-checked="form.enabled" aria-label="Enabled" @click="form.enabled = !form.enabled" />
            <span>{{ form.enabled ? "On" : "Off" }}</span>
            <span style="flex: 1" />
            <button class="btn ghost" type="button" @click="editing = undefined">Cancel</button>
            <button class="btn primary" type="button" :disabled="!form.name.trim() || !form.prompt.trim() || !fiveFields" @click="save">Save</button>
          </div>
        </div>
      </div>
    </Transition>

    <div v-if="!jobs.length && !editing" class="empty" style="height: auto; padding: 72px 0">
      <span class="glyph"><CalendarClock :size="28" /></span>
      <h2 style="font-size: calc(18px * var(--text-scale))">No cron jobs yet</h2>
      <p>Create one here, or ask the agent: "every weekday at 9:00, check the open TODOs and keep a page of them".</p>
    </div>

    <TransitionGroup name="list" tag="div" class="cards">
      <article v-for="job in shown" :key="job.id" class="card">
        <div class="card-head">
          <button class="switch" :class="{ on: job.enabled }" role="switch" :aria-checked="job.enabled" :aria-label="`${job.name} on or off`" @click="updateCron(job.id, { enabled: !job.enabled })" />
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
  </div>
</template>
