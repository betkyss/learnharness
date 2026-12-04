<script setup lang="ts">
// Context, one of the core four: how full the agent's context window is, where compaction starts and blocks, and the
// two manual moves, compact now and a new context. The agent does the same with tsf_settings and tsf_context.
import { computed } from "vue";
import { Minimize2, RotateCcw } from "@lucide/vue";
import { tokens } from "@tsf/shared";
import ContextBar from "../ContextBar.vue";
import CoreFourIcon from "../CoreFourIcon.vue";
import { ask, compact, factory, patchSettings, resetContext, toast } from "../../lib/store";

const ctx = computed(() => factory.value!.agent.context);

async function compactNow() {
  if (await compact()) toast("Compacting in the background", "ok");
}
async function fresh() {
  const ok = await ask({ title: "Start a new context?", message: "The agent forgets this conversation. It stays stored in traces.", confirm: "New context" });
  if (!ok) return;
  if (await resetContext()) toast("New context started", "ok");
}
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3><CoreFourIcon part="context" :size="24" />Context</h3>
        <p>What the agent holds in mind: its {{ tokens(ctx.window) }} token window, and when it summarizes to make room.</p>
      </div>
    </div>

    <div class="cards">
      <div class="card">
        <div class="card-head"><h4>Context window</h4></div>
        <ContextBar />
        <p class="desc">
          A summary starts in the background at the accent marker while the agent keeps working. At the white marker the next request
          waits for it. Drag either marker, or focus one and use the arrow keys.
        </p>
      </div>

      <div class="card">
        <div class="card-head">
          <h4>Compaction</h4>
          <span class="spacer" />
          <button
            class="switch"
            :class="{ on: ctx.enabled }"
            role="switch"
            :aria-checked="ctx.enabled"
            aria-label="Automatic compaction"
            @click="patchSettings({ agent: { compaction: { enabled: !ctx.enabled } } })"
          />
        </div>
        <p class="desc">Automatic compaction {{ ctx.enabled ? "is on" : "is off: the window fills until you compact or start fresh" }}.</p>
        <div class="actions">
          <button class="btn small" @click="compactNow"><Minimize2 :size="14" />Compact now</button>
          <button class="btn small ghost" @click="fresh"><RotateCcw :size="14" />New context</button>
        </div>
      </div>
    </div>
  </div>
</template>
