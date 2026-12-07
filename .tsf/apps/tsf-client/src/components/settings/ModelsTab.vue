<script setup lang="ts">
// Model, one of the core four: the tier the agent runs on now with its thinking level, and the stack of tiers and grades.
// With Full Model Names off (the default), real model names never show; turn it on to see and change them. Agent
// settings has the same switch.
import { computed, ref, watch } from "vue";
import { Eye, ExternalLink, RefreshCw } from "@lucide/vue";
import { DEFAULT_STACK, providerOf, type AuthLoginMethod, type ModelView, type ModelProvider, THINKING_LEVELS, tokens, type Grade, type StackModel, type Thinking, type ThinkingDisplay } from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import TierBadge from "../TierBadge.vue";
import { factory, patchSettings, toast, startAuthLogin, cancelAuthLogin, submitAuthCode, refreshProviderModels, logoutProvider } from "../../lib/store";

const state = computed(() => factory.value!);
const s = computed(() => state.value.settings);
const THINKING_DISPLAY_LABELS: { id: ThinkingDisplay; label: string }[] = [
  { id: "full", label: "Full Thinking" },
  { id: "entry", label: "Show Entry" },
  { id: "hide", label: "Hide" },
];
const current = computed(() => state.value.agent.model);
const drafts = ref<Record<string, string>>({});

const login = computed(() => state.value.authLogin);
const pending = computed(() => login.value?.status === "pending" || login.value?.status === "starting");
const busy = ref(false);
const callback = ref("");
watch(() => login.value?.url, () => { callback.value = ""; });

async function authAction(action: () => Promise<unknown>) {
  busy.value = true;
  try { await action(); } finally { busy.value = false; }
}

function signIn(provider: ModelProvider, method: AuthLoginMethod) {
  return authAction(async () => {
    const started = await startAuthLogin(provider, method);
    if (started?.url) window.open(started.url, "_blank", "noopener");
  });
}

function sendCode(provider: ModelProvider) {
  return authAction(async () => {
    if (await submitAuthCode(provider, callback.value.trim())) callback.value = "";
  });
}

function catalog(provider: ModelProvider) {
  return state.value.providers.find((p) => p.id === provider)?.models ?? [];
}

function modelOptions(row: ModelView) {
  const options = catalog(row.provider);
  return options.some((m) => m.id === row.model) ? options : [{ id: row.model, name: row.model }, ...options];
}

async function setProvider(row: ModelView, provider: ModelProvider) {
  const defaults = DEFAULT_STACK.filter((m) => providerOf(m) === provider);
  const preferred = defaults.find((m) => m.grade === row.grade) ?? defaults[0];
  const options = catalog(provider);
  const model = provider === "openrouter" ? preferred?.model :
    (options.find((m) => m.id === row.model || m.id === preferred?.model) ?? options[0])?.id;
  if (!model) return;
  delete drafts.value[row.grade];
  await patchSettings({ models: { stack: stackWith(row.grade, { provider, model }) } });
}

const price = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${n % 1 ? n.toFixed(1) : n}`);

function stackWith(grade: Grade, change: Partial<StackModel>): StackModel[] {
  return s.value.models.stack.map((row) => (row.grade === grade ? { ...row, ...change } : row));
}
async function setModel(grade: Grade, id = drafts.value[grade]?.trim()) {
  if (!id || id === s.value.models.stack.find((r) => r.grade === grade)?.model) return;
  if (await patchSettings({ models: { stack: stackWith(grade, { model: id }) } })) toast(`${grade} now runs ${id}`, "ok");
  delete drafts.value[grade];
}
const setDefaultThinking = (grade: Grade, thinking: Thinking) => patchSettings({ models: { stack: stackWith(grade, { thinking }) } });
const use = (row: StackModel) => patchSettings({ agent: { model: row.grade, thinking: row.thinking } });
</script>

<template>
  <div>
    <div class="tab-head">
      <div>
        <h3><CoreFourIcon part="model" :size="24" />Model</h3>
        <p>Each grade runs one model. Turn on Full Model Names to change its provider or model.</p>
      </div>
    </div>

    <div class="cards">
      <div class="card">
        <div class="card-head">
          <TierBadge :grade="current.grade" :model="current.model" :provider="current.provider" large />
          <span class="spacer" />
          <span class="eyebrow">Running now</span>
        </div>
        <div v-if="current.thinkingLevels.length > 1" class="setting-line" style="margin-top: 18px">
          <span class="label wide">Thinking</span>
          <div class="segmented">
            <button v-for="level in current.thinkingLevels" :key="level" :class="{ on: state.agent.thinking === level }" @click="patchSettings({ agent: { thinking: level } })">
              {{ level }}
            </button>
          </div>
        </div>
        <p v-else-if="current.thinkingLevels[0] && current.thinkingLevels[0] !== 'off'" class="desc">Thinking is fixed at {{ current.thinkingLevels[0] }}.</p>
        <p v-else class="desc">This model has no thinking levels.</p>
        <div class="setting-line" style="margin-top: 14px">
          <span class="label wide">Thinking in chat</span>
          <div class="segmented" role="radiogroup" aria-label="Thinking in chat">
            <button
              v-for="d in THINKING_DISPLAY_LABELS"
              :key="d.id"
              role="radio"
              :aria-checked="s.models.thinkingDisplay === d.id"
              :class="{ on: s.models.thinkingDisplay === d.id }"
              @click="patchSettings({ models: { thinkingDisplay: d.id } })"
            >
              {{ d.label }}
            </button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h4>Providers</h4></div>
        <div class="provider-list">
          <div v-for="p in state.providers" :key="p.id">
            <div class="provider-row">
              <div>
                <div class="provider-title">{{ p.name }}</div>
                <div class="faint provider-sub">
                  <template v-if="p.configured">Connected via {{ p.source ?? p.name }}</template>
                  <template v-else-if="p.id === 'openrouter'">Set OPENROUTER_API_KEY in .env</template>
                  <template v-else>Subscription disconnected</template>
                </div>
              </div>
              <div v-if="p.isSubscription" class="provider-actions">
                <template v-if="p.configured">
                  <button v-if="p.id === 'antigravity'" class="btn small" :disabled="busy" @click="authAction(() => refreshProviderModels(p.id))"><RefreshCw :size="13" /> Refresh</button>
                  <button class="btn small ghost" :disabled="busy" @click="authAction(() => logoutProvider(p.id))">Sign out</button>
                </template>
                <template v-else>
                  <button class="btn small primary" :disabled="busy || pending || state.provider === 'faux'" @click="signIn(p.id, 'browser')">Sign in</button>
                  <button v-if="p.id === 'openai-codex'" class="btn small" :disabled="busy || pending || state.provider === 'faux'" @click="signIn(p.id, 'device_code')">Device code</button>
                </template>
              </div>
            </div>
            <div v-if="login?.provider === p.id && (pending || login.error)" class="auth-box">
              <div class="auth-box-head">
                <span v-if="login.error" class="bad">{{ login.error }}</span>
                <span v-else>Complete sign-in with {{ p.name }}</span>
                <span class="spacer" />
                <button class="btn small ghost" :disabled="busy" @click="authAction(() => cancelAuthLogin(p.id))">{{ pending ? "Cancel" : "Dismiss" }}</button>
              </div>
              <div v-if="pending" class="auth-url-row">
                <a v-if="login.url || login.verificationUri" class="btn small" :href="login.verificationUri ?? login.url" target="_blank" rel="noopener">
                  Open sign-in page <ExternalLink :size="12" />
                </a>
                <code v-if="login.userCode" class="device-code">{{ login.userCode }}</code>
                <span v-if="login.instructions" class="faint">{{ login.instructions }}</span>
              </div>
              <form v-if="pending && login.acceptsCode" class="auth-code-form" @submit.prevent="sendCode(p.id)">
                <input v-model="callback" class="input mono" aria-label="Authorization code or callback URL" placeholder="Paste the callback URL" />
                <button class="btn small" :disabled="busy || !callback.trim()">Submit</button>
              </form>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h4>Model stack</h4></div>
        <div style="margin-top: 12px">
          <div
            v-for="m in state.models"
            :key="m.grade"
            class="stack-row"
            :style="{ opacity: m.available ? 1 : 0.55 }"
          >
            <div>
              <TierBadge :grade="m.grade" :model="m.model" :provider="m.provider" />
              <div v-if="!s.models.showAsTiers" class="stack-edit">
                <select class="select stack-provider" :value="m.provider" :aria-label="`Provider for ${m.grade}`" @change="setProvider(m, ($event.target as HTMLSelectElement).value as ModelProvider)">
                  <option value="openrouter">OpenRouter</option>
                  <option value="openai-codex">Codex</option>
                  <option value="antigravity">Antigravity</option>
                </select>
                <input v-if="m.provider === 'openrouter'" class="input mono stack-model-input"
                  :value="drafts[m.grade] ?? m.model" :aria-label="`Model for ${m.grade}`"
                  @input="drafts[m.grade] = ($event.target as HTMLInputElement).value"
                  @keydown.enter="setModel(m.grade)" @blur="setModel(m.grade)" />
                <select v-else class="select stack-model-input" :value="m.model" :aria-label="`Model for ${m.grade}`"
                  @change="setModel(m.grade, ($event.target as HTMLSelectElement).value)">
                  <option v-for="option in modelOptions(m)" :key="option.id" :value="option.id">{{ option.id }}</option>
                </select>
              </div>
            </div>
            <div class="muted" style="font-size: calc(12.5px * var(--text-scale)); font-variant-numeric: tabular-nums">
              <template v-if="m.available">
                {{ tokens(m.contextWindow) }} context<br />
                <template v-if="m.provider === 'openai-codex'">Codex subscription</template>
                <template v-else-if="m.provider === 'antigravity'">Antigravity subscription</template>
                <template v-else>{{ price(m.cost.input) }} in {{ price(m.cost.output) }} out per M</template>
                <Eye v-if="m.vision" :size="12" style="margin-left: 6px; vertical-align: -1px" />
              </template>
              <span v-else class="warn">{{ m.provider === "antigravity" ? "Not in Antigravity" : m.provider === "openai-codex" ? "Not in OpenAI Codex" : "Not on OpenRouter" }}</span>
            </div>
            <select class="select stack-thinking" :value="m.thinking" :aria-label="`Default thinking for ${m.grade}`" @change="setDefaultThinking(m.grade, ($event.target as HTMLSelectElement).value as Thinking)">
              <option v-for="level in THINKING_LEVELS" :key="level" :value="level">{{ level }}</option>
            </select>
            <div class="stack-action">
              <span v-if="m.grade === current.grade" class="chip accent">Current</span>
              <button v-else class="btn small" :disabled="!m.available" @click="use(m)">Use</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h4>Full Model Names</h4>
          <span class="spacer" />
          <button
            class="switch"
            :class="{ on: !s.models.showAsTiers }"
            role="switch"
            :aria-checked="!s.models.showAsTiers"
            aria-label="Full Model Names"
            @click="patchSettings({ models: { showAsTiers: !s.models.showAsTiers } })"
          />
        </div>
        <p class="desc">On: each tier shows its real model name, and you can change which model each grade runs. Off: only SOTA, Workhorse and Lightweight with a grade.</p>
      </div>
    </div>
  </div>
</template>
