<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import EditorToolbar from "./EditorToolbar.vue";
import PanelFlyoutWrapper from "./PanelFlyoutWrapper.vue";
import FloatingPanelShell from "./FloatingPanelShell.vue";
import type { Editor } from "@leafer-flow/core";
import { useDraggable } from "../composables/useDraggable";
import { usePanelDock, usePanelMode } from "../composables/usePanelDock";
import { useInjectedPageCommands } from "../context";

const TOOL_BAR_POSITION_KEY = "leafer-flow-tool-bar-position";
const TOOL_BAR_WIDTH = 560;

const props = defineProps<{
  editor?: Editor;
  selectedTool?: string;
}>();

const { handleTool } = useInjectedPageCommands();
const { togglePanelDock } = usePanelDock();
const mode = usePanelMode("tool-bar");
const registryRevision = ref(0);
const isCollapsed = ref(false);

const { position, startDrag } = useDraggable({
  initialX: Math.max(16, Math.round((window.innerWidth - TOOL_BAR_WIDTH) / 2)),
  initialY: 48,
  onDragEnd: savePosition,
});

function refreshRegistry() {
  registryRevision.value++;
}

function toggleCollapse() {
  isCollapsed.value = !isCollapsed.value;
}

function savePosition(next: { x: number; y: number }) {
  try {
    localStorage.setItem(TOOL_BAR_POSITION_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("保存工具栏位置失败", error);
  }
}

onMounted(() => {
  window.addEventListener("leafer-flow:plugin-market-changed", refreshRegistry);
  try {
    const raw = localStorage.getItem(TOOL_BAR_POSITION_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { x?: number; y?: number };
    if (typeof saved.x === "number" && typeof saved.y === "number") {
      position.value = { x: saved.x, y: saved.y };
    }
  } catch (error) {
    console.warn("读取工具栏位置失败", error);
  }
});

onUnmounted(() => window.removeEventListener("leafer-flow:plugin-market-changed", refreshRegistry));

const toolbarGroups = computed(() => {
  void registryRevision.value;
  if (!props.editor) return [];
  return props.editor.toolRegistry.getToolbarGroups()
    .map((group) => ({
      ...group,
      items: group.items,
    }))
    .filter((group) => group.items.length > 0);
});
const selectedToolModel = defineModel<string>("selectedTool");
</script>

<template>
  <FloatingPanelShell
    v-if="mode === 'float'"
    title="工具栏"
    icon="select"
    :position="position"
    :width="TOOL_BAR_WIDTH"
    max-height="min(40vh, 16rem)"
    overflow-visible
    @drag-start="startDrag"
  >
    <template #actions>
      <button
        type="button"
        class="btn btn-xs btn-ghost btn-square"
        title="收纳到右侧槽"
        aria-label="收纳工具栏到右侧槽"
        @click.stop="togglePanelDock('tool-bar')"
      >
        <Icon name="arrow-up" class="h-3.5 w-3.5 rotate-90" />
      </button>
      <button
        type="button"
        class="btn btn-xs btn-ghost btn-square"
        :title="isCollapsed ? '展开工具' : '折叠工具'"
        :aria-label="isCollapsed ? '展开工具' : '折叠工具'"
        :aria-expanded="!isCollapsed"
        @click.stop="toggleCollapse()"
      >
        <Icon :name="isCollapsed ? 'arrow-up' : 'arrow-down'" class="h-3 w-3" />
      </button>
    </template>

    <div v-show="!isCollapsed" class="overflow-x-auto px-2 py-1.5" @click.stop>
      <EditorToolbar v-model:selected-tool="selectedToolModel" :groups="toolbarGroups" @tool="handleTool" />
    </div>
  </FloatingPanelShell>

  <PanelFlyoutWrapper v-else-if="mode === 'flyout'" panel-id="tool-bar" title="工具栏" icon="select" :width="TOOL_BAR_WIDTH">
    <div class="overflow-x-auto p-2">
      <EditorToolbar v-model:selected-tool="selectedToolModel" :groups="toolbarGroups" @tool="handleTool" />
    </div>
  </PanelFlyoutWrapper>
</template>
