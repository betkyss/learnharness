<script setup lang="ts">
// The center panel in Board mode: full ticket spec, interactive plan subtasks, Playwright & uploaded proof gallery,
// chronological activity notes, commit-pinned Human Gate (Approve & Deploy / Needs work), and Pending Deploy banner.
import { computed, ref, watch } from "vue";
import {
  Check,
  CheckCircle2,
  GitBranch,
  GitCommitHorizontal,
  ImagePlus,
  KanbanSquare,
  Laptop,
  LoaderCircle,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "@lucide/vue";
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  ago,
  type GateDecision,
  type TicketPriority,
  type TicketStatus,
} from "@tsf/shared";
import BarPulse from "./BarPulse.vue";
import NavItems from "./NavItems.vue";
import { markdown } from "../lib/markdown";
import {
  addTicketNote,
  answerTicketGate,
  ask,
  deleteTicket,
  deleteTicketProof,
  factory,
  mergeDeployTicket,
  requestNewTicket,
  send,
  tickets,
  toast,
  triggerDeployPending,
  ui,
  updateTicket,
  uploadTicketProof,
} from "../lib/store";

const active = computed(() => (ui.activeTicket ? tickets.get(ui.activeTicket) : undefined));
const deploy = computed(() => factory.value?.deployTarget);

const editingTitle = ref(false);
const titleDraft = ref("");
const editingSpec = ref(false);
const specDraft = ref("");
const newSubtask = ref("");
const noteDraft = ref("");
const gateNote = ref("");
const gateBusy = ref(false);
const deployBusy = ref(false);
const proofCaption = ref("");
const proofInput = ref<HTMLInputElement>();
const lightboxUrl = ref<string | null>(null);

watch(
  () => active.value?.id,
  () => {
    editingTitle.value = false;
    editingSpec.value = false;
    gateNote.value = "";
    noteDraft.value = "";
    newSubtask.value = "";
  },
);

const specHtml = computed(() => markdown(active.value?.description || "_No spec written yet._"));

const SUGGESTIONS = [
  "Work the board now",
  "Check MacBook deploy status",
  "Create a factory status page",
];

function suggest(text: string) {
  ui.layout.agent = true;
  void send(text);
}

function startTitleEdit() {
  if (!active.value) return;
  titleDraft.value = active.value.title;
  editingTitle.value = true;
}

async function saveTitle() {
  if (!active.value) return;
  const next = titleDraft.value.trim();
  editingTitle.value = false;
  if (next && next !== active.value.title) {
    await updateTicket(active.value.id, { title: next });
  }
}

function startSpecEdit() {
  if (!active.value) return;
  specDraft.value = active.value.description;
  editingSpec.value = true;
}

async function saveSpec() {
  if (!active.value) return;
  editingSpec.value = false;
  await updateTicket(active.value.id, { description: specDraft.value });
}

async function changeStatus(e: Event) {
  if (!active.value) return;
  const status = (e.target as HTMLSelectElement).value as TicketStatus;
  await updateTicket(active.value.id, { status });
}

async function changePriority(e: Event) {
  if (!active.value) return;
  const priority = (e.target as HTMLSelectElement).value as TicketPriority;
  await updateTicket(active.value.id, { priority });
}

async function toggleSubtask(subId: string) {
  if (!active.value) return;
  const plan = active.value.plan.map((s) => (s.id === subId ? { ...s, done: !s.done } : s));
  await updateTicket(active.value.id, { plan });
}

async function removeSubtask(subId: string) {
  if (!active.value) return;
  const plan = active.value.plan.filter((s) => s.id !== subId);
  await updateTicket(active.value.id, { plan });
}

async function addSubtask() {
  if (!active.value) return;
  const text = newSubtask.value.trim();
  if (!text) return;
  newSubtask.value = "";
  const plan = [...active.value.plan, { id: Math.random().toString(36).slice(2, 10), text, done: false }];
  await updateTicket(active.value.id, { plan });
}

async function submitNote() {
  if (!active.value) return;
  const text = noteDraft.value.trim();
  if (!text) return;
  noteDraft.value = "";
  await addTicketNote(active.value.id, text);
}

async function onProofFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !active.value) return;
  const updated = await uploadTicketProof(active.value.id, file, proofCaption.value.trim());
  if (updated) {
    proofCaption.value = "";
    toast("Proof screenshot attached", "ok");
  }
}

async function onPasteProof(e: ClipboardEvent) {
  if (!active.value) return;
  const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
  if (!file) return;
  e.preventDefault();
  const updated = await uploadTicketProof(active.value.id, file, proofCaption.value.trim() || "Pasted screenshot");
  if (updated) toast("Proof screenshot attached", "ok");
}

async function removeProof(proofId: string) {
  if (!active.value) return;
  await deleteTicketProof(active.value.id, proofId);
}

async function answerGate(decision: GateDecision) {
  if (!active.value || gateBusy.value) return;
  const isQuestion = active.value.gate?.kind === "question";
  if (decision === "needs_work" && !gateNote.value.trim()) {
    toast(isQuestion ? "Add your answers before sending" : "Add a short note explaining what needs work", "warn");
    return;
  }
  gateBusy.value = true;
  const res = await answerTicketGate(active.value.id, decision, gateNote.value.trim() || undefined);
  gateBusy.value = false;
  if (res) {
    gateNote.value = "";
    ui.layout.agent = true;
    toast(
      isQuestion
        ? "Answers sent — agent is resuming"
        : decision === "approved"
          ? "Approved — agent is merging and deploying"
          : "Sent back for changes",
      "ok",
    );
  }
}

async function retryMergeDeploy() {
  if (!active.value || deployBusy.value) return;
  deployBusy.value = true;
  const res = await mergeDeployTicket(active.value.id);
  deployBusy.value = false;
  if (res) toast(res.message, res.status === "deployed" ? "ok" : "warn", 6000);
}

async function retryDeployNow() {
  if (deployBusy.value) return;
  deployBusy.value = true;
  const res = await triggerDeployPending(false);
  deployBusy.value = false;
  if (res) toast(res.message, res.status === "deployed" ? "ok" : "warn", 5000);
}

async function removeTicket() {
  if (!active.value) return;
  const ok = await ask({
    title: "Delete this ticket?",
    message: `"${active.value.title}" will be removed from the board.`,
    confirm: "Delete",
    danger: true,
  });
  if (ok) await deleteTicket(active.value.id);
}

function workNow() {
  if (!active.value) return;
  ui.layout.agent = true;
  void send(`Work on ticket ${active.value.id} now.`);
}
</script>

<template>
  <div class="page-head">
    <BarPulse panel="page" />
    <span class="title">{{ active?.title ?? "Ticket" }}</span>
    <NavItems bar="center" />
  </div>

  <div class="ticket-stage" @paste="onPasteProof">
    <Transition name="fade" mode="out-in">
      <div v-if="active" :key="active.id" class="ticket-detail">
        <!-- Header & metadata -->
        <header class="ticket-header">
          <div class="ticket-title-row">
            <input
              v-if="editingTitle"
              v-model="titleDraft"
              class="input ticket-title-input"
              maxlength="120"
              autofocus
              @blur="saveTitle"
              @keydown.enter="saveTitle"
              @keydown.esc="editingTitle = false"
            />
            <h1 v-else class="ticket-h1" title="Click to edit title" @click="startTitleEdit">
              {{ active.title }}
            </h1>
            <button class="icon-btn small" title="Ask agent to work this ticket" aria-label="Work ticket" @click="workNow">
              <Play :size="15" />
            </button>
            <button class="icon-btn small" title="Delete ticket" aria-label="Delete ticket" @click="removeTicket">
              <Trash2 :size="15" />
            </button>
          </div>

          <div class="ticket-controls">
            <select class="select control-select" :value="active.status" aria-label="Ticket status" @change="changeStatus">
              <option v-for="s in TICKET_STATUSES" :key="s" :value="s">{{ TICKET_STATUS_LABELS[s] }}</option>
            </select>
            <select class="select control-select" :value="active.priority" aria-label="Ticket priority" @change="changePriority">
              <option v-for="p in TICKET_PRIORITIES" :key="p" :value="p">{{ p }}</option>
            </select>
            <span class="chip mono">{{ active.id }}</span>
            <span v-if="active.branch" class="chip mono"><GitBranch :size="12" />{{ active.branch }}</span>
            <span v-if="active.mergedCommit" class="chip mono"><GitCommitHorizontal :size="12" />merged {{ active.mergedCommit.slice(0, 7) }}</span>
            <span v-if="active.deployedCommit" class="chip ok mono"><CheckCircle2 :size="12" />deployed {{ active.deployedCommit.slice(0, 7) }}</span>
            <span class="faint updated-at">Updated {{ ago(active.updatedAt) }}</span>
          </div>
        </header>

        <!-- Human Gate card -->
        <section v-if="active.gate && active.gate.status === 'pending'" class="ticket-banner gate-pending">
          <div class="banner-head">
            <ShieldAlert :size="18" class="warn" />
            <strong>{{ active.gate.kind === "question" ? "Developer answers needed" : "Approval requested" }}</strong>
            <span class="chip mono">commit {{ active.gate.commit.slice(0, 9) }}</span>
            <span class="spacer" />
            <span class="faint">{{ ago(active.gate.askedAt) }}</span>
          </div>
          <p class="gate-question" style="white-space: pre-wrap">{{ active.gate.question }}</p>
          <textarea
            v-model="gateNote"
            class="textarea"
            rows="3"
            :placeholder="active.gate.kind === 'question' ? 'Write your answers to the questions above' : 'Optional note for Approve, or required feedback for Needs work'"
          />
          <div class="gate-actions">
            <button
              v-if="active.gate.kind !== 'question'"
              class="btn primary"
              :disabled="gateBusy"
              @click="answerGate('approved')"
            >
              <ShieldCheck :size="15" />Approve and Deploy
            </button>
            <button
              class="btn"
              :class="{ primary: active.gate.kind === 'question' }"
              :disabled="gateBusy"
              @click="answerGate('needs_work')"
            >
              {{ active.gate.kind === "question" ? "Send answers" : "Needs work" }}
            </button>
          </div>
        </section>

        <section v-else-if="active.gate" class="ticket-banner" :class="active.gate.status === 'approved' ? 'gate-approved' : 'gate-rejected'">
          <div class="banner-head">
            <ShieldCheck v-if="active.gate.status === 'approved'" :size="16" class="ok" />
            <ShieldAlert v-else :size="16" class="bad" />
            <strong>{{
              active.gate.status === "approved"
                ? "Approved"
                : active.gate.kind === "question"
                  ? "Answers sent"
                  : "Needs work"
            }}</strong>
            <span class="chip mono">{{ active.gate.commit.slice(0, 9) }}</span>
            <span v-if="active.gate.answeredAt" class="faint">{{ ago(active.gate.answeredAt) }}</span>
            <span class="spacer" />
            <button
              v-if="active.gate.status === 'approved' && active.status === 'review'"
              class="btn primary small"
              :disabled="deployBusy"
              @click="retryMergeDeploy"
            >
              <LoaderCircle v-if="deployBusy" :size="14" class="spin" />
              <RefreshCw v-else :size="14" />
              Retry merge and deploy
            </button>
          </div>
          <p v-if="active.gate.note" class="gate-question">{{ active.gate.note }}</p>
        </section>

        <!-- Pending Deploy card -->
        <section v-if="active.status === 'pending_deploy'" class="ticket-banner deploy-pending">
          <div class="banner-head">
            <Laptop :size="16" :class="deploy?.reachable ? 'ok' : 'warn'" />
            <strong>Waiting to deploy to MacBook</strong>
            <span v-if="active.mergedCommit" class="chip mono">{{ active.mergedCommit.slice(0, 9) }}</span>
            <span class="spacer" />
            <span class="chip" :class="deploy?.reachable ? 'ok' : 'warn'">
              {{ deploy?.reachable ? "MacBook online" : "MacBook offline" }}
            </span>
          </div>
          <p class="gate-question">
            {{ active.deployError || "Merge, push and LearnHarness.app build succeeded. Auto-deploy runs automatically when MacBook comes online." }}
          </p>
          <div class="gate-actions">
            <button class="btn primary small" :disabled="deployBusy" @click="retryDeployNow">
              <LoaderCircle v-if="deployBusy" :size="14" class="spin" />
              <RefreshCw v-else :size="14" />
              Retry deploy now
            </button>
          </div>
        </section>

        <!-- Spec -->
        <section class="ticket-section">
          <header class="section-head">
            <span class="eyebrow">Spec</span>
            <span class="spacer" />
            <button v-if="!editingSpec" class="btn small ghost" @click="startSpecEdit"><Pencil :size="13" />Edit</button>
          </header>
          <div v-if="editingSpec" class="form">
            <textarea v-model="specDraft" class="textarea" rows="8" placeholder="Describe the goal, constraints and Done When checks" />
            <div class="gate-actions">
              <button class="btn primary small" @click="saveSpec">Save spec</button>
              <button class="btn small ghost" @click="editingSpec = false">Cancel</button>
            </div>
          </div>
          <div v-else class="prose spec-body" v-html="specHtml" />
        </section>

        <!-- Plan subtasks -->
        <section class="ticket-section">
          <header class="section-head">
            <span class="eyebrow">Plan</span>
            <span v-if="active.planTotal" class="chip">{{ active.planDone }}/{{ active.planTotal }}</span>
          </header>
          <div v-if="active.plan.length" class="subtask-list">
            <div v-for="sub in active.plan" :key="sub.id" class="subtask-item" :class="{ done: sub.done }">
              <button class="subtask-check" :aria-checked="sub.done" role="checkbox" @click="toggleSubtask(sub.id)">
                <Check v-if="sub.done" :size="12" />
              </button>
              <span class="subtask-text">{{ sub.text }}</span>
              <button class="icon-btn small subtask-del" aria-label="Remove subtask" @click="removeSubtask(sub.id)">
                <X :size="13" />
              </button>
            </div>
          </div>
          <form class="inline-add" @submit.prevent="addSubtask">
            <input v-model="newSubtask" class="input" placeholder="Add a subtask" />
            <button type="submit" class="btn small" :disabled="!newSubtask.trim()"><Plus :size="14" />Add</button>
          </form>
        </section>

        <!-- Proof screenshots -->
        <section class="ticket-section">
          <header class="section-head">
            <span class="eyebrow">Proof</span>
            <span v-if="active.proofs.length" class="chip">{{ active.proofs.length }}</span>
            <span class="spacer" />
            <input ref="proofInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="onProofFile" />
            <button class="btn small" @click="proofInput?.click()"><ImagePlus :size="14" />Attach screenshot</button>
          </header>
          <div v-if="active.proofs.length" class="proof-grid">
            <figure v-for="p in active.proofs" :key="p.id" class="proof-card">
              <img :src="p.url" :alt="p.caption || 'Proof screenshot'" @click="lightboxUrl = p.url" />
              <figcaption>
                <span class="proof-caption">{{ p.caption || p.file }}</span>
                <span class="faint">{{ p.by }}</span>
                <button class="icon-btn small" aria-label="Remove proof" @click="removeProof(p.id)"><X :size="13" /></button>
              </figcaption>
            </figure>
          </div>
          <p v-else class="faint" style="margin: 0">No screenshots attached yet. Paste an image anywhere here or let the agent capture one with kanban_screenshot.</p>
        </section>

        <!-- Notes -->
        <section class="ticket-section">
          <header class="section-head">
            <span class="eyebrow">Notes</span>
            <span v-if="active.notes.length" class="chip">{{ active.notes.length }}</span>
          </header>
          <div v-if="active.notes.length" class="notes-list">
            <article v-for="n in active.notes" :key="n.id" class="note-item">
              <div class="note-head">
                <span class="chip mini" :class="n.by === 'user' ? 'accent' : n.by === 'system' ? 'ok' : ''">{{ n.by }}</span>
                <span class="faint">{{ ago(n.at) }}</span>
              </div>
              <p class="note-text">{{ n.text }}</p>
            </article>
          </div>
          <form class="inline-add" @submit.prevent="submitNote">
            <input v-model="noteDraft" class="input" placeholder="Add a note to this ticket" />
            <button type="submit" class="btn small" :disabled="!noteDraft.trim()"><MessageSquare :size="14" />Post</button>
          </form>
        </section>
      </div>

      <div v-else class="empty">
        <div class="empty-label">LEARNHARNESS FACTORY</div>
        <span class="glyph"><KanbanSquare :size="30" /></span>
        <h2>{{ (factory?.tickets.length ?? 0) ? "No ticket open" : "Board is empty" }}</h2>
        <p v-if="factory?.tickets.length">Pick a ticket from the board or press 1 to 9.</p>
        <p v-else>Create a ticket with your goal and Done When checks. The agent plans, builds in a worktree, verifies and asks before merging and deploying to MacBook.</p>
        <div class="suggestions">
          <button class="btn primary small" @click="requestNewTicket()"><Plus :size="14" />New ticket</button>
          <button v-for="s in SUGGESTIONS" :key="s" class="suggestion" @click="suggest(s)">{{ s }}</button>
        </div>
      </div>
    </Transition>
  </div>

  <Transition name="fade">
    <div v-if="lightboxUrl" class="backdrop" @click="lightboxUrl = null">
      <img :src="lightboxUrl" class="lightbox-img" alt="Proof preview" />
    </div>
  </Transition>
</template>
