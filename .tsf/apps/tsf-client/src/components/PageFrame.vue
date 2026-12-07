<script setup lang="ts">
// One page in a sandboxed frame: scripts run, nothing else does (no same origin, no network). Buttons with data-send post
// their text here, and it goes to the agent as a message from this page.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { themeById, type Page } from "@tsf/shared";
import { highlightHtml } from "../lib/highlight";
import { pageDocument } from "../lib/page-kit";
import { factory, send, toast } from "../lib/store";

const props = defineProps<{ page: Page }>();
const frame = ref<HTMLIFrameElement>();

const doc = computed(() => pageDocument(props.page.id, highlightHtml(props.page.html), themeById(factory.value?.settings.theme, factory.value?.settings.customThemes), location.origin));

function onMessage(event: MessageEvent) {
  if (!frame.value || event.source !== frame.value.contentWindow) return;
  const data = event.data as { tsf?: string; text?: unknown; key?: unknown; code?: unknown; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
  if (data?.tsf === "key" && typeof data.key === "string") {
    frame.value.blur();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: data.key,
        code: typeof data.code === "string" ? data.code : "",
        metaKey: !!data.metaKey,
        ctrlKey: !!data.ctrlKey,
        shiftKey: !!data.shiftKey,
        altKey: !!data.altKey,
      }),
    );
    return;
  }
  if (data?.tsf !== "send" || typeof data.text !== "string" || !data.text.trim()) return;
  void send(data.text.slice(0, 4000), undefined, props.page.id).then((r) => r && toast(`Sent to the agent from ${props.page.title}`, "ok"));
}
onMounted(() => window.addEventListener("message", onMessage));
onUnmounted(() => window.removeEventListener("message", onMessage));
</script>

<template>
  <iframe
    ref="frame"
    class="page-frame"
    :title="page.title"
    :srcdoc="doc"
    sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
    referrerpolicy="no-referrer"
  />
</template>
