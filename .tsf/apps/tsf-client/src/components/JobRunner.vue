<script setup lang="ts">
// The Run a job nav item: every member's jobs in one menu, grouped by member, the Lead first. Pick one, confirm, and it
// runs now on that member, the same as tsf -m <member> jobs run <id> or the agent's jobs_run. Its steps show in that
// member's Settings > Jobs.
import { onUnmounted, ref } from "vue";
import { Play, Workflow } from "@lucide/vue";
import { TsfClient, memberBase, type JobInfo, type JobRunInfo } from "@tsf/shared";
import RoleChip from "./team/RoleChip.vue";
import { ask, team, toast } from "../lib/store";

defineProps<{ small?: boolean; size?: number }>();

const button = ref<HTMLElement>();
const open = ref(false);
const at = ref({ top: 0, left: 0 });
const groups = ref<{ member: string; role: string; jobs: JobInfo[] }[]>([]);
const loading = ref(false);
const MENU_WIDTH = 340;

async function load() {
  loading.value = true;
  try {
    const members = team.value?.members ?? [];
    groups.value = await Promise.all(
      members.map(async (m) => ({
        member: m.id,
        role: m.role,
        jobs: (await new TsfClient(memberBase(m.id)).call<JobInfo[]>("jobList").catch(() => [] as JobInfo[])).filter((j) => !j.error),
      })),
    );
  } finally {
    loading.value = false;
  }
}

function toggle() {
  if (open.value) return close();
  const r = button.value!.getBoundingClientRect();
  at.value = { top: r.bottom + 6, left: Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)) };
  open.value = true;
  void load();
  setTimeout(() => window.addEventListener("pointerdown", outside));
  window.addEventListener("keydown", escape, true);
}
function close() {
  open.value = false;
  window.removeEventListener("pointerdown", outside);
  window.removeEventListener("keydown", escape, true);
}
const outside = (e: PointerEvent) => {
  if (!(e.target as HTMLElement).closest(".job-menu")) close();
};
const escape = (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  e.preventDefault();
  close();
};
onUnmounted(close);

async function run(member: string, role: string, job: JobInfo) {
  close();
  const ok = await ask({ title: `Run ${job.name}?`, message: `On ${role}, now. ${job.description}`, confirm: "Run" });
  if (!ok) return;
  try {
    const started = await new TsfClient(memberBase(member)).call<JobRunInfo>("jobRun", { params: { id: job.id }, body: {} });
    toast(`Started run ${started.id} of ${job.name} on ${role}`, "ok");
  } catch (error) {
    toast(`${job.name} did not start: ${(error as Error).message}`, "bad");
  }
}
</script>

<template>
  <button ref="button" class="icon-btn labeled" :class="{ on: open, small }" title="Run a job" aria-haspopup="menu" :aria-expanded="open" @click="toggle">
    <Workflow :size="size ?? 18" /><span class="btn-label">Jobs</span>
  </button>
  <Teleport to="body">
    <div v-if="open" class="model-menu job-menu" role="menu" :style="{ top: `${at.top}px`, left: `${at.left}px`, width: `${MENU_WIDTH}px` }">
      <div class="job-title">Jobs</div>
      <p v-if="loading && !groups.length" class="faint small job-empty">Reading every member's jobs</p>
      <template v-for="g in groups" :key="g.member">
        <div v-if="g.jobs.length" class="job-group"><RoleChip :id="g.member" /></div>
        <button v-for="j in g.jobs" :key="`${g.member}:${j.id}`" role="menuitem" class="model-option job-option" :title="j.description" @click="run(g.member, g.role, j)">
          <span class="job-name">{{ j.name }}</span>
          <Play :size="13" class="faint" />
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.job-menu { max-height: min(70vh, 560px); overflow-y: auto; }
.job-title { padding: 6px 8px 4px; font-size: calc(13px * var(--text-scale)); font-weight: 600; }
.job-group { padding: 8px 8px 4px; }
.job-group:not(:first-child) { margin-top: 4px; border-top: 1px solid var(--line); }
.job-option { width: 100%; }
.job-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.job-empty { margin: 8px; }
</style>
