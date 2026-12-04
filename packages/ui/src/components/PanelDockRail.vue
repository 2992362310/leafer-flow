<script setup lang="ts">
import { ref } from "vue";
import type { PanelId } from "@leafer-flow/core/api/panel";
import { usePanelDock } from "../composables/usePanelDock";
const { availablePanels, isFlyoutOpen, isPanelDocked, getPanelMode, togglePanel, moveDockedPanel } = usePanelDock();
const dragSourceId = ref<PanelId | null>(null);
const dragTargetId = ref<PanelId | null>(null);

function handlePanelToggle(id: PanelId) {
  togglePanel(id);
}

function handleDragStart(id: PanelId, evt: DragEvent) {
  dragSourceId.value = id;
  if (evt.dataTransfer) {
    evt.dataTransfer.effectAllowed = "move";
    evt.dataTransfer.setData("text/plain", id);
  }
}

function handleDragOver(id: PanelId, evt: DragEvent) {
  evt.preventDefault();
  dragTargetId.value = id;
}

function handleDrop(id: PanelId, evt: DragEvent) {
  evt.preventDefault();
  if (!dragSourceId.value) return;
  moveDockedPanel(dragSourceId.value, id);
  dragSourceId.value = null;
  dragTargetId.value = null;
}

function handleDragEnd() {
  dragSourceId.value = null;
  dragTargetId.value = null;
}

/** 面板当前是否可见（浮窗或右侧弹出）。 */
function isVisible(id: PanelId) {
  return getPanelMode(id) !== "hidden";
}
</script>

<template>
  <aside
    class="fixed right-2 top-16 z-40 max-h-[calc(100vh-8rem)] overflow-y-auto rounded-xl border border-base-200 bg-base-100/85 p-1 shadow-lg backdrop-blur-sm">
    <div class="mb-1 px-1 text-center text-[10px] text-base-content/45">面板</div>
    <div class="grid grid-cols-2 gap-1">
      <button v-for="panel in availablePanels" :key="panel.id" class="btn btn-sm btn-square transition-colors" :class="[
        isFlyoutOpen(panel.id) ? 'btn-primary' : 'btn-ghost',
        isVisible(panel.id) ? '' : 'opacity-45',
        dragSourceId === panel.id ? 'opacity-40' : '',
        dragTargetId === panel.id ? 'ring-1 ring-primary/50 bg-primary/10' : '',
      ]" :title="`${isVisible(panel.id) ? '收起' : '打开'}${panel.label}${isPanelDocked(panel.id) ? '（已固定）' : ''}`"
        :draggable="isPanelDocked(panel.id)"
        @dragstart="handleDragStart(panel.id, $event)" @dragover="handleDragOver(panel.id, $event)"
        @drop="handleDrop(panel.id, $event)" @dragend="handleDragEnd" @click.stop="handlePanelToggle(panel.id)">
        <Icon :name="panel.icon" class="h-4 w-4" />
      </button>
    </div>
  </aside>
</template>
