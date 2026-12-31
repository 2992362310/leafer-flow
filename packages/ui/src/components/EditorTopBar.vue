<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import EditorToolbar from "./EditorToolbar.vue";
import type { Editor } from "@leafer-flow/core";
import { useCollapsible, useDraggable } from "../composables/useDraggable";
import { useInjectedPageCommands } from "../context";

const TOOL_BAR_POSITION_KEY = "leafer-flow-tool-bar-position";
const TOOL_BAR_COLLAPSED_KEY = "leafer-flow-tool-bar-collapsed";

const props = defineProps<{
  editor?: Editor;
  selectedTool?: string;
}>();

const { handleTool } = useInjectedPageCommands();
const registryRevision = ref(0);

const { position, startDrag, consumeDrag } = useDraggable({
  initialX: Math.max(16, Math.round(window.innerWidth / 2 - 220)),
  initialY: 48,
  onDragEnd: savePosition,
});
const { isCollapsed, toggleCollapse } = useCollapsible(false);

function refreshRegistry() {
  registryRevision.value++;
}

function savePosition(next: { x: number; y: number }) {
  try {
    localStorage.setItem(TOOL_BAR_POSITION_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("保存工具栏位置失败", error);
  }
}

function persistCollapsed() {
  try {
    localStorage.setItem(TOOL_BAR_COLLAPSED_KEY, isCollapsed.value ? "1" : "0");
  } catch (error) {
    console.warn("保存工具栏折叠状态失败", error);
  }
}

function onToggleCollapse() {
  toggleCollapse();
  persistCollapsed();
}

/** 折叠态胶囊自身可拖拽：拖拽松手后的 click 不应展开，且标记必须消费掉 */
function onCollapsedClick() {
  if (consumeDrag()) return;
  onToggleCollapse();
}

onMounted(() => {
  window.addEventListener("leafer-flow:plugin-market-changed", refreshRegistry);
  try {
    const raw = localStorage.getItem(TOOL_BAR_POSITION_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof saved.x === "number" && typeof saved.y === "number") {
        position.value = { x: saved.x, y: saved.y };
      }
    }
    isCollapsed.value = localStorage.getItem(TOOL_BAR_COLLAPSED_KEY) === "1";
  } catch (error) {
    console.warn("读取工具栏状态失败", error);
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
  <!-- 折叠：小胶囊，可拖动，点击展开 -->
  <button
    v-if="isCollapsed"
    type="button"
    class="btn btn-sm fixed z-20 cursor-move gap-1.5 shadow-lg"
    :style="{ left: `${position.x}px`, top: `${position.y}px` }"
    title="展开工具栏"
    @mousedown="startDrag"
    @click="onCollapsedClick"
  >
    <Icon name="select" class="h-4 w-4" />
    工具栏
  </button>

  <!-- 展开：紧凑横条，左侧拖动手柄，右侧折叠 -->
  <div
    v-else
    class="fixed z-20 flex w-max max-w-[calc(100vw-1.5rem)] items-center gap-1 overflow-visible rounded-xl border border-base-300/65 bg-base-100/95 px-1.5 py-1 shadow-lg backdrop-blur"
    :style="{ left: `${position.x}px`, top: `${position.y}px` }"
    @pointerdown.stop
  >
    <button
      type="button"
      class="btn btn-ghost btn-xs btn-square cursor-move shrink-0 opacity-55 hover:opacity-100"
      title="拖动工具栏"
      aria-label="拖动工具栏"
      @mousedown="startDrag"
    >
      <span class="flex h-3.5 w-2.5 flex-col items-center justify-center gap-[3px]" aria-hidden="true">
        <span class="h-0.5 w-full rounded-full bg-current"></span>
        <span class="h-0.5 w-full rounded-full bg-current"></span>
        <span class="h-0.5 w-full rounded-full bg-current"></span>
      </span>
    </button>

    <EditorToolbar v-model:selected-tool="selectedToolModel" :groups="toolbarGroups" @tool="handleTool" />

    <button
      type="button"
      class="btn btn-ghost btn-xs btn-square shrink-0"
      title="折叠工具栏"
      aria-label="折叠工具栏"
      @click.stop="onToggleCollapse"
    >
      <Icon name="arrow-up" class="h-3 w-3" />
    </button>
  </div>
</template>
