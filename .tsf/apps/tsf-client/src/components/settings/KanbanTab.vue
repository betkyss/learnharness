<script setup lang="ts">
// Settings > Kanban & Deploy: live MacBook reachability, pending queue deploy trigger, and settings.kanban form.
import { computed, ref, watch } from "vue";
import { Laptop, LoaderCircle, RefreshCw, Rocket } from "@lucide/vue";
import { ago } from "@tsf/shared";
import { factory, patchSettings, probeDeployTarget, toast, triggerDeployPending } from "../../lib/store";

const deploy = computed(() => factory.value?.deployTarget);
const cfg = computed(() => factory.value?.settings.kanban);

const form = ref({
  baseBranch: "main-fork",
  remote: "origin",
  upstreamRemote: "upstream",
  upstreamUrl: "https://github.com/amosblomqvist/learnharness.git",
  upstreamBranch: "main",
  pushOnMerge: true,
  sshHost: "macbook",
  remoteAppPath: "/Applications/LearnHarness.app",
  remoteBackupDir: "/Users/q/Library/Application Support/LearnHarness/backups",
  remoteServiceLabel: "local.learnharness.web",
  remoteHealthUrl: "http://127.0.0.1:17839/api/health",
  probeIntervalSec: 60,
});

watch(
  cfg,
  (k) => {
    if (k) form.value = { ...k };
  },
  { immediate: true },
);

const probing = ref(false);
const deploying = ref(false);
const saving = ref(false);

async function probeNow() {
  probing.value = true;
  const st = await probeDeployTarget();
  probing.value = false;
  if (st) toast(st.reachable ? `MacBook (${st.host}) is online` : `MacBook (${st.host}) is offline`, st.reachable ? "ok" : "warn");
}

async function deployNow(forceRebuild = false) {
  deploying.value = true;
  const res = await triggerDeployPending(forceRebuild);
  deploying.value = false;
  if (res) toast(res.message, res.status === "deployed" ? "ok" : "warn", 5000);
}

async function save() {
  saving.value = true;
  const ok = await patchSettings({
    kanban: {
      ...form.value,
      probeIntervalSec: Number(form.value.probeIntervalSec),
    },
  });
  saving.value = false;
  if (ok) toast("Saved Kanban and Deploy settings", "ok");
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Kanban and Deploy</h3>
        <p>Git worktree base branch and automatic MacBook deployment for LearnHarness.app and local.learnharness.web.</p>
      </div>
    </div>

    <div v-if="deploy" class="card" style="margin-bottom: 18px">
      <div class="card-head">
        <Laptop :size="16" :class="deploy.reachable ? 'ok' : 'warn'" />
        <h4>MacBook target</h4>
        <span class="chip mono">{{ deploy.host }}</span>
        <span class="chip" :class="deploy.reachable ? 'ok' : 'warn'">{{ deploy.reachable ? "Online" : "Offline" }}</span>
        <span class="spacer" />
        <button class="btn small" :disabled="probing" @click="probeNow">
          <LoaderCircle v-if="probing" :size="13" class="spin" />
          <RefreshCw v-else :size="13" />
          Probe SSH
        </button>
        <button class="btn small primary" :disabled="deploying || deploy.deploying" @click="deployNow(false)">
          <LoaderCircle v-if="deploying || deploy.deploying" :size="13" class="spin" />
          <Rocket v-else :size="13" />
          Deploy pending
        </button>
      </div>
      <div class="deploy-meta">
        <span>Pending tickets: <strong>{{ deploy.pendingCount }}</strong></span>
        <span v-if="deploy.checkedAt" class="faint">Checked {{ ago(deploy.checkedAt) }}</span>
        <span v-if="deploy.lastDeployedCommit" class="mono faint">Last deployed {{ deploy.lastDeployedCommit.slice(0, 9) }}</span>
      </div>
      <p v-if="deploy.lastError" class="warn" style="margin: 8px 0 0; font-size: calc(12.5px * var(--text-scale))">{{ deploy.lastError }}</p>
    </div>

    <form class="card form" @submit.prevent="save">
      <div class="grid-2">
        <div class="field">
          <label for="k-base">Base branch</label>
          <input id="k-base" v-model="form.baseBranch" class="input mono" />
        </div>
        <div class="field">
          <label for="k-remote">Git remote</label>
          <input id="k-remote" v-model="form.remote" class="input mono" />
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="k-upstream-remote">Upstream remote</label>
          <input id="k-upstream-remote" v-model="form.upstreamRemote" class="input mono" />
        </div>
        <div class="field">
          <label for="k-upstream-branch">Upstream branch</label>
          <input id="k-upstream-branch" v-model="form.upstreamBranch" class="input mono" />
        </div>
      </div>

      <div class="field">
        <label for="k-upstream-url">Upstream repository URL</label>
        <input id="k-upstream-url" v-model="form.upstreamUrl" class="input mono" />
      </div>

      <div class="card-head" style="margin-top: 6px">
        <span>Push to remote immediately after approved merge</span>
        <span class="spacer" />
        <button
          type="button"
          class="switch"
          :class="{ on: form.pushOnMerge }"
          role="switch"
          :aria-checked="form.pushOnMerge"
          @click="form.pushOnMerge = !form.pushOnMerge"
        />
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="k-host">MacBook SSH host</label>
          <input id="k-host" v-model="form.sshHost" class="input mono" />
        </div>
        <div class="field">
          <label for="k-probe">Offline probe interval (seconds)</label>
          <input id="k-probe" v-model.number="form.probeIntervalSec" type="number" min="15" max="3600" class="input mono" />
        </div>
      </div>

      <div class="field">
        <label for="k-app">Remote app path</label>
        <input id="k-app" v-model="form.remoteAppPath" class="input mono" />
      </div>

      <div class="field">
        <label for="k-backup">Remote backup directory</label>
        <input id="k-backup" v-model="form.remoteBackupDir" class="input mono" />
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="k-svc">LaunchAgent service label</label>
          <input id="k-svc" v-model="form.remoteServiceLabel" class="input mono" />
        </div>
        <div class="field">
          <label for="k-health">Remote health URL</label>
          <input id="k-health" v-model="form.remoteHealthUrl" class="input mono" />
        </div>
      </div>

      <div class="gate-actions" style="margin-top: 8px">
        <button type="submit" class="btn primary" :disabled="saving">Save settings</button>
      </div>
    </form>
  </div>
</template>
