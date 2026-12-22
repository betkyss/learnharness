// Relative times that keep moving: one shared clock ticks every few seconds, so any view that shows "2m ago" or
// "in 19s" re-renders as time passes, not only when its data changes.
import { ago as agoAt, until as untilAt } from "@tsf/shared";
import { ref } from "vue";

const now = ref(Date.now());
setInterval(() => (now.value = Date.now()), 5_000);

/** How long ago, kept current. */
export const ago = (at: number | undefined) => agoAt(at, now.value);
/** How long until, kept current. */
export const until = (at: number | undefined) => untilAt(at, now.value);
