<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch, computed } from "vue";
import { getShortcutConfig, SHORTCUT_CONFIG_CHANGED_EVENT } from "@leafer-flow/core/core/shortcut-config";
import {
  getShortcutCatalogEntry,
  sortShortcutGroups,
} from "@leafer-flow/core/core/shortcut-catalog";
import { usePanelController } from "../composables/usePanelController";
import PanelShell from "./PanelShell.vue";

const config = getShortcutConfig();
const shortcutRevision = ref(0);
const editing = ref(false);
const editingAction = ref<string | null>(null);
const editingKey = ref("");
const conflictError = ref("");
const panel = usePanelController("shortcut-help");
const initialPosition = {
  x: Math.max(window.innerWidth / 2 - 260, 8),
  y: Math.max(window.innerHeight / 2 - 320, 8),
};

interface ShortcutGroup {
  title: string;
  items: { action: string; label: string }[];
}

/**
 * 清单由 shortcut-config 的实际条目 + 动作目录派生，
 * 新增带快捷键的动作会自动出现在面板里，不需要手改这张表。
 */
const groups = computed<ShortcutGroup[]>(() => {
  void shortcutRevision.value;
  const buckets = new Map<string, ShortcutGroup["items"]>();
  const seen = new Set<string>();

  for (const entry of config.getAll()) {
    if (!entry.key || seen.has(entry.action)) continue;
    seen.add(entry.action);
    const meta = getShortcutCatalogEntry(entry.action);
    const items = buckets.get(meta.group) ?? [];
    items.push({ action: entry.action, label: meta.label });
    buckets.set(meta.group, items);
  }

  return sortShortcutGroups([...buckets.keys()]).map((title) => ({
    title,
    items: buckets.get(title) ?? [],
  }));
});

function refreshShortcuts() {
  shortcutRevision.value++;
}

onMounted(() => window.addEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));
onUnmounted(() => window.removeEventListener(SHORTCUT_CONFIG_CHANGED_EVENT, refreshShortcuts));

function getKeyForAction(action: string): string {
  void shortcutRevision.value;
  const keys = config.getAll()
    .filter((entry) => entry.action === action && entry.key)
    .map((entry) => formatKey(entry.key));
  return keys.length ? keys.join(" / ") : "—";
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function formatKey(key: string): string {
  return key
    .split("+")
    .map((part) => {
      if (part === "ctrl") return isMac ? "⌘" : "Ctrl";
      if (part === "shift") return "Shift";
      if (part === "alt") return "Alt";
      if (part === "escape") return "Esc";
      if (part === "delete") return "Del";
      if (part === "backspace") return "⌫";
      if (part === "arrowleft") return "←";
      if (part === "arrowright") return "→";
      if (part === "arrowup") return "↑";
      if (part === "arrowdown") return "↓";
      if (part === "f1") return "F1";
      return part.toUpperCase();
    })
    .join("+");
}

function startEdit(action: string) {
  if (!editing.value) return;
  editingAction.value = action;
  editingKey.value = "";
  conflictError.value = "";
  // Focus the panel so keydown is captured.
  const target = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-shortcut-capture]");
  target?.focus();
}

function handleCaptureKey(e: KeyboardEvent) {
  // The capture box is focusable; keys pressed here must never reach the canvas shortcuts.
  if (!editingAction.value) {
    e.stopPropagation();
    if (editing.value) e.preventDefault();
    return;
  }
  e.preventDefault();
  e.stopPropagation();

  if (e.key === "Escape") {
    editingAction.value = null;
    return;
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("ctrl");
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");

  let key = e.key.toLowerCase();
  if (key === " ") key = "space";

  if (parts.length > 0 && !parts.includes(key)) {
    parts.push(key);
  } else if (parts.length === 0) {
    parts.push(key);
  }

  const normalized = parts.join("+");

  // 检查冲突
  const existing = config.getByKey(normalized);
  if (existing && existing.action !== editingAction.value) {
    conflictError.value = `已被「${existing.action}」占用`;
    editingKey.value = normalized;
    return;
  }

  // 保存
  const success = config.setShortcut(editingAction.value, normalized);
  if (success) {
    editingAction.value = null;
    editingKey.value = "";
    conflictError.value = "";
  }
}

function handleReset() {
  config.resetToDefaults();
  editingAction.value = null;
}

watch(
  () => panel.mode.value,
  (mode) => {
    if (mode === "hidden") {
      editing.value = false;
      editingAction.value = null;
    }
  },
);
</script>

<template>
  <PanelShell panel-id="shortcut-help" title="快捷键" icon="info"
    :sizing="{ flyoutWidth: 480, floatWidth: 512, floatMaxHeight: 'min(80vh, 40rem)', snapHeight: 640 }"
    :initial-position="initialPosition">
    <template #actions>
      <button class="btn btn-xs" :class="editing ? 'btn-primary' : 'btn-ghost'"
        @click.stop="editing = !editing; editingAction = null">
        {{ editing ? "完成" : "自定义" }}
      </button>
      <button v-if="editing" class="btn btn-ghost btn-xs" title="重置为默认" @click.stop="handleReset">重置</button>
    </template>

    <div class="p-4" data-shortcut-capture tabindex="0" @keydown="handleCaptureKey">
      <div v-if="editing" class="mb-3 rounded bg-primary/5 px-4 py-2 text-xs text-primary">
        {{ editingAction ? "请按下新的快捷键组合（Esc 取消）" : "点击快捷键进行修改" }}
      </div>

      <div class="space-y-4">
        <div v-for="group in groups" :key="group.title">
          <h4 class="mb-2 text-xs font-medium opacity-60">{{ group.title }}</h4>
          <div class="space-y-1">
            <div v-for="item in group.items" :key="item.action" class="flex items-center justify-between py-1 text-xs">
              <span>{{ item.label }}</span>
              <div class="flex items-center gap-2">
                <template v-if="editingAction === item.action">
                  <span class="text-xs text-primary animate-pulse">按下快捷键...</span>
                  <span v-if="conflictError" class="text-xs text-error">{{ conflictError }}</span>
                </template>
                <kbd v-else class="kbd kbd-xs bg-base-200" :class="editing ? 'cursor-pointer hover:bg-primary/20' : ''"
                  @click="startEdit(item.action)">
                  {{ getKeyForAction(item.action) }}
                </kbd>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </PanelShell>
</template>
