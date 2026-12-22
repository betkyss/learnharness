<script setup lang="ts">
// Model, one of the core four: the tier the agent runs on now with its thinking level, and the stack of tiers and grades.
// With Full Model Names off (the default), real model names never show; turn it on to see and change them. Agent
// settings has the same switch.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ChevronDown, ChevronRight, Eye, EyeOff, ExternalLink, KeyRound, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "@lucide/vue";
import {
  DEFAULT_STACK,
  providerLabel,
  providerOf,
  type AuthLoginMethod,
  type ModelView,
  type ModelProvider,
  type ProviderConfig,
  type RelayApi,
  THINKING_LEVELS,
  tokens,
  type Grade,
  type StackModel,
  type Thinking,
  type ThinkingDisplay,
} from "@tsf/shared";
import CoreFourIcon from "../CoreFourIcon.vue";
import TierBadge from "../TierBadge.vue";
import {
  factory,
  providerActions,
  toast,
} from "../../lib/store";

const {
  patchSettings,
  startAuthLogin,
  submitAuthCode,
  cancelAuthLogin,
  refreshProviderModels,
  logoutProvider,
  testProvider,
  setProviderKey,
  deleteProviderKey,
} = providerActions();
const state = computed(() => factory.value!);
const s = computed(() => state.value.settings);
const THINKING_DISPLAY_LABELS: { id: ThinkingDisplay; label: string }[] = [
  { id: "full", label: "Full Thinking" },
  { id: "entry", label: "Show Entry" },
  { id: "hide", label: "Hide" },
];
const current = computed(() => state.value.agent.model);
const drafts = ref<Record<string, string>>({});
// Subscription providers read by their registry name; relays and OpenRouter read by price.
const providerInfo = computed(() => new Map(state.value.providers.map((p) => [p.id, p])));
const providerName = (id: string) => providerInfo.value.get(id)?.name ?? providerLabel(id);
const isSubscription = (id: string) => providerInfo.value.get(id)?.isSubscription ?? false;
const unavailableText = (m: ModelView) => `${isSubscription(m.provider) ? "Not in" : "Not on"} ${providerName(m.provider)}`;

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

const statusClass = (status?: string) => (status === "ok" ? "ok" : status === "no_models" ? "warn" : status ? "bad" : "");

const RELAY_API_OPTIONS: { id: RelayApi; label: string; placeholder: string }[] = [
  { id: "openai-completions", label: "OpenAI Completions (/chat/completions)", placeholder: "https://relay.example/v1" },
  { id: "openai-responses", label: "OpenAI Responses (/responses)", placeholder: "https://relay.example/v1" },
  { id: "anthropic-messages", label: "Anthropic Messages (/v1/messages)", placeholder: "https://relay.example" },
  { id: "google-generative-ai", label: "Google Generative AI (:generateContent)", placeholder: "https://generativelanguage.googleapis.com/v1beta" },
];

const formOpen = ref(false);
const formMode = ref<"relay" | "openrouter">("relay");
const openrouterKey = ref("");
const showOpenrouterKey = ref(false);
const editingId = ref<string | null>(null);
const idTouched = ref(false);
const showFormKey = ref(false);
const form = ref({ name: "", id: "", api: "openai-completions" as RelayApi, baseUrl: "", keyInput: "" });

const keyEditId = ref<string | null>(null);
const keyDraft = ref("");
const showRowKey = ref(false);

const menuOpenId = ref<string | null>(null);
const expandedId = ref<string | null>(null);

const openrouterStatus = computed(() => providerInfo.value.get("openrouter"));
const openrouterUsed = computed(() => s.value.models.stack.some((r) => providerOf(r) === "openrouter"));
const openrouterVisible = computed(() => {
  const p = openrouterStatus.value;
  return !!p && (p.configured || p.hasStoredKey || openrouterUsed.value);
});
const visibleProviders = computed(() =>
  state.value.providers.filter((p) => p.id !== "openrouter" || openrouterVisible.value),
);

function onWindowClick() {
  if (menuOpenId.value) menuOpenId.value = null;
}
function onWindowKeydown(e: KeyboardEvent) {
  if (e.key === "Escape" && menuOpenId.value) menuOpenId.value = null;
}
onMounted(() => {
  window.addEventListener("click", onWindowClick);
  window.addEventListener("keydown", onWindowKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("click", onWindowClick);
  window.removeEventListener("keydown", onWindowKeydown);
});

function toggleMenu(id: string) {
  menuOpenId.value = menuOpenId.value === id ? null : id;
}

function toggleExpand(id: string) {
  expandedId.value = expandedId.value === id ? null : id;
}

const slugifyId = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/** UPPER_SNAKE_CASE names an env variable in .env; anything else (sk-..., mixed case, etc.) is saved as a secret token in auth.json. */
function isEnvVarInput(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Z][A-Z0-9_]*_[A-Z0-9_]+$/.test(trimmed) || (/^[A-Z][A-Z0-9_]{1,24}$/.test(trimmed) && !/^[A-F0-9]{16,}$/.test(trimmed));
}

const formKeyMode = computed(() => {
  const v = form.value.keyInput.trim();
  if (!v) return "empty";
  return isEnvVarInput(v) ? "env" : "secret";
});

const baseUrlPlaceholder = computed(() => RELAY_API_OPTIONS.find((o) => o.id === form.value.api)?.placeholder ?? "https://relay.example/v1");

function onNameInput(value: string) {
  form.value.name = value;
  if (!editingId.value && !idTouched.value) form.value.id = slugifyId(value);
}

function onIdInput(value: string) {
  idTouched.value = true;
  form.value.id = value;
}

function openAddProvider() {
  editingId.value = null;
  formMode.value = "relay";
  openrouterKey.value = "";
  showOpenrouterKey.value = false;
  idTouched.value = false;
  showFormKey.value = false;
  keyEditId.value = null;
  keyDraft.value = "";
  menuOpenId.value = null;
  form.value = { name: "", id: "", api: "openai-completions", baseUrl: "", keyInput: "" };
  formOpen.value = true;
}

function openEditProvider(id: string) {
  const cfg = s.value.providers.find((p) => p.id === id);
  if (!cfg) return;
  editingId.value = id;
  formMode.value = "relay";
  idTouched.value = true;
  showFormKey.value = false;
  keyEditId.value = null;
  keyDraft.value = "";
  menuOpenId.value = null;
  // Never prefill a secret token; only an env var name from settings.json is shown.
  form.value = { name: cfg.name, id: cfg.id, api: cfg.api, baseUrl: cfg.baseUrl, keyInput: cfg.apiKeyEnv ?? "" };
  formOpen.value = true;
}

function closeForm() {
  formOpen.value = false;
  editingId.value = null;
  form.value.keyInput = "";
  openrouterKey.value = "";
}

function saveOpenRouter() {
  return authAction(async () => {
    const key = openrouterKey.value.trim();
    if (!key) return;
    const saved = await setProviderKey("openrouter", key);
    if (!saved) return;
    closeForm();
    toast("Added OpenRouter", "ok");
  });
}

function openRowKey(id: string) {
  formOpen.value = false;
  menuOpenId.value = null;
  keyEditId.value = id;
  keyDraft.value = "";
  showRowKey.value = false;
}

function closeRowKey() {
  keyEditId.value = null;
  keyDraft.value = "";
}

function saveProvider() {
  return authAction(async () => {
    const id = form.value.id.trim();
    const name = form.value.name.trim();
    const baseUrl = form.value.baseUrl.trim();
    const keyInput = form.value.keyInput.trim();
    const existing = editingId.value ? s.value.providers.find((p) => p.id === editingId.value) : undefined;
    const isEnv = keyInput !== "" && isEnvVarInput(keyInput);
    const rawToken = keyInput !== "" && !isEnv ? keyInput : "";

    const nextEntry: ProviderConfig = {
      ...(existing?.discoverModels !== undefined ? { discoverModels: existing.discoverModels } : {}),
      ...(existing?.models ? { models: existing.models } : {}),
      ...(existing?.compat ? { compat: existing.compat } : {}),
      id,
      name,
      api: form.value.api,
      baseUrl,
      ...(isEnv ? { apiKeyEnv: keyInput } : {}),
    };
    const nextProviders = editingId.value
      ? s.value.providers.map((p) => (p.id === editingId.value ? nextEntry : p))
      : [...s.value.providers, nextEntry];

    const saved = await patchSettings({ providers: nextProviders });
    if (!saved) return;

    if (rawToken) {
      const keySaved = await setProviderKey(id, rawToken);
      if (!keySaved) return;
    }

    // Probe the endpoint immediately on add/save (when running against real providers).
    if (state.value.provider !== "faux") await refreshProviderModels(id);

    const wasEdit = !!editingId.value;
    closeForm();
    toast(`${wasEdit ? "Updated" : "Added"} ${name}`, "ok");
  });
}

function saveRowKey(id: string) {
  return authAction(async () => {
    const key = keyDraft.value.trim();
    if (!key) return;
    const saved = await setProviderKey(id, key);
    if (!saved) return;
    closeRowKey();
    if (state.value.provider !== "faux") await refreshProviderModels(id);
    toast(`API key saved for ${providerName(id)}`, "ok");
  });
}

function removeRowKey(id: string) {
  return authAction(async () => {
    const removed = await deleteProviderKey(id);
    if (!removed) return;
    if (keyEditId.value === id) closeRowKey();
    toast(`Stored key removed for ${providerName(id)}`, "ok");
  });
}

function deleteProvider(id: string) {
  return authAction(async () => {
    if (s.value.models.stack.some((r) => providerOf(r) === id)) {
      toast(`Cannot delete ${providerName(id)} while it is assigned to a model grade.`, "bad");
      return;
    }
    const providers = s.value.providers.filter((p) => p.id !== id);
    const hadStoredKey = providerInfo.value.get(id)?.hasStoredKey;
    if (hadStoredKey) {
      const keyRemoved = await deleteProviderKey(id);
      if (!keyRemoved) return;
    }
    const ok = await patchSettings({ providers });
    if (!ok) return;
    if (editingId.value === id) closeForm();
    if (keyEditId.value === id) closeRowKey();
    toast(`Removed ${providerName(id)}`, "ok");
  });
}

async function runTest(provider: ModelProvider) {
  const result = await testProvider(provider);
  if (!result) return;
  toast(`${result.id}: ${result.ok ? "ok" : result.status}${result.model ? ` (${result.model})` : ""}: ${result.reason}`, result.ok ? "ok" : "bad");
}

function catalog(provider: ModelProvider) {
  return state.value.providers.find((p) => p.id === provider)?.models ?? [];
}

const modelOptionLabel = (provider: ModelProvider, model: { id: string; name: string }) =>
  provider === "openai-codex" ? model.name : model.id;

function modelOptions(row: ModelView) {
  const options = catalog(row.provider);
  return options.some((m) => m.id === row.model) ? options : [{ id: row.model, name: row.model }, ...options];
}

async function setProvider(row: ModelView, select: HTMLSelectElement) {
  const provider = select.value as ModelProvider;
  const defaults = DEFAULT_STACK.filter((m) => providerOf(m) === provider);
  const preferred = defaults.find((m) => m.grade === row.grade) ?? defaults[0];
  const options = catalog(provider);
  const model = provider === "openrouter" ? preferred?.model :
    (options.find((m) => m.id === row.model) ?? options.find((m) => m.id === preferred?.model) ?? options[0])?.id;
  if (!model) {
    select.value = row.provider;
    toast(`${providerName(provider)} has no models yet. Refresh it or declare models in settings.json.`, "bad");
    return;
  }
  delete drafts.value[row.grade];
  const ok = await patchSettings({ models: { stack: stackWith(row.grade, { provider, model }) } });
  if (!ok) select.value = row.provider;
}

const price = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${n % 1 ? n.toFixed(1) : n}`);

function stackWith(grade: Grade, change: Partial<StackModel>): StackModel[] {
  // A new model or non-OpenRouter provider drops the old endpoint pin.
  return s.value.models.stack.map((row) => {
    if (row.grade !== grade) return row;
    const next = { ...row, ...change };
    const nextProvider = change.provider ?? providerOf(row);
    if (nextProvider !== "openrouter" || (change.model && change.model !== row.model)) delete next.openrouterProvider;
    return next;
  });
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
        <div class="card-head">
          <h4>Providers</h4>
          <span class="spacer" />
          <button v-if="!formOpen" class="btn small" :disabled="busy" @click="openAddProvider"><Plus :size="13" /> Add provider</button>
        </div>

        <form v-if="formOpen" class="auth-box provider-form" @submit.prevent="formMode === 'openrouter' ? saveOpenRouter() : saveProvider()">
          <div class="auth-box-head">
            <strong>{{ editingId ? `Edit ${form.name || editingId}` : "Add provider" }}</strong>
            <div v-if="!editingId && !openrouterVisible" class="segmented provider-mode-switch" role="tablist" aria-label="Provider type">
              <button type="button" role="tab" :aria-selected="formMode === 'relay'" :class="{ on: formMode === 'relay' }" @click="formMode = 'relay'">
                Custom API
              </button>
              <button type="button" role="tab" :aria-selected="formMode === 'openrouter'" :class="{ on: formMode === 'openrouter' }" @click="formMode = 'openrouter'">
                OpenRouter
              </button>
            </div>
            <span class="spacer" />
            <button type="button" class="btn small ghost" :disabled="busy" @click="closeForm">Cancel</button>
          </div>

          <div v-if="formMode === 'openrouter'" class="provider-form-grid">
            <label class="provider-field provider-field-wide">
              <span class="faint">OpenRouter API key</span>
              <div class="provider-key-row">
                <input
                  v-model="openrouterKey"
                  class="input mono"
                  :type="showOpenrouterKey ? 'text' : 'password'"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="OpenRouter API key"
                  placeholder="sk-or-..."
                  required
                />
                <button
                  type="button"
                  class="btn small ghost"
                  :aria-label="showOpenrouterKey ? 'Hide key' : 'Show key'"
                  @click="showOpenrouterKey = !showOpenrouterKey"
                >
                  <EyeOff v-if="showOpenrouterKey" :size="13" />
                  <Eye v-else :size="13" />
                </button>
              </div>
              <span class="faint provider-hint">Saved privately for this member (or set <span class="mono">OPENROUTER_API_KEY</span> in .env).</span>
            </label>
          </div>

          <div v-else class="provider-form-grid">
            <label class="provider-field">
              <span class="faint">Name</span>
              <input
                class="input"
                aria-label="Provider name"
                placeholder="Code Key"
                :value="form.name"
                required
                @input="onNameInput(($event.target as HTMLInputElement).value)"
              />
            </label>
            <label class="provider-field">
              <span class="faint">ID</span>
              <input
                class="input mono"
                aria-label="Provider ID"
                placeholder="codekey"
                :value="form.id"
                :disabled="!!editingId"
                required
                @input="onIdInput(($event.target as HTMLInputElement).value)"
              />
            </label>
            <label class="provider-field">
              <span class="faint">Protocol</span>
              <select v-model="form.api" class="select" aria-label="Protocol">
                <option v-for="opt in RELAY_API_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
              </select>
            </label>
            <label class="provider-field">
              <span class="faint">Base URL</span>
              <input
                v-model="form.baseUrl"
                class="input mono"
                aria-label="Base URL"
                :placeholder="baseUrlPlaceholder"
                required
              />
            </label>
            <label class="provider-field provider-field-wide">
              <span class="faint">API key or env variable</span>
              <div class="provider-key-row">
                <input
                  v-model="form.keyInput"
                  class="input mono"
                  :type="formKeyMode === 'secret' && !showFormKey ? 'password' : 'text'"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="API key or env variable"
                  placeholder="sk-... or CODEKEY_API_KEY"
                />
                <button
                  v-if="formKeyMode === 'secret'"
                  type="button"
                  class="btn small ghost"
                  :aria-label="showFormKey ? 'Hide key' : 'Show key'"
                  @click="showFormKey = !showFormKey"
                >
                  <EyeOff v-if="showFormKey" :size="13" />
                  <Eye v-else :size="13" />
                </button>
              </div>
              <span class="faint provider-hint">
                <template v-if="formKeyMode === 'env'">Reads <span class="mono">{{ form.keyInput.trim() }}</span> from .env.</template>
                <template v-else-if="formKeyMode === 'secret'">Saved privately for this member.</template>
                <template v-else-if="editingId && providerInfo.get(editingId)?.hasStoredKey">Leave blank to keep stored key.</template>
                <template v-else>Enter a key for this member or an environment variable name.</template>
              </span>
            </label>
          </div>
          <div class="provider-form-actions">
            <button
              v-if="formMode === 'openrouter'"
              type="submit"
              class="btn small primary"
              :disabled="busy || !openrouterKey.trim()"
            >
              Add OpenRouter
            </button>
            <button
              v-else
              type="submit"
              class="btn small primary"
              :disabled="busy || !form.name.trim() || !form.id.trim() || !form.baseUrl.trim()"
            >
              {{ editingId ? "Save changes" : "Add provider" }}
            </button>
            <button type="button" class="btn small ghost" :disabled="busy" @click="closeForm">Cancel</button>
          </div>
        </form>

        <div class="provider-list">
          <div v-for="p in visibleProviders" :key="p.id" class="provider-item">
            <div class="provider-row">
              <div class="provider-info">
                <div class="provider-title">
                  <span class="provider-name">{{ p.name }}</span>
                  <span v-if="p.status && p.status !== 'ok'" class="chip provider-key-chip" :class="statusClass(p.status)" :title="p.reason">
                    {{ p.status }}
                  </span>
                  <span v-else-if="p.hasStoredKey" class="chip ok provider-key-chip">Key saved</span>
                  <span v-else-if="p.configured" class="chip ok provider-key-chip">Connected</span>
                  <span v-else class="chip provider-key-chip">Disconnected</span>
                  <button
                    v-if="p.models?.length || p.reason"
                    type="button"
                    class="provider-expand-btn"
                    :aria-expanded="expandedId === p.id"
                    @click="toggleExpand(p.id)"
                  >
                    <ChevronDown v-if="expandedId === p.id" :size="12" />
                    <ChevronRight v-else :size="12" />
                    <template v-if="p.models?.length">{{ p.models.length }} model{{ p.models.length === 1 ? "" : "s" }}</template>
                    <template v-else>Details</template>
                  </button>
                </div>
                <div v-if="p.isSubscription && p.configured && p.source" class="faint provider-sub">{{ p.source }}</div>
                <div v-else-if="!p.isSubscription && !p.hasStoredKey && p.keyEnv" class="faint provider-sub mono">{{ p.keyEnv }}</div>
              </div>
              <div class="provider-actions">
                <button
                  v-if="!p.isSubscription"
                  class="btn small"
                  :disabled="busy || state.provider === 'faux'"
                  title="Send a tiny test request"
                  @click="authAction(() => runTest(p.id))"
                >
                  Test
                </button>
                <button
                  v-if="p.isRelay"
                  class="btn small icon-btn"
                  :disabled="busy || state.provider === 'faux'"
                  aria-label="Refresh models"
                  title="Re-probe endpoint and rediscover models"
                  @click="authAction(() => refreshProviderModels(p.id))"
                >
                  <RefreshCw :size="13" />
                </button>
                <div v-if="p.isRelay || p.id === 'openrouter'" class="provider-menu-wrap" @click.stop>
                  <button
                    type="button"
                    class="btn small ghost icon-btn"
                    :disabled="busy"
                    :aria-label="`Actions for ${p.name}`"
                    :aria-expanded="menuOpenId === p.id"
                    @click="toggleMenu(p.id)"
                  >
                    <MoreHorizontal :size="14" />
                  </button>
                  <div v-if="menuOpenId === p.id" class="provider-menu" role="menu">
                    <button type="button" role="menuitem" class="provider-menu-item" @click="openRowKey(p.id)">
                      <KeyRound :size="13" /> {{ p.hasStoredKey ? "Replace key" : "Set key" }}
                    </button>
                    <button v-if="p.hasStoredKey" type="button" role="menuitem" class="provider-menu-item" @click="menuOpenId = null; removeRowKey(p.id)">
                      <Trash2 :size="13" /> Remove key
                    </button>
                    <button v-if="p.isRelay" type="button" role="menuitem" class="provider-menu-item" :aria-label="`Edit ${p.name}`" @click="openEditProvider(p.id)">
                      <Pencil :size="13" /> Edit
                    </button>
                    <button v-if="p.isRelay" type="button" role="menuitem" class="provider-menu-item danger" :aria-label="`Delete ${p.name}`" @click="menuOpenId = null; deleteProvider(p.id)">
                      <Trash2 :size="13" /> Delete
                    </button>
                  </div>
                </div>
                <template v-if="p.isSubscription && p.configured">
                  <button
                    v-if="p.id === 'antigravity'"
                    class="btn small icon-btn"
                    :disabled="busy"
                    aria-label="Refresh models"
                    title="Refresh models"
                    @click="authAction(() => refreshProviderModels(p.id))"
                  >
                    <RefreshCw :size="13" />
                  </button>
                  <button class="btn small ghost" :disabled="busy" @click="authAction(() => logoutProvider(p.id))">Sign out</button>
                </template>
                <template v-else-if="p.isSubscription">
                  <button class="btn small primary" :disabled="busy || pending || state.provider === 'faux'" @click="signIn(p.id, 'browser')">Sign in</button>
                  <button v-if="p.id === 'openai-codex'" class="btn small" :disabled="busy || pending || state.provider === 'faux'" @click="signIn(p.id, 'device_code')">Device code</button>
                </template>
              </div>
            </div>
            <div v-if="expandedId === p.id && (p.models?.length || p.reason)" class="provider-details">
              <div v-if="p.reason" class="faint provider-detail-reason">{{ p.reason }}</div>
              <div v-if="p.models?.length" class="provider-model-chips">
                <span v-for="m in p.models" :key="m.id" class="provider-model-chip mono" :title="m.id">{{ modelOptionLabel(p.id, m) }}</span>
              </div>
            </div>
            <form v-if="keyEditId === p.id" class="auth-box" @submit.prevent="saveRowKey(p.id)">
              <div class="auth-box-head">
                <span>{{ p.hasStoredKey ? `Replace stored key for ${p.name}` : `Save API key for ${p.name}` }}</span>
                <span class="spacer" />
                <button type="button" class="btn small ghost" :disabled="busy" @click="closeRowKey">Cancel</button>
              </div>
              <div class="auth-code-form">
                <input
                  v-model="keyDraft"
                  class="input mono"
                  :type="showRowKey ? 'text' : 'password'"
                  autocomplete="off"
                  spellcheck="false"
                  :aria-label="`New API key for ${p.id}`"
                  placeholder="API key for this member"
                />
                <button type="button" class="btn small ghost" :aria-label="showRowKey ? 'Hide key' : 'Show key'" @click="showRowKey = !showRowKey">
                  <EyeOff v-if="showRowKey" :size="13" />
                  <Eye v-else :size="13" />
                </button>
                <button type="submit" class="btn small primary" :disabled="busy || !keyDraft.trim()">Save key</button>
              </div>
            </form>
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
                <select class="select stack-provider" :value="m.provider" :aria-label="`Provider for ${m.grade}`" @change="setProvider(m, $event.target as HTMLSelectElement)">
                  <option v-for="p in state.providers" :key="p.id" :value="p.id" :disabled="p.status === 'not_chat' && p.id !== m.provider">{{ p.name }}</option>
                </select>
                <input v-if="m.provider === 'openrouter'" class="input mono stack-model-input"
                  :value="drafts[m.grade] ?? m.model" :aria-label="`Model for ${m.grade}`"
                  @input="drafts[m.grade] = ($event.target as HTMLInputElement).value"
                  @keydown.enter="setModel(m.grade)" @blur="setModel(m.grade)" />
                <select v-else class="select stack-model-input" :value="m.model" :aria-label="`Model for ${m.grade}`"
                  @change="setModel(m.grade, ($event.target as HTMLSelectElement).value)">
                  <option v-for="option in modelOptions(m)" :key="option.id" :value="option.id">{{ modelOptionLabel(m.provider, option) }}</option>
                </select>
              </div>
            </div>
            <div class="muted" style="font-size: calc(12.5px * var(--text-scale)); font-variant-numeric: tabular-nums">
              <template v-if="m.available">
                {{ tokens(m.contextWindow) }} context<br />
                <template v-if="isSubscription(m.provider)">{{ providerName(m.provider) }} subscription</template>
                <template v-else>{{ price(m.cost.input) }} in {{ price(m.cost.output) }} out per M<template v-if="m.estimated"> (estimated)</template></template>
                <Eye v-if="m.vision" :size="12" style="margin-left: 6px; vertical-align: -1px" />
              </template>
              <span v-else class="warn">{{ unavailableText(m) }}</span>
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
