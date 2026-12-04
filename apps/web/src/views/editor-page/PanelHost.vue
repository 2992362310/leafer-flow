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
    <component :is="def.component" v-if="def.shouldMount(panelContext)" v-bind="def.getBindings(panelContext)"
      v-on="def.getListeners?.(panelContext) ?? {}" />
  </template>
</template>
