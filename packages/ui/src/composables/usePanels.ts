import { shallowRef, watch, type Ref } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { PanelContribution } from "@leafer-flow/core/api/panel";

export function usePanels(editor: Ref<Editor | undefined>) {
  const panels = shallowRef<PanelContribution[]>([]);
  watch(editor, (current, _previous, onCleanup) => {
    if (!current) {
      panels.value = [];
      return;
    }
    const refresh = () => { panels.value = current.panels.list(); };
    refresh();
    const unsubscribe = current.panels.subscribe(refresh);
    onCleanup(unsubscribe);
  }, { immediate: true, flush: "sync" });
  return panels;
}
