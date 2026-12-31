<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { IUI } from "leafer";
import type { Editor } from "@leafer-flow/core";
import type { MenuGroupContribution } from "@leafer-flow/core/api/menu";
import { clientToPagePoint, collectSelectableItems } from "@leafer-flow/core/utils/selection";

const props = defineProps<{
  editor: Editor | undefined;
}>();

const emit = defineEmits<{
  action: [action: string];
}>();

const visible = ref(false);
const position = ref({ x: 0, y: 0 });
const cursorPos = ref({ x: 0, y: 0 });
const groups = ref<MenuGroupContribution[]>([]);
const lockedElementName = ref<string | null>(null);
const hasClipboard = computed(() => Boolean(props.editor?.clipboard && !props.editor.clipboard.isEmpty));

function handleContextMenu(e: MouseEvent) {
  e.preventDefault();
  if (!props.editor?.app) return;

  cursorPos.value = { x: e.clientX, y: e.clientY };

  // 检测右键位置是否有锁定元素
  const locked = findLockedAtPoint(e.clientX, e.clientY);
  lockedElementName.value = locked ? getElementLabel(locked) : null;

  groups.value = props.editor.menus.getContextMenuGroups();
  if (groups.value.length === 0 && !lockedElementName.value) return;

  position.value = { x: e.clientX, y: e.clientY };
  visible.value = true;
}

function findLockedAtPoint(screenX: number, screenY: number): IUI | null {
  if (!props.editor?.app) return null;
  const app = props.editor.app;
  const pagePoint = clientToPagePoint(app, screenX, screenY);

  function search(items: IUI[]): IUI | null {
    for (const item of collectSelectableItems(items)) {
      const childChildren = (item as unknown as { children?: IUI[] }).children;
      if (childChildren?.length) {
        const found = search(childChildren as IUI[]);
        if (found) return found;
      }
      if (!item.locked) continue;
      try {
        const bounds = item.getBounds("box", "page");
        if (
          pagePoint.x >= bounds.x &&
          pagePoint.x <= bounds.x + bounds.width &&
          pagePoint.y >= bounds.y &&
          pagePoint.y <= bounds.y + bounds.height
        ) {
          return item;
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  return search(app.tree.children as IUI[]);
}

function getElementLabel(el: IUI): string {
  if (el.name) return el.name;
  const text = (el as unknown as { text?: string }).text;
  if (text) return String(text).slice(0, 20);
  return el.tag || "元素";
}

function handleClickOutside() {
  visible.value = false;
}

function handleAction(action: string) {
  visible.value = false;
  emit("action", action);
}

function handleUnlockAtCursor() {
  if (!lockedElementName.value) return;
  const action = `unlockAtCursor:${cursorPos.value.x},${cursorPos.value.y}`;
  handleAction(action);
}

function handlePasteHere() {
  const action = `pasteAtCursor:${cursorPos.value.x},${cursorPos.value.y}`;
  handleAction(action);
}

onMounted(() => {
  document.addEventListener("contextmenu", handleContextMenu);
  document.addEventListener("click", handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener("contextmenu", handleContextMenu);
  document.removeEventListener("click", handleClickOutside);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="fixed z-50 bg-base-100 rounded-box shadow-xl border border-base-300/65 py-1 min-w-45"
      :style="{ left: `${position.x}px`, top: `${position.y}px` }"
    >
      <!-- 锁定元素解锁选项 -->
      <div v-if="lockedElementName" class="px-1">
        <button
          class="w-full text-left px-3 py-1.5 text-sm hover:bg-base-200 flex items-center gap-2 text-warning"
          @click="handleUnlockAtCursor"
        >
          <Icon name="unlock" class="h-3.5 w-3.5" aria-hidden="true" />
          解锁「{{ lockedElementName }}」
        </button>
        <div v-if="groups.length > 0" class="divider my-0.5"></div>
      </div>

      <!-- 粘贴到右键位置 -->
      <div v-if="hasClipboard" class="px-1">
        <button class="w-full text-left px-3 py-1.5 text-sm hover:bg-base-200 flex items-center gap-2"
          @click="handlePasteHere">
          <Icon name="paste" class="h-3.5 w-3.5" aria-hidden="true" />
          粘贴到此处
        </button>
      </div>

      <!-- 常规菜单项 -->
      <template v-for="(group, groupIndex) in groups" :key="group.id">
        <div v-if="groupIndex > 0" class="divider my-0.5"></div>
        <button
          v-for="item in group.items"
          :key="item.id"
          class="w-full text-left px-3 py-1.5 text-sm hover:bg-base-200 flex items-center gap-2"
          :class="{ 'text-error': item.danger }"
          @click="handleAction(item.command)"
        >
          <span class="opacity-60 text-xs w-16">{{ item.shortcut }}</span>
          <span>{{ item.label }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>
