<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { ShapeLibraryGroup, ShapeLibraryItem } from "@leafer-flow/core/shape-library";
import { getShapeLibrarySearchText, SHAPE_DROP_MIME } from "@leafer-flow/core/shape-library";
import ShapeLibraryItemView from "./ShapeLibraryItem.vue";
import PanelShell from "./PanelShell.vue";
import { continuousDrawEnabled, setContinuousDrawEnabled } from "../composables/useEditorCommands";

const props = defineProps<{
  activeTool?: string;
  groups?: ShapeLibraryGroup[];
}>();

const emit = defineEmits<{
  tool: [tool: string];
}>();

const CATEGORY_STATE_KEY = "leafer-flow-shape-library-open-categories";
const RECENT_KEY = "leafer-flow-shape-library-recent";
const RECENT_LIMIT = 8;

const query = ref("");
const openCategories = ref<Set<string>>(new Set(["basic"]));
const recentTools = ref<string[]>([]);

const libraryGroups = computed(() => props.groups ?? []);

/** 最近使用的图形，从全部分组里按记录顺序取回完整条目。 */
const recentItems = computed<ShapeLibraryItem[]>(() => {
  if (recentTools.value.length === 0) return [];
  const index = new Map<string, ShapeLibraryItem>();
  for (const group of libraryGroups.value) {
    for (const item of group.items) index.set(item.tool, item);
  }
  return recentTools.value
    .map((tool) => index.get(tool))
    .filter((item): item is ShapeLibraryItem => Boolean(item));
});

const displayGroups = computed<ShapeLibraryGroup[]>(() => {
  const keyword = query.value.trim().toLowerCase();
  const groups = libraryGroups.value
    .map((group) => {
      if (!keyword) return group;
      const groupMatched = group.title.toLowerCase().includes(keyword);
      return {
        ...group,
        items: groupMatched
          ? group.items
          : group.items.filter((item) => getShapeLibrarySearchText(item).includes(keyword)),
      };
    })
    .filter((group) => !keyword || group.items.length > 0);

  return groups;
});

function toggleCategory(id: string) {
  const next = new Set(openCategories.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  openCategories.value = next;
  try {
    localStorage.setItem(CATEGORY_STATE_KEY, JSON.stringify([...next]));
  } catch (error) {
    console.warn("保存图形库分类状态失败", error);
  }
}

function isCategoryOpen(id: string) {
  return openCategories.value.has(id);
}

function handleSelect(item: ShapeLibraryItem) {
  rememberRecent(item.tool);
  emit("tool", item.tool);
}

/** 记录最近使用，最多保留 RECENT_LIMIT 个，重复使用会置顶。 */
function rememberRecent(tool: string) {
  const next = [tool, ...recentTools.value.filter((item) => item !== tool)].slice(0, RECENT_LIMIT);
  recentTools.value = next;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("保存图形库最近使用失败", error);
  }
}

function handleDragStart(evt: DragEvent, item: ShapeLibraryItem) {
  if (!evt.dataTransfer) return;
  evt.dataTransfer.effectAllowed = "copy";
  evt.dataTransfer.setData(SHAPE_DROP_MIME, JSON.stringify(item));
  evt.dataTransfer.setData("text/plain", item.tool);
}

function loadCategoryState() {
  try {
    const saved = localStorage.getItem(CATEGORY_STATE_KEY);
    if (!saved) return;
    const ids = JSON.parse(saved) as string[];
    if (Array.isArray(ids)) openCategories.value = new Set(ids.filter((id) => typeof id === "string"));
  } catch (error) {
    console.warn("读取图形库分类状态失败", error);
  }
}

function loadRecentState() {
  try {
    const saved = localStorage.getItem(RECENT_KEY);
    if (!saved) return;
    const tools = JSON.parse(saved) as string[];
    if (Array.isArray(tools)) {
      recentTools.value = tools.filter((tool) => typeof tool === "string").slice(0, RECENT_LIMIT);
    }
  } catch (error) {
    console.warn("读取图形库最近使用失败", error);
  }
}

onMounted(() => {
  loadCategoryState();
  loadRecentState();
});
</script>

<template>
  <PanelShell panel-id="shape-library" title="图形库" icon="shapes"
    :sizing="{ flyoutWidth: 352, floatWidth: 256, floatMaxHeight: 'calc(100vh - 12rem)', snapHeight: 520 }"
    :initial-position="{ x: 12, y: 96 }" collapsible :collapsed-width="112" :scrollable="false">
    <div class="shrink-0 px-3 pb-2 pt-3 space-y-2">
      <input v-model="query" type="search" placeholder="搜索图形" class="input input-bordered input-sm w-full" />
      <label class="flex items-center gap-1.5 text-xs text-base-content/70 cursor-pointer select-none"
        title="开启后从图形库选择工具可连续绘制，按 Esc 或 V 返回选择工具">
        <input type="checkbox" class="checkbox checkbox-xs"
          :checked="continuousDrawEnabled" @change="setContinuousDrawEnabled(($event.target as HTMLInputElement).checked)" />
        <span>连续绘制</span>
      </label>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      <section v-if="recentItems.length > 0 && !query" class="mb-1 rounded-lg border border-base-200/70">
        <div class="flex w-full items-center justify-between px-2.5 py-2 text-left text-xs font-semibold">
          <span>最近使用</span>
        </div>
        <div class="grid grid-cols-3 gap-1.5 px-2 pb-2">
          <ShapeLibraryItemView v-for="item in recentItems" :key="`recent-${item.tool}`" :item="item"
            :active="activeTool === item.tool" @select="handleSelect" @drag-start="handleDragStart" />
        </div>
      </section>

      <section v-for="group in displayGroups" :key="group.id"
        class="mb-1 rounded-lg border border-base-200/70">
        <button type="button"
          class="flex w-full items-center justify-between px-2.5 py-2 text-left text-xs font-semibold"
          :aria-expanded="query ? true : isCategoryOpen(group.id)" @click="toggleCategory(group.id)">
          <span>{{ group.title }}</span>
          <span class="text-base-content/45">{{ (query || isCategoryOpen(group.id)) ? '−' : '+' }}</span>
        </button>
        <div v-if="query || isCategoryOpen(group.id)" class="grid grid-cols-3 gap-1.5 px-2 pb-2">
          <ShapeLibraryItemView v-for="item in group.items" :key="item.tool" :item="item"
            :active="activeTool === item.tool" @select="handleSelect" @drag-start="handleDragStart" />
        </div>
      </section>

      <div v-if="displayGroups.length === 0" class="py-8 text-center text-xs text-base-content/50">
        未找到匹配图形
      </div>
    </div>
  </PanelShell>
</template>
