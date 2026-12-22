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
  OPTION_ORIGIN_LABELS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  ago,
  canCancelTicket,
  optionLetter,
  type GateDecision,
  type TicketPriority,
  type TicketQuestion,
  type TicketQuestionAnswer,
  type TicketStatus,
} from "@tsf/shared";
import BarPulse from "./BarPulse.vue";
import CommandCard from "./CommandCard.vue";
import LocalCommitCard from "./LocalCommitCard.vue";
import NavItems from "./NavItems.vue";
import { markdown } from "../lib/markdown";
import {
  addTicketNote,
  answerTicketGate,
  ask,
  deleteTicket,
  deleteTicketProof,
  factory,
  learningDecision,
  openJobRun,
  openLearning,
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
const commandOpen = computed(() => active.value?.gateKind === "command" && ["pending", "running"].includes(active.value.gateStatus ?? ""));
const availableStatuses = computed(() => {
  const ticket = active.value;
  if (!ticket) return [];
  return TICKET_STATUSES.filter(status => {
    if (status === ticket.status) return true;
    if (status === "cancelled") return canCancelTicket(ticket);
    if (ticket.status === "cancelled") return status === "queue";
    return !commandOpen.value;
  });
});
const deploy = computed(() => factory.value?.deployTarget);

const editingTitle = ref(false);
const titleDraft = ref("");
const editingSpec = ref(false);
const specDraft = ref("");
const newSubtask = ref("");
const noteDraft = ref("");
const gateNote = ref("");
const selectedOptions = ref<Record<string, string[]>>({});
const customAnswers = ref<Record<string, string>>({});
const gateBusy = ref(false);
async function decideLearning(approved: boolean) {
  const ticket = active.value;
  if (!ticket?.learningRunId || gateBusy.value) return;
  gateBusy.value = true;
  try {
    await learningDecision(ticket.id, ticket.learningRunId, approved);
  } finally { gateBusy.value = false; }
}
const deployBusy = ref(false);
const proofCaption = ref("");
const proofInput = ref<HTMLInputElement>();
const lightboxUrl = ref<string | null>(null);

watch(
  [() => active.value?.id, () => active.value?.gate?.askedAt],
  ([id], [prevId]) => {
    if (id !== prevId) {
      editingTitle.value = false;
      editingSpec.value = false;
      noteDraft.value = "";
      newSubtask.value = "";
    }
    gateNote.value = "";
    selectedOptions.value = {};
    customAnswers.value = {};
  },
);

const pendingQuestions = computed<TicketQuestion[]>(() =>
  active.value?.gate?.status === "pending" && active.value.gate.kind === "question" ? (active.value.gate.questions ?? []) : [],
);

function isOptionSelected(questionId: string, optionId: string): boolean {
  return (selectedOptions.value[questionId] ?? []).includes(optionId);
}

function selectOption(q: TicketQuestion, optionId: string) {
  const cur = selectedOptions.value[q.id] ?? [];
  if (q.multiSelect) {
    const next = cur.includes(optionId) ? cur.filter((id) => id !== optionId) : [...cur, optionId];
    selectedOptions.value = { ...selectedOptions.value, [q.id]: next };
  } else {
    selectedOptions.value = { ...selectedOptions.value, [q.id]: [optionId] };
    if (customAnswers.value[q.id]) {
      customAnswers.value = { ...customAnswers.value, [q.id]: "" };
    }
  }
}

function onCustomInput(q: TicketQuestion, value: string) {
  customAnswers.value = { ...customAnswers.value, [q.id]: value };
  if (!q.multiSelect && value.trim()) {
    selectedOptions.value = { ...selectedOptions.value, [q.id]: [] };
  }
}

function isQuestionAnswered(q: TicketQuestion): boolean {
  return (selectedOptions.value[q.id]?.length ?? 0) > 0 || Boolean(customAnswers.value[q.id]?.trim());
}

const answeredCount = computed(() => pendingQuestions.value.filter(isQuestionAnswered).length);
const allQuestionsAnswered = computed(
  () => pendingQuestions.value.length > 0 && answeredCount.value === pendingQuestions.value.length,
);

function resolvedAnswerText(q: TicketQuestion): string {
  const ans = active.value?.gate?.answers?.find((a) => a.questionId === q.id);
  if (!ans) return "";
  const parts: string[] = [];
  for (const id of ans.selected) {
    const idx = q.options.findIndex((o) => o.id === id);
    parts.push(idx >= 0 ? `${optionLetter(idx)}) ${q.options[idx].label}` : id);
  }
  if (ans.custom?.trim()) parts.push(`Custom: ${ans.custom.trim()}`);
  return parts.join("; ");
}

const isResolvedAnswerGate = computed(
  () =>
    active.value?.gate?.status === "answered" ||
    (active.value?.gate?.kind === "question" && active.value.gate.status === "needs_work"),
);

function openReportLink(event: MouseEvent) {
  if (!active.value?.episodeKey || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const href = (event.target as Element).closest("a")?.getAttribute("href");
  if (!href || !/^#learning-friction-\d+-[eg]-[a-f0-9]{20}$/.test(href)) return;
  event.preventDefault();
  void openLearning(href.slice(1));
}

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
  const select = e.target as HTMLSelectElement;
  const status = select.value as TicketStatus;
  select.value = active.value.status;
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
  const structured = isQuestion ? pendingQuestions.value : [];
  let answersPayload: TicketQuestionAnswer[] | undefined;

  if (isQuestion && structured.length > 0) {
    const missing = structured.findIndex((q) => !isQuestionAnswered(q));
    if (missing >= 0) {
      toast(`Select an option or enter a custom answer for question ${missing + 1}`, "warn");
      return;
    }
    answersPayload = structured.map((q) => {
      const selected = selectedOptions.value[q.id] ?? [];
      const custom = customAnswers.value[q.id]?.trim();
      return { questionId: q.id, selected, ...(custom ? { custom } : {}) };
    });
  } else if (decision !== "approved" && !gateNote.value.trim()) {
    toast(isQuestion ? "Write your answers before sending" : "Add a short note explaining what needs work", "warn");
    return;
  }

  const finalDecision: GateDecision = isQuestion ? "answered" : decision;
  gateBusy.value = true;
  const res = await answerTicketGate(active.value.id, finalDecision, gateNote.value.trim() || undefined, answersPayload);
  gateBusy.value = false;
  if (res) {
    gateNote.value = "";
    selectedOptions.value = {};
    customAnswers.value = {};
    ui.layout.agent = true;
    toast(
      isQuestion
        ? "Answers sent — moved to Queue"
        : decision === "approved"
          ? "Approved — agent is merging and deploying"
          : "Sent back to Queue",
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

async function workNow() {
  if (!active.value || active.value.status === "cancelled") return;
  const ticketId = active.value.id;
  if (
    active.value.status === "review" ||
    active.value.status === "queue" ||
    active.value.status === "plan"
  ) {
    if (!await updateTicket(ticketId, { status: "in_progress" })) return;
  }
  ui.layout.agent = true;
  void send(`Work on ticket ${ticketId} now.`);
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
            <h1 v-if="active.learningRunId" class="ticket-h1">{{ active.title }}</h1>
            <input
              v-else-if="editingTitle"
              v-model="titleDraft"
              class="input ticket-title-input"
              maxlength="120"
              autofocus
              @blur="saveTitle"
              @keydown.enter="saveTitle"
              @keydown.esc="editingTitle = false"
            />
            <h1 v-else class="ticket-h1" title="Click to edit title" @click="!commandOpen && startTitleEdit()">
              {{ active.title }}
            </h1>
            <button v-if="!active.learningRunId && active.status !== 'cancelled'" class="icon-btn small" :disabled="commandOpen" title="Ask agent to work this ticket" aria-label="Work ticket" @click="workNow">
              <Play :size="15" />
            </button>
            <button v-if="!active.learningRunId || active.status === 'done'" class="icon-btn small" :disabled="commandOpen" title="Delete ticket" aria-label="Delete ticket" @click="removeTicket">
              <Trash2 :size="15" />
            </button>
          </div>

          <div v-if="!active.learningRunId" class="ticket-controls">
            <select class="select control-select" :disabled="availableStatuses.length < 2" :value="active.status" aria-label="Ticket status" @change="changeStatus">
              <option v-for="s in availableStatuses" :key="s" :value="s">{{ TICKET_STATUS_LABELS[s] }}</option>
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

        <section v-if="active.learningRunId" class="ticket-banner learning-request" :class="active.status === 'review' ? 'gate-pending' : 'gate-answered'">
          <div class="banner-head">
            <ShieldAlert v-if="active.status === 'review'" :size="18" class="warn" />
            <strong>{{ active.status === 'review' ? "Агент предлагает разобрать уроки" : "Запрос закрыт" }}</strong>
          </div>
          <p class="gate-question">{{ active.description }}</p>
          <div class="gate-actions">
            <template v-if="active.status === 'review'">
              <button class="btn primary" :disabled="gateBusy" @click="decideLearning(true)">Разрешить анализ</button>
              <button class="btn ghost" :disabled="gateBusy" @click="decideLearning(false)">Отклонить</button>
            </template>
            <button class="btn small ghost" @click="openLearning(`run-${active.learningRunId}`)">Открыть запуск №{{ active.learningRunId }}</button>
          </div>
        </section>

        <LocalCommitCard
          v-if="active.localCommit"
          :key="active.localCommit.key"
          :ticket-id="active.id"
          :request="active.localCommit"
        />

        <!-- Human Gate card -->
        <CommandCard v-if="active.gate?.command" :key="active.gate.command.key" :ticket-id="active.id" :gate="active.gate" />
        <section v-else-if="active.gate && active.gate.status === 'pending'" class="ticket-banner gate-pending">
          <div class="banner-head">
            <ShieldAlert :size="18" class="warn" />
            <strong>{{ active.gate.kind === "question" ? "Waiting for your answers" : "Approval requested" }}</strong>
            <span v-if="pendingQuestions.length > 1" class="chip" :class="{ ok: allQuestionsAnswered }">
              {{ answeredCount }}/{{ pendingQuestions.length }} answered
            </span>
            <span class="chip mono">commit {{ active.gate.commit.slice(0, 9) }}</span>
            <span class="spacer" />
            <span class="faint">{{ ago(active.gate.askedAt) }}</span>
          </div>

          <p v-if="active.gate.question" class="gate-question">{{ active.gate.question }}</p>

          <!-- Structured questions with selectable options + per-question custom answer -->
          <div v-if="pendingQuestions.length" class="question-list">
            <article v-for="(q, qi) in pendingQuestions" :key="q.id" class="question-card" :class="{ answered: isQuestionAnswered(q) }">
              <header class="question-head">
                <span class="question-index">{{ qi + 1 }}</span>
                <span class="question-prompt">{{ q.prompt }}</span>
                <span class="question-mode faint">{{ q.multiSelect ? "Select one or more" : "Select one" }}</span>
              </header>

              <div class="option-list" :role="q.multiSelect ? 'group' : 'radiogroup'" :aria-label="q.prompt">
                <button
                  v-for="(opt, oi) in q.options"
                  :key="opt.id"
                  type="button"
                  class="option-btn"
                  :class="{ on: isOptionSelected(q.id, opt.id), multi: q.multiSelect }"
                  :aria-pressed="isOptionSelected(q.id, opt.id)"
                  @click="selectOption(q, opt.id)"
                >
                  <span class="option-mark" :class="{ multi: q.multiSelect, on: isOptionSelected(q.id, opt.id) }">
                    <Check v-if="isOptionSelected(q.id, opt.id)" :size="12" :stroke-width="2.75" />
                  </span>
                  <span class="option-letter mono">{{ optionLetter(oi) }}</span>
                  <span class="option-body">
                    <span class="option-label">
                      {{ opt.label }}
                      <span v-if="opt.origin" class="option-origin">
                        <GitCommitHorizontal v-if="opt.origin === 'upstream'" :size="14" aria-hidden="true" />
                        <GitBranch v-else :size="14" aria-hidden="true" />
                        {{ OPTION_ORIGIN_LABELS[opt.origin] }}
                      </span>
                    </span>
                    <span v-if="opt.description" class="option-desc">{{ opt.description }}</span>
                  </span>
                </button>
              </div>

              <label class="custom-answer-row" :class="{ on: Boolean(customAnswers[q.id]?.trim()) }">
                <span class="custom-answer-label">Custom answer</span>
                <input
                  type="text"
                  class="input custom-answer-input"
                  :value="customAnswers[q.id] ?? ''"
                  :placeholder="q.multiSelect ? 'Optional custom answer (can combine with options above)' : 'Write your own answer instead of options above'"
                  @input="onCustomInput(q, ($event.target as HTMLInputElement).value)"
                />
              </label>
            </article>
          </div>

          <textarea
            v-model="gateNote"
            class="textarea"
            :rows="pendingQuestions.length ? 2 : 3"
            :placeholder="
              pendingQuestions.length
                ? 'Additional note (optional)'
                : active.gate.kind === 'question'
                  ? 'Write your answers to the questions above'
                  : 'Optional note for Approve, or required feedback for Needs work'
            "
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
              v-if="active.gate.kind === 'question'"
              class="btn primary"
              :disabled="gateBusy || (pendingQuestions.length > 0 && !allQuestionsAnswered)"
              @click="answerGate('answered')"
            >
              Send my answers
            </button>
            <button
              v-else
              class="btn"
              :disabled="gateBusy"
              @click="answerGate('needs_work')"
            >
              Needs work
            </button>
          </div>
        </section>

        <section
          v-else-if="active.gate"
          class="ticket-banner"
          :class="active.gate.status === 'approved' ? 'gate-approved' : isResolvedAnswerGate ? 'gate-answered' : 'gate-rejected'"
        >
          <div class="banner-head">
            <ShieldCheck v-if="active.gate.status === 'approved'" :size="16" class="ok" />
            <CheckCircle2 v-else-if="isResolvedAnswerGate" :size="16" class="accent" />
            <ShieldAlert v-else :size="16" class="bad" />
            <strong>{{
              active.gate.status === "approved"
                ? "Approved"
                : isResolvedAnswerGate
                  ? "Answers sent"
                  : "Needs work"
            }}</strong>
            <span class="chip mono">{{ active.gate.commit.slice(0, 9) }}</span>
            <span v-if="active.gate.answeredAt" class="faint">{{ ago(active.gate.answeredAt) }}</span>
            <span class="spacer" />
            <button
              v-if="active.gate.status === 'approved' && active.status === 'review' && !active.localCommit"
              class="btn primary small"
              :disabled="deployBusy"
              @click="retryMergeDeploy"
            >
              <LoaderCircle v-if="deployBusy" :size="14" class="spin" />
              <RefreshCw v-else :size="14" />
              Retry merge and deploy
            </button>
          </div>

          <div v-if="isResolvedAnswerGate && active.gate.questions?.length && active.gate.answers?.length" class="qa-summary">
            <div v-for="(q, qi) in active.gate.questions" :key="q.id" class="qa-summary-row">
              <span class="qa-summary-q">{{ qi + 1 }}. {{ q.prompt }}</span>
              <span class="qa-summary-a">{{ resolvedAnswerText(q) }}</span>
            </div>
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
        <section v-if="!active.learningRunId" class="ticket-section">
          <header class="section-head">
            <span class="eyebrow">Spec</span>
            <span class="spacer" />
            <button v-if="!editingSpec" :disabled="commandOpen" class="btn small ghost" @click="startSpecEdit"><Pencil :size="13" />Edit</button>
          </header>
          <div v-if="editingSpec" class="form">
            <textarea v-model="specDraft" class="textarea" rows="8" placeholder="Describe the goal, constraints and Done When checks" />
            <div class="gate-actions">
              <button class="btn primary small" @click="saveSpec">Save spec</button>
              <button class="btn small ghost" @click="editingSpec = false">Cancel</button>
            </div>
          </div>
          <div v-else class="prose spec-body" @click="openReportLink" v-html="specHtml" />
        </section>

        <!-- Plan subtasks -->
        <section v-if="!active.learningRunId" class="ticket-section">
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
        <section v-if="!active.learningRunId" class="ticket-section">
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
