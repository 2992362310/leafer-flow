<script setup lang="ts">
import { computed } from "vue";
import type { Editor } from "@leafer-flow/core";
import type { PanelContribution } from "@leafer-flow/core/api/panel";
import { usePanelDock } from "@leafer-flow/ui/composables";
import { resolvePanelDefs, type PanelContext, type PageState } from "./lib";

const props = defineProps<{
  editor: Editor | undefined;
  state: PageState;
  panels: PanelContribution[];
}>();

const panelDock = usePanelDock();
const panelDefs = computed(() => resolvePanelDefs(props.panels));

const panelContext = computed<PanelContext>(() => ({
  editor: props.editor,
  panelDock: {
    isPanelVisible: panelDock.isPanelVisible,
    closePanel: panelDock.closePanel,
  },
  diagramLintIssues: props.state.diagramLintIssues.value,
  diagramLintGeneratedAt: props.state.diagramLintGeneratedAt.value,
  onPluginMarketChanged: () => {
    window.dispatchEvent(new CustomEvent("leafer-flow:plugin-market-changed"));
  },
}));
</script>

<template>
  <template v-for="def in panelDefs" :key="def.id">
    <!-- 注册后即挂载，显隐由各面板内部的 PanelShell 处理，避免草稿与连接状态丢失。 -->
    <component :is="def.component" v-if="def.shouldMount(panelContext)" :key="def.id"
      v-bind="def.getBindings(panelContext)" v-on="def.getListeners?.(panelContext) ?? {}" />
  </template>
</template>
