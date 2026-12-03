<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { TOOL_NAME } from "@leafer-flow/core/constants";
import { getShortcutConfig, SHORTCUT_CONFIG_CHANGED_EVENT } from "@leafer-flow/core/core/shortcut-config";
import type { ToolToolbarGroup, ToolToolbarItem } from "@leafer-flow/core/api/tool";
import { usePanelDock } from "../composables/usePanelDock";

const props = defineProps<{
  groups?: ToolToolbarGroup[];
  selectedTool?: string;
}>();

const emit = defineEmits<{
  tool: [evt: { command: string; pre: string }];
  "update:selectedTool": [tool: string];
}>();

const SHAPE_LIBRARY_PANEL_ID = "shape-library";
/** Group ids rendered in the shape library panel instead of the toolbar. */
const LIBRARY_TOOLBAR_GROUP_IDS = new Set(["shapes", "flow", "bpmn", "architecture"]);

const panelDock = usePanelDock();
const shapeLibraryDocked = computed(() => panelDock.isPanelDocked(SHAPE_LIBRARY_PANEL_ID));
const shapeLibraryVisible = computed(() =>
  shapeLibraryDocked.value
    ? panelDock.isFlyoutOpen(SHAPE_LIBRARY_PANEL_ID)
    : !panelDock.isFloatHidden(SHAPE_LIBRARY_PANEL_ID),
);

function toggleShapeLibrary() {
  // Respect the user's dock/float choice: never silently move the panel
  // between modes, just toggle visibility in whichever mode it is in.
  if (shapeLibraryDocked.value) {
    panelDock.toggleFlyout(SHAPE_LIBRARY_PANEL_ID);
  } else {
    panelDock.setFloatHidden(SHAPE_LIBRARY_PANEL_ID, !panelDock.isFloatHidden(SHAPE_LIBRARY_PANEL_ID));
  }
}

const currentTool = computed(() => props.selectedTool ?? TOOL_NAME.SELECT);
const shortcutConfig = getShortcutConfig();
const shortcutRevision = ref(0);

function refreshShortcuts() {
  shortcutRevision.value++;
}

onMounted(() => window.addEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));
onUnmounted(() => window.removeEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));

interface ToolItem {
  tool: string;
  icon: ToolToolbarItem["icon"];
  tip: string;
  shortcut?: string;
}

const selectTool = computed<ToolItem>(() => {
  const shortcut = getToolShortcut(TOOL_NAME.SELECT);
  return {
    tool: TOOL_NAME.SELECT,
    icon: "select",
    tip: shortcut ? `选择 (${shortcut})` : "选择",
    shortcut,
  };
});

const viewTools = computed(() => {
  const viewGroup = (props.groups ?? []).find((group) => group.id === "view");
  return viewGroup ? toToolItems(viewGroup.items) : [];
});

/** Keep connector as a first-class primary tool, not buried in shape groups. */
const connectorTool = computed(() => {
  for (const group of props.groups ?? []) {
    const item = group.items.find((entry) => entry.tool === TOOL_NAME.DRAW_ARROW);
    if (item) return toToolItems([item])[0];
  }
  return undefined;
});

const visibleGroups = computed(() =>
  (props.groups ?? [])
    .filter((group) => group.id !== "view" && !LIBRARY_TOOLBAR_GROUP_IDS.has(group.id))
    .map((group) => ({
      ...group,
      items: toToolItems(group.items.filter((item) => item.tool !== TOOL_NAME.DRAW_ARROW)),
    }))
    .filter((group) => group.items.length > 0),
);

function toToolItems(items: ToolToolbarItem[]): ToolItem[] {
  return items.map((item) => ({
    tool: item.tool,
    icon: item.icon,
    tip: getToolTip(item),
    shortcut: getToolShortcut(item.tool),
  }));
}

function getToolShortcut(tool: string) {
  void shortcutRevision.value;
  return shortcutConfig.getByAction(tool)?.toUpperCase();
}

function getToolTip(item: ToolToolbarItem) {
  const shortcut = getToolShortcut(item.tool);
  return shortcut ? `${item.tip} (${shortcut})` : item.tip;
}

function handleClick(tool: string) {
  emit("tool", {
    command: tool,
    pre: currentTool.value,
  });
  changeTool(tool);
}

/** Connector: click again while active re-opens/focuses the connector panel without tool churn. */
function handleConnectorClick() {
  if (!connectorTool.value) return;
  emit("tool", {
    command: TOOL_NAME.DRAW_ARROW,
    pre: currentTool.value,
  });
  if (currentTool.value !== TOOL_NAME.DRAW_ARROW) {
    changeTool(TOOL_NAME.DRAW_ARROW);
  }
}

function changeTool(tool: string) {
  emit("update:selectedTool", tool);
}

function shouldCollapseGroup(items: ToolItem[]) {
  return items.length > 4;
}

function getGroupIcon(items: ToolItem[]) {
  const activeItem = items.find((item) => item.tool === currentTool.value);
  return activeItem?.icon ?? items[0]?.icon;
}

function isGroupActive(items: ToolItem[]) {
  return items.some((item) => item.tool === currentTool.value);
}

function getGroupButtonClass(items: ToolItem[]) {
  return [
    "btn",
    "btn-sm",
    "join-item",
    "relative",
    "h-9",
    "w-9",
    "px-0",
    { "btn-active": isGroupActive(items) },
  ];
}

function getButtonClass(tool: string) {
  return [
    "btn",
    "btn-sm",
    "join-item",
    "relative",
    "h-9",
    "w-9",
    "px-0",
    { "btn-active": currentTool.value === tool },
  ];
}

defineExpose({
  selectedTool: currentTool,
  changeTool,
});
</script>

<template>
  <div class="join">
    <div class="tooltip tooltip-bottom" :data-tip="selectTool.tip">
      <button @click.prevent="handleClick(selectTool.tool)" :class="getButtonClass(selectTool.tool)">
        <Icon :name="selectTool.icon" class="h-5 w-5" />
        <span class="absolute bottom-0.5 right-1 text-[9px] opacity-60 font-mono">
          {{ selectTool.shortcut }}
        </span>
      </button>
    </div>

    <div v-for="item in viewTools" :key="item.tool" class="tooltip tooltip-bottom" :data-tip="item.tip">
      <button @click.prevent="handleClick(item.tool)" :class="getButtonClass(item.tool)">
        <Icon :name="item.icon" class="h-5 w-5" />
        <span v-if="item.shortcut" class="absolute bottom-0.5 right-1 text-[9px] opacity-60 font-mono">{{
          item.shortcut }}</span>
      </button>
    </div>

    <template v-if="connectorTool">
      <span class="divider divider-horizontal mx-0 my-1"></span>
      <div class="tooltip tooltip-bottom" :data-tip="connectorTool.tip">
        <button
          @click.prevent="handleConnectorClick"
          :class="getButtonClass(connectorTool.tool)"
          aria-label="连接线工具，打开连线中心"
        >
          <Icon :name="connectorTool.icon" class="h-5 w-5" />
          <span v-if="connectorTool.shortcut" class="absolute bottom-0.5 right-1 text-[9px] opacity-60 font-mono">{{
            connectorTool.shortcut }}</span>
        </button>
      </div>
    </template>

    <span class="divider divider-horizontal mx-0 my-1"></span>
    <div class="tooltip tooltip-bottom" data-tip="图形库（全部图形，可搜索/拖拽创建）">
      <button
        @click.prevent="toggleShapeLibrary"
        :class="['btn', 'btn-sm', 'join-item', 'relative', 'h-9', 'w-9', 'px-0', { 'btn-active': shapeLibraryVisible }]"
        aria-label="打开图形库面板"
      >
        <Icon name="shapes" class="h-5 w-5" />
      </button>
    </div>

    <template v-for="group in visibleGroups" :key="group.id">
      <template v-if="group.items.length > 0">
        <span class="divider divider-horizontal mx-0 my-1"></span>

        <template v-if="!shouldCollapseGroup(group.items)">
          <div v-for="item in group.items" :key="item.tool" class="tooltip tooltip-bottom" :data-tip="item.tip">
            <button @click.prevent="handleClick(item.tool)" :class="getButtonClass(item.tool)">
              <Icon :name="item.icon" class="h-5 w-5" />
              <span v-if="item.shortcut" class="absolute bottom-0.5 right-1 text-[9px] opacity-60 font-mono">{{
                item.shortcut }}</span>
            </button>
          </div>
        </template>

        <div v-else class="dropdown dropdown-bottom">
          <div class="tooltip tooltip-bottom" :data-tip="group.title">
            <button tabindex="0" role="button" :class="getGroupButtonClass(group.items)">
              <Icon v-if="getGroupIcon(group.items)" :name="getGroupIcon(group.items)!" class="h-5 w-5" />
            </button>
          </div>
          <ul tabindex="0"
            class="dropdown-content menu bg-base-100 rounded-box z-20 w-48 p-2 shadow border border-base-200 max-h-[70vh] overflow-y-auto">
            <li v-for="item in group.items" :key="item.tool">
              <button @click.prevent="handleClick(item.tool)" class="text-xs">
                <Icon :name="item.icon" class="h-4 w-4" />
                {{ item.tip }}
              </button>
            </li>
          </ul>
        </div>
      </template>
    </template>
  </div>
</template>
