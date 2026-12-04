<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import EditorActionBarContent from "./EditorActionBarContent.vue";
import type { Editor } from "@leafer-flow/core";
import type {
  ActionButtonGroupContribution,
  ActionButtonItemContribution,
  ActionButtonSurface,
} from "@leafer-flow/core/api/action-button";
import type { PanelId } from "@leafer-flow/core/api/panel";
import { ACTION_BAR_PANEL_ID, PANEL_COMMAND_PREFIX, usePanelDock } from "../composables/usePanelDock";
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

const initialPosition = { x: Math.max(16, window.innerWidth - 368), y: 120 };

const actionButtonGroups = computed(() => props.editor?.actionButtons.list() ?? []);

/**
 * 面板入口清单：从面板注册表派生，插件面板也会自动出现。
 * 这样"所有面板都能在操作工具里找到"不依赖逐个手写按钮。
 */
const panelDirectoryGroup = computed<ActionButtonGroupContribution>(() => ({
  id: "panel-directory",
  label: "全部面板",
  icon: "settings",
  kind: "button",
  surface: "panel",
  order: 1000,
  items: panelDock.availablePanels.value
    .filter((panel) => panel.id !== ACTION_BAR_PANEL_ID)
    .map((panel, index): ActionButtonItemContribution => ({
      id: `panel-entry-${panel.id}`,
      label: panel.label,
      command: `${PANEL_COMMAND_PREFIX}${panel.id}`,
      icon: panel.icon as ActionButtonItemContribution["icon"],
      panelId: panel.id,
      order: index,
    })),
}));

const sections = computed(() =>
  SECTION_DEFS.map((def) => {
    const groups = actionButtonGroups.value.filter(
      (group) => (group.surface ?? "edit") === def.id,
    ) as ActionButtonGroupContribution[];
    // 「面板」页签追加注册表派生的清单，去重后再展示。
    if (def.id === "panel" && panelDirectoryGroup.value.items.length > 0) {
      groups.push(panelDirectoryGroup.value);
    }
    return { ...def, groups };
  }).filter((section) => section.groups.length > 0),
);

/** 当前可见或已停靠的面板，用于按钮高亮。 */
const activePanelIds = computed(() => {
  const ids = new Set<string>();
  const visit = (panelId: PanelId | undefined) => {
    if (!panelId) return;
    if (panelDock.isPanelVisible(panelId) || panelDock.isPanelDocked(panelId)) ids.add(panelId);
  };
  for (const group of actionButtonGroups.value) {
    for (const item of group.items) visit(item.panelId as PanelId | undefined);
  }
  for (const panel of panelDock.availablePanels.value) visit(panel.id);
  return ids;
});

/** 注册表派生的入口直接切换面板；其余走命令链路。 */
function handleItem(action: string) {
  if (action.startsWith(PANEL_COMMAND_PREFIX)) {
    panelDock.togglePanel(action.slice(PANEL_COMMAND_PREFIX.length));
    return;
  }
  void handleAction(action);
}
</script>

<template>
  <PanelShell :panel-id="ACTION_BAR_PANEL_ID" title="操作工具" icon="toolbar" :width="320" :float-width="320"
    :max-height="'min(68vh, 38rem)'" :panel-width="320" :panel-height="480"
    :initial-position="initialPosition" collapsible :collapsed-width="140">
    <div class="p-3">
      <EditorActionBarContent :sections="sections" :active-panel-ids="activePanelIds" @action="handleItem"
        @open-plugin-market="emit('openPluginMarket')" @open-template-market="emit('openTemplateMarket')" />
    </div>
  </PanelShell>
</template>
