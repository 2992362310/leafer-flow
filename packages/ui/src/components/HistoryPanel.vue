<script setup lang="ts">
import { ref, watch, onUnmounted } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { HistoryEntry } from "@leafer-flow/core/core/history";
import { usePanelController } from "../composables/usePanelController";
import PanelShell from "./PanelShell.vue";

const props = defineProps<{
  editor: Editor;
}>();

const entries = ref<HistoryEntry[]>([]);
const currentIndex = ref(0);
const panel = usePanelController("history-panel");
const initialPosition = {
  x: Math.max(window.innerWidth / 2 - 144, 8),
  y: Math.max(window.innerHeight - 360, 24),
};

function refresh() {
  const history = props.editor.history;
  entries.value = history.getEntries();
  currentIndex.value = history.undoCount - 1;
}

// 事件驱动：历史管理器在新建快照/撤销/重做/跳转时通知，无需轮询
let unsubscribe: (() => void) | undefined;

watch(
  () => panel.mode.value,
  (mode) => {
    unsubscribe?.();
    unsubscribe = undefined;
    if (mode === "hidden") return;
    refresh();
    unsubscribe = props.editor.history.subscribe(refresh);
  },
  { immediate: true },
);

onUnmounted(() => unsubscribe?.());

function jumpTo(index: number) {
  const history = props.editor.history;
  if (history.jumpTo(index)) {
    refresh();
    // 触发画布更新
    props.editor.app.emit("render");
  }
}
</script>

<template>
  <PanelShell panel-id="history-panel" title="撤销历史" icon="history" :width="288" :float-width="288"
    :max-height="'min(60vh, 24rem)'" :panel-width="288" :panel-height="320"
    :initial-position="initialPosition">
    <div class="max-h-80 space-y-0.5 overflow-y-auto p-1">
      <div v-for="entry in entries" :key="entry.index"
        class="flex items-center gap-2 px-2 py-1 rounded text-xs cursor-pointer hover:bg-base-200" :class="{
          'bg-primary/10 font-medium': entry.index === currentIndex,
          'opacity-50': entry.index > currentIndex,
        }" @click="jumpTo(entry.index)">
        <span class="w-5 text-right text-[10px] opacity-60">{{ entry.index + 1 }}</span>
        <span class="flex-1 truncate">{{ entry.label }}</span>
        <span v-if="entry.index === currentIndex" class="badge badge-xs badge-primary">当前</span>
        <span v-else-if="entry.index > currentIndex" class="badge badge-xs badge-ghost">重做</span>
      </div>

      <div v-if="entries.length === 0" class="py-4 text-center text-xs opacity-50">暂无历史记录</div>
    </div>
  </PanelShell>
</template>
