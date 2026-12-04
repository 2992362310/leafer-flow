<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { Editor } from "@leafer-flow/core";
import {
  hasCopiedStyle,
  clearCopiedStyle,
  FORMAT_BRUSH_CHANGED_EVENT,
} from "@leafer-flow/core/action/do-format-painter";
import { TOOL_NAME } from "@leafer-flow/core/constants";
import PanelShell from "./PanelShell.vue";

const props = defineProps<{
  editor?: Editor;
  selectedTool?: string | null;
  toolLabels?: Record<string, string>;
}>();

const formatBrushReady = ref(false);

watch(
  () => props.editor,
  (editor) => {
    formatBrushReady.value = Boolean(editor && hasCopiedStyle(editor));
  },
  { immediate: true },
);

function cancelFormatBrush() {
  if (!props.editor) return;
  clearCopiedStyle(props.editor);
  formatBrushReady.value = false;
}

function handleEscape(e: KeyboardEvent) {
  if (e.key === "Escape" && formatBrushReady.value) cancelFormatBrush();
}

function refreshFormatBrush() {
  formatBrushReady.value = Boolean(props.editor && hasCopiedStyle(props.editor));
}

onMounted(() => {
  window.addEventListener("keydown", handleEscape);
  window.addEventListener(FORMAT_BRUSH_CHANGED_EVENT, refreshFormatBrush);
});
onUnmounted(() => {
  window.removeEventListener("keydown", handleEscape);
  window.removeEventListener(FORMAT_BRUSH_CHANGED_EVENT, refreshFormatBrush);
});

const initialPosition = { x: 32, y: Math.max(window.innerHeight - 180, 24) };

const currentToolName = computed(() => {
  if (!props.selectedTool) return "无";
  return props.toolLabels?.[props.selectedTool] ?? props.selectedTool;
});

const isSelectMode = computed(() => !props.selectedTool || props.selectedTool === TOOL_NAME.SELECT);
const isDrawingMode = computed(() => {
  const tool = props.selectedTool;
  return Boolean(tool && ![TOOL_NAME.SELECT, TOOL_NAME.PAN, TOOL_NAME.ZOOM].includes(tool as never));
});
const isPanMode = computed(() => props.selectedTool === TOOL_NAME.PAN);
const isZoomMode = computed(() => props.selectedTool === TOOL_NAME.ZOOM);
const toolStatus = computed(() => {
  if (isSelectMode.value) return "选择模式：点击元素可选中并编辑";
  if (isPanMode.value) return "自由移动：拖拽画布平移视图（空格也可临时平移）";
  if (isZoomMode.value) return "鼠标缩放：滚轮直接缩放视图（中键可平移）";
  return "绘制模式：点击或拖拽画布创建元素";
});
const statusClass = computed(() => (isSelectMode.value ? "alert-success" : "alert-info"));
</script>

<template>
  <PanelShell panel-id="status-bar" title="状态信息" icon="info" :width="256" :float-width="256"
    :max-height="'min(40vh, 20rem)'" :panel-width="256" :panel-height="320"
    :initial-position="initialPosition" collapsible :collapsed-width="160">
    <div class="space-y-2 p-3 pt-2 text-xs" @click.stop>
      <div v-if="formatBrushReady">
        <button class="badge badge-primary text-xs" title="格式刷已就绪，点击或按 Esc 取消" @click="cancelFormatBrush">
          格式刷已就绪 · Esc 取消
        </button>
      </div>

      <div v-if="isDrawingMode" class="alert alert-warning py-2 px-3 text-xs">
        <Icon name="warning" class="h-4 w-4 shrink-0 stroke-current" />
        <span>正在绘制 {{ currentToolName }}（ESC 或右键取消）</span>
      </div>

      <div class="alert py-2 px-3 text-xs" :class="statusClass">
        <Icon v-if="isSelectMode" name="select" class="h-4 w-4 shrink-0 stroke-current" />
        <Icon v-else-if="isPanMode" name="pan" class="h-4 w-4 shrink-0 stroke-current" />
        <Icon v-else-if="isZoomMode" name="zoom" class="h-4 w-4 shrink-0 stroke-current" />
        <Icon v-else name="draw_circle" class="h-4 w-4 shrink-0 stroke-current" />
        <span>{{ toolStatus }}</span>
      </div>
    </div>
  </PanelShell>
</template>
