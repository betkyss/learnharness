<script setup lang="ts">
// One page in a sandboxed frame: scripts run, nothing else does (no same origin, no network). Buttons with data-send post
// their text here, and it goes to the agent as a message from this page. Thumbs on data-rate elements post their weight
// here, and it is saved as a user preference; the page's ratings go back in whenever they change.
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { themeById, weightLabel, type Page } from "@tsf/shared";
import { highlightHtml } from "../lib/highlight";
import { pageDocument, type PageRatings } from "../lib/page-kit";
import { episodeFacts, groupAction, factory, openLearning, ratePage, send, toast } from "../lib/store";

// Anything with an id, a title and page-kit HTML: a page, or what a configured factory shows instead (a report).
const props = defineProps<{ page: Pick<Page, "id" | "title" | "html"> }>();
const frame = ref<HTMLIFrameElement>();

const doc = computed(() => pageDocument(props.page.id, highlightHtml(props.page.html), themeById(factory.value?.settings.theme, factory.value?.settings.customThemes), location.origin));

/** This page's ratings, by the rated text. */
const ratings = computed<PageRatings>(() =>
  Object.fromEntries((factory.value?.preferences ?? []).filter((p) => p.source === "rating" && p.page?.id === props.page.id).map((p) => [p.text, p.weight])),
);
const postRatings = () => frame.value?.contentWindow?.postMessage({ tsf: "ratings", ratings: { ...ratings.value } }, "*");
watch(() => JSON.stringify(ratings.value), postRatings);

const episodeStates = computed(() => {
  const states: Record<string, string> = {};
  if (!props.page.id.startsWith("learning-friction-")) return states;
  for (const key of factory.value?.deletedEpisodes ?? []) states[key] = "Тикет удалён";
  for (const t of factory.value?.tickets ?? []) {
    if (t.episodeKey) states[t.episodeKey] = {
      discussion: "Обсуждение", cancelled: "Отменено", done: "Выполнено", plan: "Планирование", queue: "В очереди",
      in_progress: "В работе", review: "Запрос к человеку", pending_deploy: "Ожидает установки",
    }[t.status];
  }
  return states;
});
function postStates() {
  if (props.page.id.startsWith("learning-friction-"))
    frame.value?.contentWindow?.postMessage({ tsf: "episode-states", states: episodeStates.value }, "*");
}
watch(() => JSON.stringify(episodeStates.value), postStates);

function onMessage(event: MessageEvent) {
  if (!frame.value || event.source !== frame.value.contentWindow) return;
  const data = event.data as { tsf?: string; text?: unknown; weight?: unknown; key?: unknown; code?: unknown; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
  if (data?.tsf === "learning" && props.page.id.startsWith("learning-friction-") && typeof data.text === "string")
    return void openLearning(data.text, data.text === props.page.id);
  if (data?.tsf === "ready") { postStates(); return postRatings(); }
  if (data?.tsf === "group" && typeof data.text === "string")
    return void groupAction(props.page, data.text);
  if (data?.tsf === "facts" && typeof data.text === "string") {
    const page = props.page;
    const episode = data.text;
    return void episodeFacts(page, episode).then(facts => {
      if (page === props.page) frame.value?.contentWindow?.postMessage({ tsf: "facts", episode, facts }, "*");
    });
  }
  if (data?.tsf === "rate" && typeof data.text === "string" && typeof data.weight === "number") {
    const text = data.text.slice(0, 400);
    const weight = data.weight;
    void ratePage(props.page.id, text, weight, props.page.title).then((r) => r && toast(weight ? `Preference ${weightLabel(weight)}: ${text}` : `Cleared: ${text}`, weight > 0 ? "ok" : weight < 0 ? "warn" : "info"));
    return;
  }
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
  void send(data.text.slice(0, 4000), undefined, props.page.id, undefined, props.page.title).then((r) => r && toast(`Sent to the agent from ${props.page.title}`, "ok"));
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
