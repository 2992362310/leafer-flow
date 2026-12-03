<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { ShapeLibraryGroup } from "@leafer-flow/core/shape-library";
import { getShortcutConfig, SHORTCUT_CONFIG_CHANGED_EVENT } from "@leafer-flow/core/core/shortcut-config";

const props = defineProps<{
  groups: ShapeLibraryGroup[];
}>();

const shortcutConfig = getShortcutConfig();
const shortcutRevision = ref(0);
const open = ref(false);

function refreshShortcuts() {
  shortcutRevision.value++;
}

onMounted(() => window.addEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));
onUnmounted(() => window.removeEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));

interface ShortcutEntry {
  label: string;
  shortcut: string;
}

const entries = computed<ShortcutEntry[]>(() => {
  void shortcutRevision.value;
  return props.groups
    .flatMap((group) => group.items)
    .map((item) => ({
      label: item.label,
      shortcut: shortcutConfig.getByAction(item.tool)?.toUpperCase() ?? "",
    }))
    .filter((entry): entry is ShortcutEntry => entry.shortcut.length > 0);
});
</script>

<template>
  <div class="border-t border-base-200">
    <button
      type="button"
      class="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-base-content/70 hover:bg-base-200/40"
      :title="open ? '收起默认快捷键' : '展开默认快捷键'"
      @click="open = !open"
    >
      <span>默认快捷键</span>
      <span class="text-[10px] opacity-60">{{ open ? "▾" : "▸" }}</span>
    </button>

    <div v-if="open" class="grid grid-cols-2 gap-x-3 gap-y-1 px-3 pb-3">
      <div v-for="entry in entries" :key="entry.label" class="flex items-center gap-1.5 text-xs">
        <kbd class="kbd kbd-xs min-w-6 justify-center font-mono">{{ entry.shortcut }}</kbd>
        <span class="truncate opacity-70">{{ entry.label }}</span>
      </div>

      <p v-if="entries.length === 0" class="col-span-2 py-1 text-[11px] text-base-content/45">
        暂无图形快捷键
      </p>
      <p v-else class="col-span-2 mt-1 text-[10px] leading-relaxed text-base-content/45">
        按下按键即可切换到对应绘制工具（自定义快捷键后此处同步更新）
      </p>
    </div>
  </div>
</template>
