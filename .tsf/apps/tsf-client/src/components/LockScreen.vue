<script setup lang="ts">
// Shown without a session. `just tsf open` signs in for you; otherwise paste the token from `just tsf token`.
import { ref } from "vue";
import { Factory } from "@lucide/vue";
import { login } from "../lib/store";

const token = ref("");
const failed = ref(new URLSearchParams(location.search).get("auth") === "failed");
async function submit() {
  failed.value = !(await login(token.value.trim()));
}
</script>

<template>
  <div class="lock">
    <div class="lock-card">
      <span class="brand-mark" style="width: 52px; height: 52px"><Factory :size="26" /></span>
      <h1>Tiny Software Factory</h1>
      <p>Open the factory with <code>just tsf open</code>, or paste its token from <code>just tsf token</code>.</p>
      <form @submit.prevent="submit">
        <input v-model="token" class="input mono" type="password" placeholder="tsf_..." aria-label="Token" autofocus />
        <button class="btn primary" :disabled="!token.trim()">Open</button>
      </form>
      <p v-if="failed" class="bad">That token does not match this factory.</p>
    </div>
  </div>
</template>
