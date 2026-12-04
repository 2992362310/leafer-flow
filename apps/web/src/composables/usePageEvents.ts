import { watch, type Ref } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { DiagramLintUpdatedEventDetail, LintIssue } from "@leafer-flow/builtin-plugins/builtin/plugins/diagram-lint/types";
import type { usePanelDock } from "@leafer-flow/ui/composables";
import type { PageState } from "../views/editor-page/lib/state";

interface UsePageEventsOptions {
  editor: Ref<Editor | undefined>;
  panelDock: ReturnType<typeof usePanelDock>;
  diagramLintIssues: Ref<LintIssue[]>;
  diagramLintGeneratedAt: Ref<number>;
  addCleanup: PageState["addCleanup"];
}

export function usePageEvents(options: UsePageEventsOptions) {
  const boundEvents = new Set<string>();
  let watching = false;

  function bindEvents() {
    if (!watching) {
      watching = true;
      const stop = watch(options.editor, (editor, _previous, onCleanup) => {
        if (!editor) return;
        onCleanup(editor.panels.subscribeRequests((request) => {
          if (request.action === "open") options.panelDock.openPanel(request.id);
          else if (request.action === "close") options.panelDock.closePanel(request.id);
          else options.panelDock.togglePanel(request.id);
        }));
      }, { immediate: true, flush: "sync" });
      options.addCleanup(stop);
    }
    bindLintUpdatedEvent();
  }

  function bindLintUpdatedEvent() {
    const eventName = "leafer-flow:diagram-lint-updated";
    if (boundEvents.has(eventName)) return;
    boundEvents.add(eventName);

    const handleLintUpdated = (event: Event) => {
      const customEvent = event as CustomEvent<DiagramLintUpdatedEventDetail>;
      options.diagramLintIssues.value = customEvent.detail?.issues ?? [];
      options.diagramLintGeneratedAt.value = customEvent.detail?.generatedAt ?? Date.now();
      options.panelDock.openPanel("diagram-lint");
    };

    window.addEventListener(eventName, handleLintUpdated);
    options.addCleanup(() => {
      window.removeEventListener(eventName, handleLintUpdated);
      boundEvents.delete(eventName);
    });
  }

  return {
    bindEvents,
  };
}
