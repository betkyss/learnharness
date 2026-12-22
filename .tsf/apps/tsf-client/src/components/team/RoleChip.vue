<script setup lang="ts">
// A member's role chip in its own accent: who sent a message, who is in a conversation. The engineer's is plain.
import { computed } from "vue";
import { accentOf, roleOf } from "../../lib/store";

const props = defineProps<{ id: string }>();
const accent = computed(() => accentOf(props.id));
</script>

<template>
  <span class="chip role-chip" :class="{ engineer: !accent }" :style="accent ? { '--chip': accent } : {}">{{ roleOf(id) }}</span>
</template>
