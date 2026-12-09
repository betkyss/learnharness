<script setup lang="ts">
// Agent settings: what the agent runs on now, each core four set marked with its icon. Context (the bar), Model (thinking
// and the tier), Prompt (the whole system prompt as the agent gets it), Tools as pills, and what a message does while it
// works and where it works. Compaction lives on the Context page (Settings > Context). The Settings button under the
// message box opens this tab.
import { computed, onMounted, ref, watch } from "vue";
import { BadgeCheck, Minimize2, ScrollText, Wrench } from "@lucide/vue";
import { tokens, type PromptInfo } from "@tsf/shared";
import ContextBar from "../ContextBar.vue";
import CoreFourIcon from "../CoreFourIcon.vue";
import TierPicker from "../TierPicker.vue";
import { keyLabel } from "../../lib/hotkeys";
import { markdown } from "../../lib/markdown";
import { factory, getPrompt, openSettings, patchSettings } from "../../lib/store";

const state = computed(() => factory.value!);
const s = computed(() => state.value.settings);
const current = computed(() => state.value.agent.model);
const toolsOn = computed(() => state.value.tools.filter((t) => t.enabled).length);

// The system prompt as the agent's next request carries it, refreshed when settings change (snippets, tools, models).
const prompt = ref<PromptInfo>();
const load = async () => (prompt.value = (await getPrompt()) ?? prompt.value);
onMounted(load);
watch(() => JSON.stringify(state.value.settings), load);
const rendered = computed(() => (prompt.value ? markdown(prompt.value.rendered) : ""));

</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3>Agent settings</h3>
        <p>What the agent runs on now. Changes apply from its next request.</p>
      </div>
    </div>

    <div class="cards">
      <div class="card">
        <div class="card-head">
          <h4><BadgeCheck :size="18" />Name</h4>
          <span class="spacer" />
          <span class="faint" style="font-size: calc(12px * var(--text-scale))">Or ask the agent to name itself</span>
        </div>
        <input
          class="input"
          style="margin-top: 12px"
          aria-label="The agent's name"
          placeholder="No name yet"
          maxlength="40"
          :value="s.agentName"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @change="patchSettings({ agentName: ($event.target as HTMLInputElement).value })"
        />
      </div>

      <div class="card">
        <div class="card-head">
          <h4><CoreFourIcon part="context" :size="20" />Context</h4>
          <span class="spacer" />
          <button class="btn small ghost" :title="`Context (${keyLabel('context')})`" @click="openSettings('context')"><Minimize2 :size="14" />Compaction</button>
        </div>
        <ContextBar />
      </div>

      <div class="card">
        <div class="card-head">
          <h4><CoreFourIcon part="model" :size="20" />Model tier</h4>
          <span class="spacer" />
          <label class="full-names">
            Full Model Names
            <button
              class="switch"
              :class="{ on: !s.models.showAsTiers }"
              role="switch"
              :aria-checked="!s.models.showAsTiers"
              aria-label="Full Model Names"
              @click="patchSettings({ models: { showAsTiers: !s.models.showAsTiers } })"
            />
          </label>
        </div>
        <div v-if="current.thinkingLevels.length > 1" class="setting-line" style="margin-top: 16px">
          <span class="label">Thinking</span>
          <div class="segmented">
            <button v-for="level in current.thinkingLevels" :key="level" :class="{ on: state.agent.thinking === level }" @click="patchSettings({ agent: { thinking: level } })">
              {{ level }}
            </button>
          </div>
        </div>
        <TierPicker style="margin-top: 12px" />
      </div>

      <div class="card">
        <div class="card-head">
          <h4><CoreFourIcon part="prompt" :size="20" />Prompt</h4>
          <span v-if="prompt" class="faint" style="font-size: calc(12px * var(--text-scale))">{{ tokens(prompt.tokens) }} tokens</span>
          <span class="spacer" />
          <button class="btn small" :title="`Prompt (${keyLabel('prompt')})`" @click="openSettings('prompt')"><ScrollText :size="14" />Open Prompt</button>
        </div>
        <div v-if="prompt" class="prose prompt-md quick-prompt" v-html="rendered" />
      </div>

      <div class="card">
        <div class="card-head">
          <h4><CoreFourIcon part="tools" :size="20" />Tools</h4>
          <span class="spacer" />
          <button class="btn small" :title="`Tools (${keyLabel('tools')})`" @click="openSettings('tools')"><Wrench :size="14" />{{ toolsOn }} tools on</button>
        </div>
        <div class="tool-pills">
          <span v-for="t in state.tools" :key="t.name" class="chip mono" :class="{ off: !t.enabled }" :title="t.description">{{ t.name }}</span>
        </div>
      </div>

      <div class="card">
        <div class="setting-line">
          <span class="label">When busy</span>
          <div class="segmented" :title="`Queue or steer (${keyLabel('whenBusy')})`">
            <button :class="{ on: s.agent.whenBusy === 'followUp' }" @click="patchSettings({ agent: { whenBusy: 'followUp' } })">Queue after the run</button>
            <button :class="{ on: s.agent.whenBusy === 'steer' }" @click="patchSettings({ agent: { whenBusy: 'steer' } })">Steer the run</button>
          </div>
        </div>
        <div class="setting-line">
          <span class="label">Workspace</span>
          <div class="segmented">
            <button :class="{ on: s.workspace === 'root' }" @click="patchSettings({ workspace: 'root' })">Codebase root</button>
            <button :class="{ on: s.workspace === 'tsf' }" @click="patchSettings({ workspace: 'tsf' })">.tsf only</button>
          </div>
          <span class="mono faint" style="font-size: calc(12px * var(--text-scale))">{{ state.agent.cwd }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
