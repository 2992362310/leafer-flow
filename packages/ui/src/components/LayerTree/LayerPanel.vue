<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch, provide, ref } from "vue";
import type { IUI } from "@leafer-ui/interface";
import type { Editor } from "@leafer-flow/core";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import LayerItem from "./LayerItem.vue";
import { useDraggable, useCollapsible } from "../../composables/useDraggable";
import { usePanelDock, usePanelMode } from "../../composables/usePanelDock";
import PanelFlyoutWrapper from "../PanelFlyoutWrapper.vue";

const props = defineProps<{
  editor?: Editor;
  open?: boolean;
}>();

const treeData = shallowRef<IUI[]>([]);
const selectedIds = ref<number[]>([]);
const treeVersion = ref(0);
const searchText = ref("");
/** Flat visible rows in display order, used for Shift-range selection. */
const panelSelection = shallowRef<IUI[]>([]);

/** Display order: roots newest-first, children newest-first (same as template). */
const flatRows = computed(() => {
  const _ = treeVersion.value;
  const rows: IUI[] = [];
  const walk = (nodes: IUI[]) => {
    for (const node of [...nodes].reverse()) {
      rows.push(node);
      if (node.isBranch && node.children?.length) walk(node.children as IUI[]);
    }
  };
  walk(treeData.value);
  return rows;
});

const filter = computed(() => searchText.value.trim().toLowerCase());

function matchesFilter(node: IUI, needle: string): boolean {
  if (!needle) return true;
  const own = `${node.name ?? ""} ${node.tag ?? ""}`.toLowerCase();
  if (own.includes(needle)) return true;
  return (node.children ?? []).some((child) => matchesFilter(child, needle));
}

const visibleRoots = computed(() => {
  const _ = treeVersion.value; // re-evaluate on tree updates
  if (!filter.value) return treeData.value.slice().reverse();
  return treeData.value.filter((node) => matchesFilter(node, filter.value)).reverse();
});

const displayCount = computed(() => {
  const _ = treeVersion.value;
  return treeData.value.length;
});

// 提供给子组件的树操作方法
provide("layerContext", {
  moveLayer,
  renameNode,
  removeNode,
});

async function moveLayer(
  dragId: number,
  dropId: number,
  dropPosition: "top" | "bottom" | "inside",
) {
  if (!props.editor) return;

  const result = await props.editor.commands.execute(ACTION_NAME.MOVE_LAYER, {
    dragId,
    dropId,
    dropPosition,
  });

  if (result.success) updateTree();
}

function renameNode(node: IUI, name: string) {
  const editor = props.editor;
  if (!editor) return;
  const id = editor.renderer.getId(node);
  if (!id || !name.trim()) return;
  editor.documentCommands.updateNode(id, { name: name.trim() });
  updateTree();
}

async function removeNode(node: IUI) {
  const editor = props.editor;
  if (!editor?.app?.editor) return;
  editor.app.editor.select(node);
  const result = await editor.commands.execute(ACTION_NAME.DELETE);
  if (result.success) updateTree();
}

// 监听器清理函数
let cleanups: (() => void)[] = [];

function updateTree() {
  if (!props.editor?.app?.tree) return;
  // 浅拷贝触发更新
  const children = props.editor.app.tree.children || [];
  // 我们需要在 template 里 reverse，这里只存原始引用
  treeData.value = [...children];
  // 更新版本号，触发子组件刷新
  treeVersion.value++;
}

function updateSelection() {
  if (!props.editor?.app?.editor) return;
  const list = props.editor.app.editor.list || [];
  selectedIds.value = list.map((item) => item.innerId);
  panelSelection.value = [...list];
}

function initListeners() {
  const { app } = props.editor!;
  if (!app) return;

  const onTreeChange = () => {
    updateTree();
  };

  const onSelectionChange = () => {
    updateSelection();
  };

  // 监听画布内容的增删
  if (app.tree) {
    app.tree.on("child.add", onTreeChange);
    app.tree.on("child.remove", onTreeChange);
    app.tree.on("clear", onTreeChange);
    app.tree.on("watch.data", onTreeChange);

    cleanups.push(() => {
      app.tree.off("child.add", onTreeChange);
      app.tree.off("child.remove", onTreeChange);
      app.tree.off("clear", onTreeChange);
      app.tree.off("watch.data", onTreeChange);
    });
  }

  // 监听选择变化
  if (app.editor) {
    app.editor.on("select", onSelectionChange);
    cleanups.push(() => {
      app.editor.off("select", onSelectionChange);
    });
  } else {
    // 延迟重试，等待 editor 就绪
    setTimeout(() => {
      if (app.editor) {
        app.editor.on("select", onSelectionChange);
        cleanups.push(() => {
          app.editor.off("select", onSelectionChange);
        });
        updateSelection();
      }
    }, 0);
  }
}

// 事件处理
function handleSelect(node: IUI, modifier: { ctrl: boolean; shift: boolean }) {
  const editor = props.editor;
  if (!editor?.app?.editor) return;
  const rows = flatRows.value;
  const current = panelSelection.value;

  let next: IUI[];
  if (modifier.shift && current.length) {
    // Shift: extend from the last picked row to this one (in display order).
    const anchor = rows.indexOf(current[current.length - 1]);
    const target = rows.indexOf(node);
    if (anchor >= 0 && target >= 0) {
      const [from, to] = anchor < target ? [anchor, target] : [target, anchor];
      next = rows.slice(from, to + 1);
    } else {
      next = [node];
    }
  } else if (modifier.ctrl) {
    // Ctrl/Cmd: toggle membership without losing other selections.
    next = current.includes(node) ? current.filter((item) => item !== node) : [...current, node];
  } else {
    next = [node];
  }

  panelSelection.value = next;
  editor.app.editor.select(next);
}

function clearSelection() {
  panelSelection.value = [];
  props.editor?.app?.editor?.select([]);
}

/** Run a command against the panel's current multi-selection. */
async function runBatchCommand(action: string) {
  const editor = props.editor;
  if (!editor?.app?.editor) return;
  const nodes = panelSelection.value;
  if (!nodes.length) return;
  const ids = nodes.map((node) => editor.renderer.getId(node));
  editor.app.editor.select(nodes);
  const result = await editor.commands.execute(action);
  const restored = ids
    .map((id) => (id ? editor.renderer.getNode(id) : undefined))
    .filter((node): node is IUI => Boolean(node));
  if (restored.length) {
    panelSelection.value = restored;
    editor.app.editor.select(restored);
  } else {
    panelSelection.value = [];
  }
  if (result.success) updateTree();
}

async function runLayerCommand(node: IUI, action: string) {
  if (!props.editor) return;
  const id = props.editor.renderer.getId(node);
  props.editor.app.editor.select(node);
  const result = await props.editor.commands.execute(action);
  const current = id ? props.editor.renderer.getNode(id) : undefined;
  if (current) props.editor.app.editor.select(current);
  if (result.success) updateTree();
}

function handleToggleLock(node: IUI) {
  void runLayerCommand(node, node.locked ? ACTION_NAME.UNLOCK_SELECTED : ACTION_NAME.LOCK_SELECTED);
}

function handleToggleVisible(node: IUI) {
  void runLayerCommand(node, ACTION_NAME.TOGGLE_VISIBLE);
}

function handleMoveUp(node: IUI) {
  void runLayerCommand(node, ACTION_NAME.BRING_FORWARD);
}

function handleMoveDown(node: IUI) {
  void runLayerCommand(node, ACTION_NAME.SEND_BACKWARD);
}

function handleMoveTop(node: IUI) {
  void runLayerCommand(node, ACTION_NAME.BRING_TO_FRONT);
}

function handleMoveBottom(node: IUI) {
  void runLayerCommand(node, ACTION_NAME.SEND_TO_BACK);
}

// 监听 editor prop 变化
watch(
  () => props.editor,
  (newVal) => {
    if (newVal) {
      cleanups.forEach((fn) => fn());
      cleanups = [];

      initListeners();
      updateTree();
      updateSelection();
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  cleanups.forEach((fn) => fn());
});

// Draggable & Collapsible Logic
const { position, isDragging, startDrag } = useDraggable({
  initialX: window.innerWidth - 260,
  initialY: 70,
  snapToViewport: true,
  snapThreshold: 16,
  panelWidth: 240,
  panelHeight: 560,
  margin: 8,
});
const panelDock = usePanelDock();
const { isCollapsed, toggleCollapse } = useCollapsible(panelDock.isCollapsed("layer-panel"));
watch(isCollapsed, (collapsed) => panelDock.setCollapsed("layer-panel", collapsed), { immediate: true });
const { togglePanel } = panelDock;
const mode = usePanelMode("layer-panel");
</script>

<template>
  <div v-show="mode === 'float' && (props.open ?? true)"
    class="layer-panel card bg-base-100 shadow-xl border border-base-200 backdrop-blur-sm fixed overflow-hidden transition-[height,width] z-30 flex flex-col"
    :style="{
      left: position.x + 'px',
      top: position.y + 'px',
      width: '15rem',
      height: isCollapsed ? 'auto' : '60vh',
      backgroundColor: 'rgb(var(--color-base-100) / 0.9)',
    }">
    <!-- Header / Drag Handle -->
    <div class="flex justify-between items-center p-2 bg-base-200/50 cursor-move select-none border-b border-base-200"
      @mousedown="startDrag">
      <div class="flex items-center gap-2">
        <Icon name="layer" class="w-4 h-4 opacity-70" />
        <span class="text-xs font-bold">元素</span>
        <span class="text-[10px] font-normal opacity-50 ml-1">({{ displayCount }})</span>
      </div>

      <div class="flex items-center gap-0.5">
        <button class="btn btn-ghost btn-xs btn-square" title="收纳到右侧槽" @click.stop="togglePanel('layer-panel')"
          @mousedown.stop>
          <Icon name="arrow-up" class="h-3.5 w-3.5 rotate-90" />
        </button>

        <button class="btn btn-ghost btn-xs btn-square" @click.stop="toggleCollapse(isDragging)" @mousedown.stop>
          <Icon :name="isCollapsed ? 'arrow-down' : 'arrow-up'" class="w-4 h-4" />
        </button>
      </div>
    </div>

    <!-- 搜索过滤 -->
    <div v-show="!isCollapsed" class="px-2 pt-2" @mousedown.stop>
      <input v-model="searchText" type="text" placeholder="搜索元素…" spellcheck="false"
        class="input input-xs input-bordered w-full h-6 min-h-0 text-xs" />
    </div>

    <!-- 多选批量操作 -->
    <div v-show="!isCollapsed && panelSelection.length > 1" class="flex flex-wrap items-center gap-1 px-2 py-1.5 text-[10px]"
      @mousedown.stop>
      <span class="badge badge-xs badge-primary">已选 {{ panelSelection.length }} 项</span>
      <button class="btn btn-xs btn-ghost" title="批量删除" @click="runBatchCommand(ACTION_NAME.DELETE)">删除</button>
      <button class="btn btn-xs btn-ghost" title="批量锁定" @click="runBatchCommand(ACTION_NAME.LOCK_SELECTED)">锁定</button>
      <button class="btn btn-xs btn-ghost" title="批量解锁" @click="runBatchCommand(ACTION_NAME.UNLOCK_SELECTED)">解锁</button>
      <button class="btn btn-xs btn-ghost" title="批量隐藏" @click="runBatchCommand(ACTION_NAME.TOGGLE_VISIBLE)">隐藏</button>
      <button class="btn btn-xs btn-ghost" title="批量上移" @click="runBatchCommand(ACTION_NAME.BRING_FORWARD)">上移</button>
      <button class="btn btn-xs btn-ghost" title="批量下移" @click="runBatchCommand(ACTION_NAME.SEND_BACKWARD)">下移</button>
      <button class="btn btn-xs btn-ghost" title="批量置顶" @click="runBatchCommand(ACTION_NAME.BRING_TO_FRONT)">置顶</button>
      <button class="btn btn-xs btn-ghost" title="批量置底" @click="runBatchCommand(ACTION_NAME.SEND_TO_BACK)">置底</button>
      <button class="btn btn-xs btn-ghost" title="取消多选" @click="clearSelection">取消</button>
    </div>

    <!-- Content -->
    <div class="flex-1 overflow-y-auto py-2" v-show="!isCollapsed">
      <div v-if="visibleRoots.length === 0" class="text-center text-xs opacity-40 mt-10">
        {{ filter ? "没有匹配的元素" : "画布暂无元素" }}
      </div>

      <LayerItem v-for="node in visibleRoots" :key="node.innerId" :node="node" :depth="0" :selectedIds="selectedIds"
        :treeVersion="treeVersion" :filter="filter" @select="handleSelect" @toggleLock="handleToggleLock"
        @toggleVisible="handleToggleVisible" @moveUp="handleMoveUp" @moveDown="handleMoveDown" @moveTop="handleMoveTop"
        @moveBottom="handleMoveBottom" />
    </div>
  </div>

  <PanelFlyoutWrapper v-if="mode === 'flyout'" panel-id="layer-panel" title="元素" icon="layer" :width="256">
    <div class="py-2" style="max-height: calc(100vh - 10rem)">
      <div class="px-3 pb-1" @mousedown.stop>
        <input v-model="searchText" type="text" placeholder="搜索元素…" spellcheck="false"
          class="input input-xs input-bordered w-full h-6 min-h-0 text-xs" />
      </div>
      <div v-if="panelSelection.length > 1" class="flex flex-wrap items-center gap-1 px-3 pb-1.5 text-[10px]" @mousedown.stop>
        <span class="badge badge-xs badge-primary">已选 {{ panelSelection.length }} 项</span>
        <button class="btn btn-xs btn-ghost" title="批量删除" @click="runBatchCommand(ACTION_NAME.DELETE)">删除</button>
        <button class="btn btn-xs btn-ghost" title="批量锁定" @click="runBatchCommand(ACTION_NAME.LOCK_SELECTED)">锁定</button>
        <button class="btn btn-xs btn-ghost" title="批量解锁" @click="runBatchCommand(ACTION_NAME.UNLOCK_SELECTED)">解锁</button>
        <button class="btn btn-xs btn-ghost" title="批量隐藏" @click="runBatchCommand(ACTION_NAME.TOGGLE_VISIBLE)">隐藏</button>
        <button class="btn btn-xs btn-ghost" title="批量上移" @click="runBatchCommand(ACTION_NAME.BRING_FORWARD)">上移</button>
        <button class="btn btn-xs btn-ghost" title="批量下移" @click="runBatchCommand(ACTION_NAME.SEND_BACKWARD)">下移</button>
        <button class="btn btn-xs btn-ghost" title="批量置顶" @click="runBatchCommand(ACTION_NAME.BRING_TO_FRONT)">置顶</button>
        <button class="btn btn-xs btn-ghost" title="批量置底" @click="runBatchCommand(ACTION_NAME.SEND_TO_BACK)">置底</button>
        <button class="btn btn-xs btn-ghost" title="取消多选" @click="clearSelection">取消</button>
      </div>
      <div v-if="visibleRoots.length === 0" class="text-center text-xs opacity-40 mt-10">
        {{ filter ? "没有匹配的元素" : "画布暂无元素" }}
      </div>
      <LayerItem v-for="node in visibleRoots" :key="node.innerId" :node="node" :depth="0" :selectedIds="selectedIds"
        :treeVersion="treeVersion" :filter="filter" @select="handleSelect" @toggleLock="handleToggleLock"
        @toggleVisible="handleToggleVisible" @moveUp="handleMoveUp" @moveDown="handleMoveDown" @moveTop="handleMoveTop"
        @moveBottom="handleMoveBottom" />
    </div>
  </PanelFlyoutWrapper>
</template>
