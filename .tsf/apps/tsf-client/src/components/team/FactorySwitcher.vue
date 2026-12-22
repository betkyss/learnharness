<script setup lang="ts">
// The SAT switcher: the team's factories as a 3D stack of cards that pulls out over the viewport. The front card is in
// full focus; the ones behind sit deeper, smaller and dimmer. → (or the switcher hotkey again) sends the front card to
// the back and brings the next forward; ← brings the back card to the front. Enter or a click on the front card opens
// that member; a click on a card behind brings it forward first; Esc closes. Each card wears its own member's variant
// of the team theme, so four factories tell apart from across the room.
import { computed, onMounted, onUnmounted, ref } from "vue";
import { CalendarClock, LoaderCircle, X } from "@lucide/vue";
import { SWITCHER_MEMBER_KEYS, tierLabel, usd, type MemberCard } from "@tsf/shared";
import { ago } from "../../lib/clock";
import { comboOf, hotkeys, keyLabel } from "../../lib/hotkeys";
import { factory, switchMember, team, ui, unread } from "../../lib/store";

const cards = computed(() => {
  const byId = new Map((team.value?.members ?? []).map((m) => [m.id, m]));
  return ui.switcherOrder.map((id) => byId.get(id)).filter((m): m is MemberCard => !!m);
});
const front = computed(() => cards.value[0]);
/** The team in its own order, the Lead first: the member keys (1, 2, 3, 4 by default) follow it. */
const teamOrder = computed(() => {
  const t = team.value;
  if (!t) return [];
  return [t.lead, ...t.members.map((m) => m.id).filter((id) => id !== t.lead)];
});
const memberKey = (id: string) => {
  const action = SWITCHER_MEMBER_KEYS[teamOrder.value.indexOf(id)];
  return action ? keyLabel(action) : undefined;
};
/** Each card's own slow drift, picked once when the switcher opens. */
const drift = new Map<string, Record<string, string>>();
const driftOf = (id: string) => {
  if (!drift.has(id)) {
    const r = (min: number, max: number) => min + Math.random() * (max - min);
    const sign = () => (Math.random() < 0.5 ? -1 : 1);
    drift.set(id, {
      "--drift-x": `${(sign() * r(2, 5)).toFixed(1)}px`,
      "--drift-y": `${(sign() * r(2, 6)).toFixed(1)}px`,
      "--drift-r": `${(sign() * r(0.15, 0.5)).toFixed(2)}deg`,
      "--drift-t": `${r(5, 9).toFixed(1)}s`,
      "--drift-delay": `${(-r(0, 6)).toFixed(1)}s`,
    });
  }
  return drift.get(id)!;
};
const motion = computed(() => factory.value?.settings.animations.sliding !== false);

/** The card moving through the stack right now, and which way: it swings around the others instead of through them. */
const moving = ref<{ id: string; dir: "back" | "front" }>();
let timer: ReturnType<typeof setTimeout> | undefined;
const SHUFFLE_MS = 300;

function settle(id: string, dir: "back" | "front") {
  if (!motion.value) return;
  clearTimeout(timer);
  moving.value = { id, dir };
  timer = setTimeout(() => (moving.value = undefined), SHUFFLE_MS + 40);
}

/** → : the front card goes to the back, the next comes forward. */
function next() {
  const order = ui.switcherOrder;
  if (order.length < 2) return;
  const [first, ...rest] = order;
  ui.switcherOrder = [...rest, first];
  settle(first, "back");
}

/** ← : the back card comes to the front. */
function prev() {
  const order = ui.switcherOrder;
  if (order.length < 2) return;
  const last = order[order.length - 1];
  ui.switcherOrder = [last, ...order.slice(0, -1)];
  settle(last, "front");
}

/** Bring a card forward by turning the stack, never by reordering it. */
function bringForward(id: string) {
  const i = ui.switcherOrder.indexOf(id);
  if (i <= 0) return;
  ui.switcherOrder = [...ui.switcherOrder.slice(i), ...ui.switcherOrder.slice(0, i)];
  settle(id, "front");
}

function openMember(id: string) {
  switchMember(id);
  close();
}

function close() {
  ui.switcher = false;
}

function click(card: MemberCard) {
  if (card.id === front.value?.id) openMember(card.id);
  else bringForward(card.id);
}

function onKey(e: KeyboardEvent) {
  if (!ui.switcher) return;
  const combo = comboOf(e);
  const keyed = combo ? SWITCHER_MEMBER_KEYS.findIndex((id) => hotkeys()[id] === combo) : -1;
  if (keyed >= 0 && teamOrder.value[keyed]) {
    openMember(teamOrder.value[keyed]);
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (e.key === "ArrowRight" || e.key === "ArrowDown" || (combo && combo === hotkeys().switcher)) next();
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") prev();
  else if (e.key === "Enter" && front.value) openMember(front.value.id);
  else if (e.key === "Escape") close();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

onMounted(() => {
  // The stack opens with the member in front of you on top, the rest in their order.
  const at = ui.switcherOrder.indexOf(ui.member);
  if (at > 0) ui.switcherOrder = [...ui.switcherOrder.slice(at), ...ui.switcherOrder.slice(0, at)];
  window.addEventListener("keydown", onKey, true);
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKey, true);
  clearTimeout(timer);
});

/** A card's own colors: the member's variant of the team theme, as the variables everything inside it reads. */
const paint = (card: MemberCard, depth: number) => {
  const val = card.theme.vars;
  return {
    "--d": depth,
    "--n": Math.max(cards.value.length - 1, 1),
    "--bg": val.bg,
    "--panel": val.panel,
    "--raised": val.raised,
    "--line": val.line,
    "--text": val.text,
    "--muted": val.muted,
    "--faint": val.faint,
    "--accent": val.accent,
    "--accent-soft": val.accentSoft,
    "--on-accent": val.onAccent,
    "--ok": val.ok,
    "--warn": val.warn,
    "--bad": val.bad,
    "--radius": val.radius,
    "--sans": val.sans,
    "--mono": val.mono,
    "color-scheme": card.theme.mode,
    zIndex: 100 - depth,
    ...driftOf(card.id),
  };
};

const count = (card: MemberCard) => card.view.total;
const agentLine = (card: MemberCard) => (card.agent.status === "idle" ? "Idle" : card.agent.activity ? card.agent.activity : card.agent.status === "compacting" ? "Compacting context" : "Working");
const word = (item: MemberCard["view"]["preview"][number]) => item.status ?? item.tag;
/** "2 open, 1 done": only when the list holds more than one kind. */
const breakdown = (card: MemberCard) => {
  const chunks = Object.entries(card.view.counts).filter(([k, n]) => n && k !== card.view.label.toLowerCase());
  return chunks.length > 1 ? chunks.map(([k, n]) => `${n} ${k}`) : [];
};
</script>

<template>
  <div class="switcher" :class="{ crowded: cards.length >= 8 }" role="dialog" aria-modal="true" aria-label="Small Agent Team switcher" @click.self="close">
    <div class="switcher-panel" :class="{ 'no-motion': !motion }" :style="{ '--cards': Math.max(cards.length, 1) }" @click.self="close">
      <header class="switcher-head">
        <div>
          <div class="eyebrow">Small Agent Team</div>
          <h2>{{ team?.name }}</h2>
        </div>
        <span class="faint small switcher-hint">
          <kbd>←</kbd><kbd>→</kbd> move <kbd>Enter</kbd> open <kbd>Esc</kbd> close <kbd>{{ memberKey(teamOrder[0] ?? "") ?? "1" }}</kbd> to <kbd>{{ memberKey(teamOrder.at(-1) ?? "") ?? "4" }}</kbd> open a member
        </span>
        <button class="icon-btn" aria-label="Close the switcher" @click="close"><X :size="18" /></button>
      </header>
      <div class="switcher-stage">
        <article
          v-for="(card, depth) in cards"
          :key="card.id"
          class="sat-card"
          :class="{
            front: depth === 0,
            active: card.id === ui.member,
            'to-back': moving?.id === card.id && moving.dir === 'back',
            'to-front': moving?.id === card.id && moving.dir === 'front',
          }"
          :style="paint(card, depth)"
          :aria-label="`${card.role}: ${card.agentName || card.name}`"
          :aria-current="card.id === ui.member ? 'true' : undefined"
          :tabindex="depth === 0 ? 0 : -1"
          @click="click(card)"
        >
          <div class="sat-top">
            <span class="sat-role">{{ card.role }}</span>
            <kbd v-if="memberKey(card.id)" class="sat-key" :title="`Press ${memberKey(card.id)} to open ${card.role}`">{{ memberKey(card.id) }}</kbd>
            <span class="sat-peek">{{ card.agentName || (card.name !== card.role ? card.name : card.view.label) }}</span>
            <span v-if="unread(card)" class="unread-dot" title="Changed since you last had it in front" />
            <span class="bar-spacer" />
            <span class="sat-status" :class="{ working: card.agent.status !== 'idle' }">
              <LoaderCircle v-if="card.agent.status !== 'idle'" :size="13" class="spin" />
              {{ agentLine(card) }}
            </span>
          </div>
          <h3 class="sat-name">{{ card.agentName || card.name }}</h3>
          <div class="sat-agent">{{ card.agentName ? (card.name !== card.role ? card.name : `${card.role}'s agent`) : "Agent not named yet" }}</div>
          <p class="sat-desc">{{ card.description }}</p>
          <div v-if="card.line" class="sat-line" :class="card.line.state">
            <span class="dot" />{{ card.line.text }}<span class="faint">{{ ago(card.line.at) }}</span>
          </div>
          <div class="sat-list">
            <div class="sat-list-head">
              <span>{{ card.view.label }}</span>
              <span class="sat-count">{{ count(card) }}</span>
              <span v-for="c in breakdown(card)" :key="c" class="faint small">{{ c }}</span>
            </div>
            <div v-for="item in card.view.preview" :key="item.id" class="sat-item">
              <span class="sat-item-title">{{ item.title }}</span>
              <span v-if="word(item)" class="chip small">{{ word(item) }}</span>
              <span class="faint small">{{ ago(item.updatedAt) }}</span>
            </div>
            <div v-if="!card.view.preview.length" class="sat-item faint">Nothing here yet</div>
          </div>
          <footer class="sat-foot">
            <span>{{ tierLabel(card.tier) }}</span>
            <span><CalendarClock :size="13" /> {{ card.cronOn }} cron on</span>
            <span class="bar-spacer" />
            <span>{{ usd(card.spendToday) }} today</span>
          </footer>
        </article>
      </div>
    </div>
  </div>
</template>
