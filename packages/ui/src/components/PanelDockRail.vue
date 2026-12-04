<script setup lang="ts">
import { computed, ref } from "vue";
import type { PanelId } from "@leafer-flow/core/api/panel";
import { usePanelDock } from "../composables/usePanelDock";

const {
  availablePanels,
  dockedPanels,
  isPanelPinned,
  isPanelVisible,
  dockPanel,
  moveDockedPanel,
  togglePanel,
} = usePanelDock();

const dragSourceId = ref<PanelId | null>(null);
const dragTargetId = ref<PanelId | null>(null);

/** 栏外且当前不可见的面板：点一下停靠并直接展开。 */
const closedPanels = computed(() => {
  const docked = new Set(dockedPanels.value.map((panel) => panel.id));
  return availablePanels.value.filter((panel) => !docked.has(panel.id) && !isPanelVisible(panel.id));
});

function handleClick(id: PanelId) {
  if (!dockedPanels.value.some((panel) => panel.id === id)) {
    dockPanel(id, { open: true });
    return;
  }
  togglePanel(id);
}

function handleDragStart(id: PanelId, evt: DragEvent) {
  if (isPanelPinned(id)) {
    evt.preventDefault();
    return;
  }
  dragSourceId.value = id;
  if (evt.dataTransfer) {
    evt.dataTransfer.effectAllowed = "move";
    evt.dataTransfer.setData("text/plain", id);
  }
}

function handleDragOver(id: PanelId, evt: DragEvent) {
  if (isPanelPinned(id) || dragSourceId.value === null) return;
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

function buttonClass(id: PanelId) {
  return [
    "btn btn-sm btn-square transition-colors",
    isPanelVisible(id) ? "btn-primary" : "btn-ghost",
    dragSourceId.value === id ? "opacity-40" : "",
    dragTargetId.value === id ? "ring-1 ring-primary/50 bg-primary/10" : "",
  ];
}

function railTitle(id: PanelId, label: string) {
  if (isPanelPinned(id)) return `${label}（固定在右侧栏）`;
  return `${isPanelVisible(id) ? "收起" : "展开"}${label}`;
}
</script>

<template>
  <aside
    class="fixed right-2 top-16 z-40 max-h-[calc(100vh-8rem)] overflow-y-auto rounded-xl border border-base-200 bg-base-100/85 p-1 shadow-lg backdrop-blur-sm">
    <div class="mb-1 px-1 text-center text-[10px] text-base-content/45">固定</div>
    <div class="grid grid-cols-2 gap-1">
      <button v-for="panel in dockedPanels" :key="panel.id" :class="buttonClass(panel.id)"
        :title="railTitle(panel.id, panel.label)" :draggable="!isPanelPinned(panel.id)"
        @dragstart="handleDragStart(panel.id, $event)" @dragover="handleDragOver(panel.id, $event)"
        @drop="handleDrop(panel.id, $event)" @dragend="handleDragEnd" @click.stop="handleClick(panel.id)">
        <Icon :name="panel.icon" class="h-4 w-4" />
      </button>
    </div>

    <template v-if="closedPanels.length">
      <div class="mt-2 mb-1 px-1 text-center text-[10px] text-base-content/45">未打开</div>
      <div class="grid grid-cols-2 gap-1">
        <button v-for="panel in closedPanels" :key="panel.id" class="btn btn-sm btn-square btn-ghost opacity-45"
          :title="`打开${panel.label}`" @click.stop="handleClick(panel.id)">
          <Icon :name="panel.icon" class="h-4 w-4" />
        </button>
      </div>
    </template>
  </aside>
</template>
