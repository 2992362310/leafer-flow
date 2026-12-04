import { ref } from "vue";
import type { Editor } from "@leafer-flow/core";
import { getZoomPercent } from "@leafer-flow/core";
import { TOOL_NAME } from "@leafer-flow/core/constants";
import type { LintIssue } from "@leafer-flow/builtin-plugins/builtin/plugins/diagram-lint/types";
import type { SelectionMarqueeState } from "@leafer-flow/ui/composables";

export function usePageState() {
  const zoomPercent = ref(100);
  const activeTool = ref<string>(TOOL_NAME.SELECT);


  const diagramLintIssues = ref<LintIssue[]>([]);
  const diagramLintGeneratedAt = ref<number>(Date.now());
  const marquee = ref<SelectionMarqueeState>({ active: false, x: 0, y: 0, width: 0, height: 0 });

  const cleanupCallbacks: Array<() => void> = [];


  function refreshEditorStats(currentEditor: Editor) {
    zoomPercent.value = getZoomPercent(currentEditor);
  }

  function addCleanup(cleanup: () => void) {
    cleanupCallbacks.push(cleanup);
  }

  function cleanupAll() {
    cleanupCallbacks.splice(0).forEach((cleanup) => cleanup());
  }

  return {
    zoomPercent,
    activeTool,
    diagramLintIssues,
    diagramLintGeneratedAt,
    marquee,
    refreshEditorStats,
    addCleanup,
    cleanupAll,
  };
}

export type PageState = ReturnType<typeof usePageState>;
