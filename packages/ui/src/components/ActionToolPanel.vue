<script setup lang="ts">
import type { IconName } from "../assets/icons";
import type { Editor } from "@leafer-flow/core";
import type { PanelId } from "@leafer-flow/core/api/panel";
import PanelShell from "./PanelShell.vue";
import type { ActionToolPanelSection } from "../builtin/action-tool-panels";

const props = withDefaults(
  defineProps<{
    editor?: Editor;
    panelId: PanelId;
    title: string;
    icon: IconName;
    layout?: "list" | "grid";
    sections: ActionToolPanelSection[];
    width?: number;
  }>(),
  {
    layout: "list",
    width: 288,
  },
);

const initialPosition = { x: Math.max(window.innerWidth - props.width - 24, 24), y: 120 };

async function runCommand(command: string) {
  if (!props.editor) return;
  await props.editor.commands.execute(command);
}
</script>

<template>
  <PanelShell :panel-id="panelId" :title="title" :icon="icon" :width="width" :float-width="width"
    :max-height="'min(70vh, 28rem)'" :panel-width="width" :panel-height="420"
    :initial-position="initialPosition">
    <div class="space-y-3 p-3">
      <section v-for="(section, index) in sections" :key="`${section.title ?? 's'}-${index}`">
        <div v-if="section.title" class="mb-1.5 text-[11px] font-semibold tracking-wide text-base-content/55">
          {{ section.title }}
        </div>

        <div v-if="layout === 'grid'" class="grid grid-cols-3 gap-1.5">
          <button
            v-for="item in section.items" :key="item.id"
            class="btn btn-sm h-auto min-h-12 flex-col gap-1 px-1 py-1.5 font-normal"
            :class="
              item.danger
                ? 'btn-error bg-red-50 hover:bg-red-100 border-none text-red-500'
                : 'btn-ghost bg-base-200/45 hover:bg-base-200'
            "
            @click="runCommand(item.command)"
          >
            <Icon :name="item.icon ?? icon" class="h-4 w-4 shrink-0" />
            <span class="text-[10px] leading-tight text-center whitespace-normal">
              {{ item.label }}
            </span>
          </button>
        </div>

        <div v-else class="flex flex-col gap-1.5">
          <button
            v-for="item in section.items" :key="item.id"
            class="btn btn-sm h-9 justify-start gap-2 px-2.5 font-normal"
            :class="
              item.danger
                ? 'btn-error bg-red-50 hover:bg-red-100 border-none text-red-500'
                : 'btn-ghost bg-base-200/45 hover:bg-base-200'
            "
            @click="runCommand(item.command)"
          >
            <Icon :name="item.icon ?? icon" class="h-4 w-4 shrink-0" />
            <span class="text-xs truncate">{{ item.label }}</span>
          </button>
        </div>
      </section>
    </div>
  </PanelShell>
</template>
