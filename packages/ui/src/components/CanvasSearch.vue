<script setup lang="ts">
import { computed, ref, shallowRef, watch, nextTick } from "vue";
import type { IUI } from "leafer";
import type { Editor } from "@leafer-flow/core";
import { Text } from "leafer";
import { pageToWorldPoint } from "@leafer-flow/core/utils/selection";
import { usePanelController } from "../composables/usePanelController";
import PanelShell from "./PanelShell.vue";

const props = defineProps<{
  editor: Editor;
}>();

const query = ref("");
const results = shallowRef<IUI[]>([]);
const selectedIndex = ref(-1);
const inputRef = ref<HTMLInputElement>();
const typeFilter = ref<string>("all");
const initialPosition = { x: Math.max(window.innerWidth / 2 - 160, 8), y: 72 };

const panel = usePanelController("canvas-search");

/** 面板每次出现都重置搜索状态。 */
async function resetSearch() {
  query.value = "";
  results.value = [];
  selectedIndex.value = -1;
  typeFilter.value = "all";
  await nextTick();
  inputRef.value?.focus();
}

watch(
  () => panel.mode.value,
  (mode) => {
    if (mode !== "hidden") void resetSearch();
  },
  { immediate: true },
);

function search() {
  const q = query.value.trim().toLowerCase();
  if (!q) {
    results.value = [];
    return;
  }

  const tree = props.editor.app.tree;
  const matches: IUI[] = [];

  function walk(children: IUI[]) {
    for (const child of children) {
      const tag = String(child.tag || "").toLowerCase();
      const name = String(child.name || "").toLowerCase();
      const text = getInnerText(child).toLowerCase();

      if (tag.includes(q) || name.includes(q) || text.includes(q)) {
        matches.push(child);
      }

      const childChildren = (child as unknown as { children?: IUI[] }).children;
      if (childChildren?.length) walk(childChildren as IUI[]);
    }
  }

  walk(tree.children as IUI[]);
  results.value = typeFilter.value === "all"
    ? matches
    : matches.filter((el) => String(el.tag || "").toLowerCase() === typeFilter.value);
  selectedIndex.value = results.value.length > 0 ? 0 : -1;
}

const resultTypes = computed(() => {
  const counts = new Map<string, number>();
  for (const el of results.value) {
    const tag = String(el.tag || "未知");
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
});

function setTypeFilter(tag: string) {
  typeFilter.value = tag;
  search();
}

function getInnerText(el: IUI): string {
  if (el instanceof Text) return String(el.text || "");
  const own = (el as unknown as Record<string, unknown>).text;
  const parts: string[] = typeof own === "string" ? [own] : [];
  const children = (el as unknown as { children?: IUI[] }).children;
  if (children) {
    for (const child of children) {
      const nested = getInnerText(child);
      if (nested) parts.push(nested);
    }
  }
  return parts.join(" ");
}

function selectResult(index: number) {
  selectedIndex.value = index;
  const el = results.value[index];
  if (!el) return;

  props.editor.app.editor.select(el);

  const bounds = el.getBounds("box", "page");
  if (bounds) {
    const app = props.editor.app;
    const viewWidth = (app.view as HTMLElement)?.clientWidth || 800;
    const viewHeight = (app.view as HTMLElement)?.clientHeight || 600;
    const worldCenter = pageToWorldPoint(app, {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    });

    app.tree.x = (app.tree.x ?? 0) + viewWidth / 2 - worldCenter.x;
    app.tree.y = (app.tree.y ?? 0) + viewHeight / 2 - worldCenter.y;
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    panel.close();
    return;
  }
  if (e.key === "Enter") {
    if (results.value.length > 0 && selectedIndex.value >= 0) {
      selectResult(selectedIndex.value);
    }
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (results.value.length === 0) return;
    const next = e.key === "ArrowDown"
      ? (selectedIndex.value + 1) % results.value.length
      : (selectedIndex.value - 1 + results.value.length) % results.value.length;
    // Navigate and focus immediately instead of requiring Enter.
    selectResult(next);
  }
}

function getElementLabel(el: IUI): string {
  if (el.name) return el.name;
  const text = getInnerText(el);
  if (text) return text.slice(0, 30);
  return el.tag || "未知";
}
</script>

<template>
  <PanelShell panel-id="canvas-search" title="搜索" icon="search"
    :sizing="{ flyoutWidth: 320, floatMaxHeight: 'min(60vh, 26rem)', snapHeight: 360 }"
    :initial-position="initialPosition">
    <div class="p-3">
      <input ref="inputRef" v-model="query" type="search" placeholder="搜索元素..."
        class="input input-sm input-bordered w-full mb-2" @input="search" @keydown="handleKeydown" />

      <div v-if="query.trim()" class="flex flex-wrap items-center gap-1 mb-2">
        <span class="text-[11px] opacity-60">{{ results.length }} 个结果</span>
        <button class="btn btn-xs" :class="typeFilter === 'all' ? 'btn-active' : 'btn-ghost'" @click="setTypeFilter('all')">全部</button>
        <button v-for="[tag, count] in resultTypes" :key="tag" class="btn btn-xs"
          :class="typeFilter === tag.toLowerCase() ? 'btn-active' : 'btn-ghost'"
          :title="`${tag} × ${count}`" @click="setTypeFilter(tag.toLowerCase())">{{ tag }} {{ count }}</button>
      </div>

      <div v-if="results.length > 0" class="max-h-60 overflow-y-auto space-y-1">
        <div v-for="(el, index) in results" :key="index"
          class="flex items-center gap-2 px-2 py-1 rounded text-xs cursor-pointer hover:bg-base-200"
          :class="{ 'bg-primary/10': index === selectedIndex }" @click="selectResult(index)">
          <span class="badge badge-xs badge-ghost">{{ el.tag }}</span>
          <span class="flex-1 truncate">{{ getElementLabel(el) }}</span>
          <span class="text-[10px] opacity-50">
            ({{ Math.round(el.x || 0) }}, {{ Math.round(el.y || 0) }})
          </span>
        </div>
      </div>

      <div v-else-if="query.trim()" class="text-xs opacity-50 text-center py-2">未找到匹配元素</div>
    </div>
  </PanelShell>
</template>
