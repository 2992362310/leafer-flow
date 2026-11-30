import { computed, ref } from "vue";
import { APP_RELEASE } from "../release-notes";

const STORAGE_KEY = "leafer-flow.app-update.dismissed";

function readDismissedId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function useAppUpdateNotice() {
  const dismissedId = ref(readDismissedId());
  const visible = computed(() => dismissedId.value !== APP_RELEASE.id);

  function dismiss() {
    dismissedId.value = APP_RELEASE.id;
    try {
      localStorage.setItem(STORAGE_KEY, APP_RELEASE.id);
    } catch {
      // Ignore quota / private-mode failures; banner just won't persist.
    }
  }

  return {
    release: APP_RELEASE,
    visible,
    dismiss,
  };
}
