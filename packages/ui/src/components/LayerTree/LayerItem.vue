<script setup lang="ts">
import { computed, inject, ref } from "vue";
import type { IUI } from "@leafer-ui/interface";

// 定义 Props
const props = defineProps<{
  node: IUI; // Leafer UI Element
  depth: number;
  selectedIds: number[];
  treeVersion: number; // 添加版本号以强制刷新
  filter?: string; // 搜索过滤（小写）
}>();

interface LayerContext {
  moveLayer: (dragId: number, dropId: number, dropPosition: "top" | "bottom" | "inside") => void;
  renameNode?: (node: IUI, name: string) => void;
  removeNode?: (node: IUI) => void;
}

const { moveLayer, renameNode, removeNode } = inject("layerContext") as LayerContext;

// 折叠状态（搜索过滤时强制展开）
const isManuallyExpanded = ref(true);
const isExpanded = computed(() => (props.filter ? true : isManuallyExpanded.value));

function toggleExpand() {
  isManuallyExpanded.value = !isManuallyExpanded.value;
}

// 计算子节点列表 (依赖 treeVersion，确保每次更新都重新获取)
const childrenList = computed(() => {
  // 显式依赖 version
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _ = props.treeVersion;
  if (isGroup.value && props.node.children) {
    const children = [...props.node.children].reverse();
    if (props.filter) {
      return children.filter((child) => matchesFilter(child, props.filter!));
    }
    return children;
  }
  return [];
});

function matchesFilter(node: IUI, filter: string): boolean {
  if (!filter) return true;
  const own = `${node.name ?? ""} ${node.tag ?? ""}`.toLowerCase();
  if (own.includes(filter)) return true;
  return (node.children ?? []).some((child) => matchesFilter(child, filter));
}

// 拖拽状态
const isDragOver = ref(false);
const dropPosition = ref<"top" | "bottom" | "inside" | null>(null);

function handleDragStart(e: DragEvent) {
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(props.node.innerId));
  }
}

function handleDragOver(e: DragEvent) {
  e.preventDefault(); // 允许 Drop
  if (!e.dataTransfer) return;
  e.dataTransfer.dropEffect = "move";

  // 计算 Drop 位置
  const target = e.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  const y = e.clientY - rect.top;
  const height = rect.height;

  const threshold = isGroup.value ? 0.25 : 0.5;

  if (y < height * threshold) {
    dropPosition.value = "top";
  } else if (y > height * (1 - threshold)) {
    dropPosition.value = "bottom";
  } else {
    dropPosition.value = isGroup.value ? "inside" : "bottom";
    if (!isGroup.value) {
      dropPosition.value = y < height * 0.5 ? "top" : "bottom";
    }
  }

  isDragOver.value = true;
}

function handleDragLeave() {
  isDragOver.value = false;
  dropPosition.value = null;
}

function handleDrop(e: DragEvent) {
  e.preventDefault();
  isDragOver.value = false;
  const sourceId = Number(e.dataTransfer?.getData("text/plain"));

  if (sourceId && sourceId !== props.node.innerId && dropPosition.value) {
    moveLayer(sourceId, props.node.innerId, dropPosition.value);
  }
  dropPosition.value = null;
}

// 定义事件
const emit = defineEmits<{
  (e: "select", node: IUI, modifier: { ctrl: boolean; shift: boolean }): void;
  (e: "toggleLock", node: IUI): void;
  (e: "toggleVisible", node: IUI): void;
  (e: "moveUp", node: IUI): void;
  (e: "moveDown", node: IUI): void;
  (e: "moveTop", node: IUI): void;
  (e: "moveBottom", node: IUI): void;
}>();

// 判断节点类型
const isGroup = computed(() => {
  return props.node && props.node.isBranch;
});

const isSelected = computed(() => {
  return props.selectedIds.includes(props.node.innerId);
});

// 图标映射
const iconName = computed(() => {
  if (isGroup.value) return "group";
  if (props.node.tag === "Text") return "draw_text";
  if (props.node.tag === "Rect") return "draw_rect";
  if (props.node.tag === "Ellipse") return "draw_circle"; // Leafer Circle 其实是 Ellipse 或 EllipseData
  if (props.node.tag === "Polygon") return "draw_diamond";
  if (props.node.tag === "Line") return "draw_arrow"; // 简单映射
  return "layer";
});

// 状态图表
const lockIcon = computed(() => (props.node.locked ? "lock" : "unlock"));
const visibleIcon = computed(() => (props.node.visible ? "visible" : "hidden"));

// 重命名
const isRenaming = ref(false);
const renamingValue = ref("");

function startRename() {
  renamingValue.value = props.node.name ?? "";
  isRenaming.value = true;
}

function commitRename() {
  if (isRenaming.value && renamingValue.value.trim() && renameNode) {
    renameNode(props.node, renamingValue.value.trim());
  }
  isRenaming.value = false;
}

function cancelRename() {
  isRenaming.value = false;
}

function handleRemove() {
  if (removeNode) removeNode(props.node);
}

// 交互处理
function handleSelect(e: MouseEvent) {
  emit("select", props.node, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
}

function handleToggleLock(e: Event) {
  e.stopPropagation();
  emit("toggleLock", props.node);
}

function handleToggleVisible(e: Event) {
  e.stopPropagation();
  emit("toggleVisible", props.node);
}

function handleMoveUp(e: Event) {
  e.stopPropagation();
  emit("moveUp", props.node);
}

function handleMoveDown(e: Event) {
  e.stopPropagation();
  emit("moveDown", props.node);
}

function handleMoveTop(e: Event) {
  e.stopPropagation();
  emit("moveTop", props.node);
}

function handleMoveBottom(e: Event) {
  e.stopPropagation();
  emit("moveBottom", props.node);
}

// 递归事件冒泡
function onChildSelect(node: IUI, modifier: { ctrl: boolean; shift: boolean }) {
  emit("select", node, modifier);
}
function onChildToggleLock(node: IUI) {
  emit("toggleLock", node);
}
function onChildToggleVisible(node: IUI) {
  emit("toggleVisible", node);
}
function onChildMoveUp(node: IUI) {
  emit("moveUp", node);
}
function onChildMoveDown(node: IUI) {
  emit("moveDown", node);
}
function onChildMoveTop(node: IUI) {
  emit("moveTop", node);
}
function onChildMoveBottom(node: IUI) {
  emit("moveBottom", node);
}
</script>

<template>
  <div class="flex flex-col select-none">
    <!-- 当前行 -->
    <div
      class="flex items-center h-8 hover:bg-base-200 cursor-pointer pr-2 group relative border-y-2 border-transparent"
      :class="{
        'bg-primary/10 text-primary': isSelected,
        'border-t-primary/50!': isDragOver && dropPosition === 'top',
        'border-b-primary/50!': isDragOver && dropPosition === 'bottom',
        'bg-primary/5 ring-1 ring-inset ring-primary/50': isDragOver && dropPosition === 'inside',
      }"
      :style="{ paddingLeft: `${depth * 16 + 8}px` }"
      @click="handleSelect"
      draggable="true"
      @dragstart="handleDragStart"
      @dragover="handleDragOver"
      @dragleave="handleDragLeave"
      @drop="handleDrop"
    >
      <!-- 展开/折叠箭头 -->
      <span
        class="w-4 h-4 flex items-center justify-center opacity-50 hover:bg-base-300 rounded mr-0.5 transition-colors"
        @click.stop="toggleExpand"
      >
        <Icon
          v-if="isGroup && node.children && node.children.length"
          name="arrow-down"
          class="w-3 h-3 transition-transform duration-200"
          :class="{ '-rotate-90': !isExpanded }"
        />
      </span>

      <!-- 类型图标 -->
      <Icon :name="iconName" class="w-4 h-4 mx-1 opacity-70" />

      <!-- 节点名称（双击重命名） -->
      <input
        v-if="isRenaming"
        v-model="renamingValue"
        class="input input-xs input-bordered flex-1 min-w-0 h-5 min-h-0 text-xs"
        spellcheck="false"
        @click.stop
        @blur="commitRename"
        @keydown.enter="commitRename"
        @keydown.escape="cancelRename"
        :ref="(el) => { if (el) (el as HTMLInputElement).focus(); }"
      />
      <span
        v-else
        class="flex-1 truncate text-xs"
        :title="`${node.name || node.tag || '未命名'}（双击重命名）`"
        @dblclick.stop="startRename"
      >
        {{ node.name || node.tag || "未命名" }}
        <span class="opacity-40 ml-1 text-[10px]" v-if="isGroup"
          >({{ node.children?.length || 0 }})</span
        >
      </span>

      <!-- 状态按钮 (hover 显示或是 locked/hidden 状态一直显示) -->
      <div
        class="flex gap-1 items-center opacity-0 group-hover:opacity-100 transition-opacity"
        :class="{ 'opacity-100!': node.locked || !node.visible }"
      >
        <button
          @click.stop="handleRemove"
          class="p-0.5 hover:bg-base-300 rounded text-error"
          title="删除"
        >
          <span class="text-[10px] leading-none">×</span>
        </button>
        <button @click="handleMoveTop" class="p-0.5 hover:bg-base-300 rounded" title="置于顶层">
          <Icon name="arrow-up" class="w-3 h-3" />
        </button>
        <button @click="handleMoveUp" class="p-0.5 hover:bg-base-300 rounded" title="上移一层">
          <Icon name="arrow-up" class="w-3 h-3 rotate-180" />
        </button>
        <button @click="handleToggleLock" class="p-0.5 hover:bg-base-300 rounded" title="锁定/解锁">
          <Icon :name="lockIcon" class="w-3 h-3" :class="{ 'text-warning': node.locked }" />
        </button>

        <button @click="handleToggleVisible" class="p-0.5 hover:bg-base-300 rounded" title="显示/隐藏">
          <Icon
            :name="visibleIcon"
            class="w-3 h-3"
            :class="{ 'text-base-content/30': !node.visible }"
          />
        </button>
        <button @click="handleMoveDown" class="p-0.5 hover:bg-base-300 rounded" title="下移一层">
          <Icon name="arrow-down" class="w-3 h-3" />
        </button>
        <button @click="handleMoveBottom" class="p-0.5 hover:bg-base-300 rounded" title="置于底层">
          <Icon name="arrow-down" class="w-3 h-3 rotate-180" />
        </button>
      </div>
    </div>

    <!-- 子节点递归 (倒序渲染，因为图层面板上方通常是 Z-index 高的，即数组末尾) -->
    <div v-if="isGroup" v-show="isExpanded">
      <LayerItem
        v-for="child in childrenList"
        :key="child.innerId"
        :node="child"
        :depth="depth + 1"
        :selectedIds="selectedIds"
        :treeVersion="treeVersion"
        :filter="filter"
        @select="onChildSelect"
        @toggleLock="onChildToggleLock"
        @toggleVisible="onChildToggleVisible"
        @moveUp="onChildMoveUp"
        @moveDown="onChildMoveDown"
        @moveTop="onChildMoveTop"
        @moveBottom="onChildMoveBottom"
      />
    </div>
  </div>
</template>
