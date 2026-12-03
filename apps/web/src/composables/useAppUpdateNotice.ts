import { computed, onUnmounted, ref } from "vue";
import { APP_RELEASE } from "../release-notes";

const NOTICE_STORAGE_KEY = "leafer-flow.app-update.dismissed";
const INITIAL_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

// eslint-disable-next-line no-underscore-dangle -- Vite define globals use double underscores by convention.
declare const __APP_BUILD_ID__: string;

/** Injected at build time; empty/absent means detection is not available. */
const currentBuildId: string =
  typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "";

function readDismissedId(): string | null {
  try {
    return localStorage.getItem(NOTICE_STORAGE_KEY);
  } catch {
    return null;
  }
}

async function fetchRemoteBuildId(): Promise<string | null> {
  try {
    const base = import.meta.env.BASE_URL.endsWith("/")
      ? import.meta.env.BASE_URL
      : `${import.meta.env.BASE_URL}/`;
    const url = `${base}version.json?t=${Date.now()}`;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const id = (data as { id?: unknown }).id;
    return typeof id === "string" ? id : null;
  } catch {
    // Offline or older deploys without version.json simply mean "no signal".
    return null;
  }
}

export function useAppUpdateNotice() {
  const dismissedId = ref(readDismissedId());
  const updateAvailable = ref(false);
  const updateDismissed = ref(false);

  const releaseVisible = computed(() => dismissedId.value !== APP_RELEASE.id);
  const visible = computed(() => releaseVisible.value || updateAvailable.value);

  function dismiss() {
    dismissedId.value = APP_RELEASE.id;
    try {
      localStorage.setItem(NOTICE_STORAGE_KEY, APP_RELEASE.id);
    } catch {
      // Ignore quota / private-mode failures; banner just won't persist.
    }
  }

  /** Hide the refresh hint for this session only; next visit re-checks. */
  function postponeUpdate() {
    updateDismissed.value = true;
  }

  function reload() {
    window.location.reload();
  }

  let checkTimer: number | undefined;
  let delayTimer: number | undefined;
  let stopped = false;

  async function checkForRemoteUpdate(): Promise<void> {
    if (stopped || updateAvailable.value) return;
    const remote = await fetchRemoteBuildId();
    if (remote && currentBuildId && remote !== currentBuildId) {
      updateAvailable.value = true;
    }
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") void checkForRemoteUpdate();
  }

  function startPolling(): void {
    if (import.meta.env.DEV || !currentBuildId || typeof window === "undefined") return;
    delayTimer = window.setTimeout(() => void checkForRemoteUpdate(), INITIAL_CHECK_DELAY_MS);
    checkTimer = window.setInterval(() => void checkForRemoteUpdate(), CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  startPolling();

  onUnmounted(() => {
    stopped = true;
    if (checkTimer !== undefined) window.clearInterval(checkTimer);
    if (delayTimer !== undefined) window.clearTimeout(delayTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });

  return {
    release: APP_RELEASE,
    currentBuildId,
    releaseVisible,
    updateAvailable,
    updateDismissed,
    visible,
    dismiss,
    postponeUpdate,
    reload,
  };
}
