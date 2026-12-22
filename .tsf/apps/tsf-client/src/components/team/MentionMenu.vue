<script setup lang="ts">
// The @ picker above a message box: the team's members in their accents, and @all.
import type { MentionOption } from "../../lib/mentions";

defineProps<{ options: MentionOption[]; index: number }>();
const emit = defineEmits<{ pick: [option: MentionOption] }>();
</script>

<template>
  <div class="mention-menu" role="listbox" aria-label="Mention a member">
    <button
      v-for="(o, i) in options"
      :key="o.id"
      class="mention-option"
      :class="{ on: i === index }"
      role="option"
      :aria-selected="i === index"
      @mousedown.prevent="emit('pick', o)"
    >
      <span class="mention-dot" :style="o.accent ? { background: o.accent } : {}" />
      <span class="mention-label">{{ o.label }}</span>
      <span class="mention-detail">{{ o.detail }}</span>
    </button>
  </div>
</template>
