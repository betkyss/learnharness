<script lang="ts">
/** Calls this screen saw running: they pop when they end. */
const seenRunning = new Set<string>();
</script>

<script setup lang="ts">
// One tool call as a quiet row: status, the tool, what it was asked, how long it took. Click to see the arguments and
// the result.
import { computed, ref, watchEffect } from "vue";
import { Check, CircleDashed, GitFork, LoaderCircle, X } from "@lucide/vue";
import { clip, duration, relativeDates, usd, type ToolCallView } from "@tsf/shared";
import { factory, openSettings, ui } from "../lib/store";

const props = defineProps<{ call: ToolCallView }>();
const open = ref(false);

// Tool check pop: only a call seen running pops (or shakes) when it ends, once, so history does not pop on load.
const ended = computed(() => props.call.status === "done" || props.call.status === "error");
const live = ref(false);
watchEffect(() => {
  if (!ended.value) seenRunning.add(props.call.callId);
  else if (seenRunning.delete(props.call.callId)) live.value = true;
});

const summary = computed(() => {
  const a = (props.call.args ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (props.call.name) {
    case "bash":
      return s(a.command);
    case "read":
    case "write":
    case "edit":
      return s(a.path);
    case "pages_read":
    case "pages_create":
    case "pages_update":
    case "pages_delete":
      return s(a.title) || s(a.id);
    case "tsf_cron":
      return [s(a.action), s(a.name) || s(a.id)].filter(Boolean).join(" ");
    case "tsf_ui":
      return [s(a.action), s(a.id) || (Array.isArray(a.panels) ? a.panels.join(", ") : "") || s(a.text) || s(a.tab)].filter(Boolean).join(" ");
    case "tsf_settings":
      return [s(a.action), ...Object.keys(a).filter((k) => k !== "action")].join(" ");
    case "subagent_run":
      return s(a.name);
    case "subagent_read":
    case "subagent_stop":
      return s(a.id) || "newest";
    case "jobs_run":
      return s(a.id);
    case "jobs_read":
    case "jobs_stop":
      return a.run !== undefined ? `run ${a.run}` : s(a.job) || "newest";
    case "ask_classifier_model":
      return Array.isArray(a.questions) ? (a.questions as { id?: string }[]).map((q) => q.id).join(", ") : "";
    case "create_user_preference":
      return `${typeof a.weight === "number" ? `${a.weight > 0 ? "+" : ""}${a.weight}x ` : ""}${s(a.what)}`;
    case "update_user_preference":
    case "delete_user_preference":
      return s(a.id);
    case "agent_identity":
      return [s(a.action), s(a.name)].filter(Boolean).join(" ");
    default:
      return clip(JSON.stringify(a), 160);
  }
});
const body = computed(() => props.call.result ?? props.call.output ?? "");

/** subagent_run: the subagent it started, live from the factory state. */
const subagent = computed(() => {
  if (props.call.name !== "subagent_run") return undefined;
  const id = (props.call.details as { subagentId?: string } | undefined)?.subagentId;
  return id ? factory.value?.subagents.find((x) => x.id === id) : undefined;
});
function openSubagent() {
  ui.focusSubagent = subagent.value!.id;
  openSettings("subagents");
}
</script>

<template>
  <div class="tool" :class="{ error: call.status === 'error' }">
    <button class="tool-row" :aria-expanded="open" @click="open = !open">
      <LoaderCircle v-if="call.status === 'running'" :size="14" class="spin accent" />
      <Check v-else-if="call.status === 'done'" :size="14" class="ok" :class="{ pop: live }" />
      <X v-else-if="call.status === 'error'" :size="14" class="bad" :class="{ shake: live }" />
      <CircleDashed v-else :size="14" class="faint" />
      <span class="tool-name">{{ call.name }}</span>
      <span class="tool-args">{{ summary }}</span>
      <span v-if="subagent" class="chip subagent-chip" :class="{ accent: subagent.status === 'running', ok: subagent.status === 'done', warn: subagent.status === 'stopped' }" role="button" title="Open the subagent" @click.stop="openSubagent">
        <LoaderCircle v-if="subagent.status === 'running'" :size="12" class="spin" />
        <GitFork v-else :size="12" />{{ subagent.status }} {{ usd(subagent.spend) }}
      </span>
      <span v-if="call.durationMs !== undefined" class="tool-time">{{ duration(call.durationMs) }}</span>
    </button>
    <div v-if="open" class="tool-body">
      <pre>{{ relativeDates(JSON.stringify(call.args, null, 2)) }}</pre>
      <pre v-if="body">{{ relativeDates(body) }}</pre>
    </div>
  </div>
</template>
