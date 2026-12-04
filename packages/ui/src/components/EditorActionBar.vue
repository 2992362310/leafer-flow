<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import EditorActionBarContent from "./EditorActionBarContent.vue";
import type { Editor } from "@leafer-flow/core";
import type { ActionButtonGroupContribution, ActionButtonSurface } from "@leafer-flow/core/api/action-button";
import type { PanelId } from "@leafer-flow/core/api/panel";
import { usePanelDock } from "../composables/usePanelDock";
import { useInjectedPageCommands } from "../context";

const SECTION_DEFS: Array<{ id: ActionButtonSurface; label: string }> = [
  { id: "file", label: "文件" },
  { id: "edit", label: "编辑" },
  { id: "arrange", label: "排版" },
  { id: "panel", label: "面板" },
];

const props = defineProps<{
  editor?: Editor;
}>();

const emit = defineEmits<{
  openPluginMarket: [];
  openTemplateMarket: [];
}>();

const { handleAction } = useInjectedPageCommands();
const panelDock = usePanelDock();

const initialPosition = { x: Math.max(16, window.innerWidth - 368), y: 72 };

const actionButtonGroups = computed(() => props.editor?.actionButtons.list() ?? []);

const sections = computed(() =>
  SECTION_DEFS.map((def) => ({
    ...def,
    groups: actionButtonGroups.value.filter(
      (group) => (group.surface ?? "edit") === def.id,
    ) as ActionButtonGroupContribution[],
  })).filter((section) => section.groups.length > 0),
);

/** Panels that are float-open, flyout-open, or docked to the rail. */
const activePanelIds = computed(() => {
  const ids = new Set<string>();
  for (const group of actionButtonGroups.value) {
    for (const item of group.items) {
      const panelId = item.panelId as PanelId | undefined;
      if (!panelId) continue;
      if (panelDock.getPanelMode(panelId) !== "hidden") ids.add(panelId);
    }
  }
  return ids;
});
</script>

<template>
  <PanelShell panel-id="action-bar" title="操作工具" icon="toolbar" :width="320" :float-width="320"
    :max-height="'min(68vh, 38rem)'" :panel-width="320" :panel-height="480"
    :initial-position="initialPosition" collapsible :collapsed-width="140">
    <div class="p-3">
      <EditorActionBarContent :sections="sections" :active-panel-ids="activePanelIds" @action="handleAction"
        @open-plugin-market="emit('openPluginMarket')" @open-template-market="emit('openTemplateMarket')" />
    </div>
  </PanelShell>
</template>
