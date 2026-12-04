<script setup lang="ts">
import { ref } from "vue";
import type { Editor } from "@leafer-flow/core";
import { PanelShell } from "@leafer-flow/ui/components";

type LayoutScope = "selection" | "global";
type LayoutDirection = "auto" | "TB" | "LR" | "BT" | "RL";

const props = defineProps<{
  editor?: Editor;
}>();

const scope = ref<LayoutScope>("selection");
const initialPosition = { x: Math.max(window.innerWidth - 320, 24), y: 140 };
const direction = ref<LayoutDirection>("auto");
const notice = ref("");

const scopeOptions: { value: LayoutScope; label: string }[] = [
  { value: "selection", label: "选区" },
  { value: "global", label: "全图" },
];

const directionOptions: { value: LayoutDirection; label: string }[] = [
  { value: "auto", label: "智能" },
  { value: "TB", label: "↓ 上下" },
  { value: "LR", label: "→ 左右" },
  { value: "BT", label: "↑ 下上" },
  { value: "RL", label: "← 右左" },
];

function commandFor(nextScope: LayoutScope, nextDirection: LayoutDirection) {
  if (nextScope === "selection") {
    if (nextDirection === "auto") return "autoLayoutSelection";
    return `autoLayoutSelection${nextDirection}`;
  }
  if (nextDirection === "auto") return "autoLayoutGlobal";
  return `autoLayoutGlobal${nextDirection}`;
}

async function apply(nextDirection: LayoutDirection) {
  direction.value = nextDirection;
  if (!props.editor) {
    notice.value = "编辑器未就绪";
    return;
  }
  const result = await props.editor.commands.execute(commandFor(scope.value, nextDirection));
  notice.value = result?.message || (result?.success ? "布局完成" : "布局失败");
}
</script>

<template>
  <PanelShell panel-id="auto-layout-panel" title="智能布局" icon="auto-layout" :width="288" :float-width="288"
    :max-height="'min(60vh, 24rem)'" :panel-width="288" :panel-height="280"
    :initial-position="initialPosition">
    <div class="space-y-4 p-3">
      <div>
        <div class="mb-2 text-xs font-medium">范围</div>
        <div class="join w-full">
          <button v-for="option in scopeOptions" :key="option.value" class="btn btn-sm join-item flex-1"
            :class="{ 'btn-primary': scope === option.value }" @click="scope = option.value">
            {{ option.label }}
          </button>
        </div>
      </div>

      <div>
        <div class="mb-2 text-xs font-medium">方向（点选即应用）</div>
        <div class="flex flex-wrap gap-1.5">
          <button v-for="option in directionOptions" :key="option.value" class="btn btn-sm"
            :class="direction === option.value ? 'btn-primary' : 'btn-ghost bg-base-200/45'"
            @click="apply(option.value)">
            {{ option.label }}
          </button>
        </div>
      </div>

      <div v-if="notice" class="text-[11px] text-base-content/60">{{ notice }}</div>
    </div>
  </PanelShell>
</template>
