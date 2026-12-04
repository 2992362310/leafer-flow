<script setup lang="ts">
import { nextTick, ref } from "vue";
import { formatTime } from "@leafer-flow/core/utils";
import type { IconName } from "../assets/icons";
import type { PanelId } from "@leafer-flow/core/api/panel";
import { usePanelDock } from "../composables/usePanelDock";
import PanelShell from "./PanelShell.vue";

interface LogOptions {
  message: string;
  level?: "info" | "success" | "warning" | "error";
  command?: string;
  /** 该条日志对应的面板，点击「定位」可把面板唤起。 */
  panelId?: PanelId;
}

interface LogEntry extends LogOptions {
  id: string;
  timestamp: Date;
}

const eventLog = ref<LogEntry[]>([]);
const panelDock = usePanelDock();

const initialPosition = {
  x: Math.max(window.innerWidth - 420, 24),
  y: Math.max(window.innerHeight - 220, 24),
};

const levelIcon: Record<NonNullable<LogOptions["level"]>, IconName> = {
  info: "info",
  success: "select",
  warning: "clear",
  error: "clear",
};

const addLog = (options: LogOptions) => {
  const newLog: LogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date(),
    ...options,
  };

  eventLog.value.unshift(newLog);
  if (eventLog.value.length > 50) {
    eventLog.value.splice(50);
  }

  nextTick(() => {
    const container = document.querySelector(".event-log-container");
    if (container) {
      container.scrollTop = 0;
    }
  });
};

function handleClear() {
  eventLog.value = [];
  addLog({ message: "日志已清空", level: "info" });
}

/** 把日志关联的面板唤起：停靠面板以 flyout 打开，浮动面板恢复浮动。 */
function focusPanel(panelId: PanelId) {
  panelDock.openPanel(panelId);
}

const getLogClass = (log: LogEntry) => {
  switch (log.level) {
    case "success":
      return "text-green-600 bg-green-50 hover:bg-green-100";
    case "warning":
      return "text-yellow-600 bg-yellow-50 hover:bg-yellow-100";
    case "error":
      return "text-red-600 bg-red-50 hover:bg-red-100";
    default:
      return "text-gray-600 hover:bg-gray-50";
  }
};

const getLogIcon = (log: LogEntry) => {
  return levelIcon[log.level ?? "info"];
};

defineExpose({
  addLog,
});
</script>

<template>
  <PanelShell panel-id="event-log" title="事件日志" icon="activity" :width="384" :float-width="384"
    :max-height="'min(50vh, 24rem)'" :panel-width="384" :panel-height="320"
    :initial-position="initialPosition"
    collapsible :collapsed-width="160">
    <template #actions>
      <button type="button" class="btn btn-xs btn-ghost btn-square" title="清空日志" aria-label="清空日志"
        @click.stop="handleClear">
        <Icon name="clear" class="h-3.5 w-3.5" />
      </button>
    </template>

    <div class="event-log-container p-3 pt-2 text-xs" @click.stop>
      <div class="space-y-1">
        <div v-for="log in eventLog" :key="log.id" class="flex items-start rounded p-2 transition-colors"
          :class="getLogClass(log)">
          <Icon :name="getLogIcon(log)" class="mr-2 mt-0.5 h-4 w-4 shrink-0" :class="getLogClass(log)" />
          <span class="mr-2 whitespace-nowrap font-mono">{{ formatTime(log.timestamp) }}</span>
          <span class="flex-1 break-all">{{ log.message }}</span>
          <button v-if="log.panelId" class="btn btn-ghost btn-xs ml-1 h-5 min-h-0 shrink-0 px-1.5 text-[10px]"
            title="定位到对应面板" @click.stop="focusPanel(log.panelId)">
            定位
          </button>
        </div>
        <div v-if="eventLog.length === 0" class="py-2 text-center text-gray-400">
          <Icon name="info" class="mx-auto mb-1 h-6 w-6 opacity-50" />
          暂无事件...
        </div>
      </div>
    </div>
  </PanelShell>
</template>
