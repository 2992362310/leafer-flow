<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { ShapeLibraryItem } from "@leafer-flow/core/shape-library";
import { getShortcutConfig, SHORTCUT_CONFIG_CHANGED_EVENT } from "@leafer-flow/core/core/shortcut-config";

const props = withDefaults(
  defineProps<{
    item: ShapeLibraryItem;
    active?: boolean;
    compact?: boolean;
  }>(),
  {
    active: false,
    compact: false,
  },
);

const emit = defineEmits<{
  select: [item: ShapeLibraryItem];
  dragStart: [evt: DragEvent, item: ShapeLibraryItem];
}>();

const shortcutConfig = getShortcutConfig();
const shortcutRevision = ref(0);

function refreshShortcuts() {
  shortcutRevision.value++;
}

onMounted(() => window.addEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));
onUnmounted(() => window.removeEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));

const shortcut = computed(() => {
  void shortcutRevision.value;
  return shortcutConfig.getByAction(props.item.tool)?.toUpperCase();
});

const buttonClass = () => [
  "btn",
  "relative",
  props.compact
    ? "btn-xs h-8 w-8 p-0"
    : "h-[68px] w-full min-w-0 flex-col gap-1 px-1 py-1 text-[11px]",
  props.active ? "btn-primary" : "btn-ghost",
];

function handleClick(evt: MouseEvent) {
  if (evt.button !== 0) return;
  emit("select", props.item);
}
</script>

<template>
  <button :draggable="!compact" :class="buttonClass()" :title="`${item.label}${shortcut ? ` (${shortcut})` : ''}：拖拽到画布或点击选择工具`"
    :aria-label="item.label"
    @click="handleClick" @dragstart="emit('dragStart', $event, item)">
    <Icon :name="item.icon" :class="compact ? 'h-4 w-4' : 'h-6 w-6'" />
    <span v-if="!compact" class="w-full break-words text-center leading-tight">{{ item.label }}</span>
  </button>
</template>
