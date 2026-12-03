import { computed, ref } from "vue";

/** True while the agent is processing a request. */
export const agentRunActive = ref(false);

/** User preference: block canvas pointer/keyboard edits while the agent runs. */
export const lockCanvasPreferred = ref(true);

/** Per-run user override that releases the lock without cancelling the agent. */
const overrideUnlocked = ref(false);

export const canvasLockActive = computed(
  () => agentRunActive.value && lockCanvasPreferred.value && !overrideUnlocked.value,
);

export function setAgentRunActive(active: boolean): void {
  agentRunActive.value = active;
  if (!active) overrideUnlocked.value = false;
}

export function releaseCanvasLock(): void {
  overrideUnlocked.value = true;
}
