<script setup lang="ts">
import { computed, toRef } from "vue";
import type { Editor } from "@leafer-flow/core";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import { useEditorPanelState } from "../composables/useEditorPanelState";
import { usePanelController } from "../composables/usePanelController";
import type { PropertyPanelContext } from "@leafer-flow/core/api/property-panel";
import PropertyPanelHost from "./EditorPanel/PropertyPanelHost.vue";
import PanelShell from "./PanelShell.vue";

const props = defineProps<{ editor: Editor | undefined }>();

const panelState = useEditorPanelState({ editor: toRef(props, "editor") });
const panel = usePanelController("property-panel");

const propertyPanelContext = computed<PropertyPanelContext | null>(() => {
  if (!props.editor) return null;

  return {
    editor: props.editor,
    selectedElement: panelState.selectedElement.value,
    selectedElements: panelState.selectedElements.value,
    selectedShape: panelState.selectedShape.value,
    selectedText: panelState.selectedText.value,
    selectedConnector: panelState.selectedConnector.value,
    selectedConnectorLabel: panelState.selectedConnectorLabel.value,
    isMultiSelection: panelState.isMultiSelection.value,
    hasSelection: panelState.hasSelection.value,
    hasSelectedConnector: panelState.hasSelectedConnector.value,
  };
});

const visiblePanels = computed(() => {
  const context = propertyPanelContext.value;
  if (!props.editor || !context) return [];
  return props.editor.propertyPanels.listMatched(context);
});

/**
 * 浮动态只在选中元素时出现（避免常驻空卡片）；
 * 栏内展开态即使没有选中也保留占位提示，用户主动打开时能看到反馈。
 */
const visible = computed(
  () => panel.isVisible.value && (panel.isFlyout.value || panelState.hasSelection.value),
);

/** 翻转只对图形有效，连线由连线中心与属性面板的连线分区处理。 */
const canFlip = computed(() => panelState.hasSelection.value && !panelState.hasSelectedConnector.value);

async function runFlip(command: string) {
  if (!props.editor) return;
  await props.editor.commands.execute(command);
}
</script>

<template>
  <PanelShell v-if="visible" panel-id="property-panel" title="属性" icon="sliders" :width="256" :float-width="256"
    :max-height="'min(70vh, 38rem)'" :panel-width="256" :panel-height="520"
    :initial-position="{ x: 340, y: 110 }" collapsible :collapsed-width="160">
    <div class="p-3 pt-2">
      <div v-if="panelState.isMultiSelection.value" class="alert alert-info py-2 px-3 text-xs">
        已选择 {{ panelState.selectedElements.value.length }} 个元素，可批量修改样式
      </div>

      <div v-if="!panelState.hasSelection.value" class="py-6 text-center text-xs opacity-50">请先选中元素</div>

      <template v-else>
        <div v-if="canFlip" class="mb-2 flex gap-1.5">
          <button class="btn btn-xs btn-ghost bg-base-200/45 hover:bg-base-200 flex-1"
            title="水平翻转选中元素" @click="runFlip(ACTION_NAME.FLIP_HORIZONTAL)">
            <Icon name="flip-horizontal" class="h-3.5 w-3.5" />
            水平翻转
          </button>
          <button class="btn btn-xs btn-ghost bg-base-200/45 hover:bg-base-200 flex-1"
            title="垂直翻转选中元素" @click="runFlip(ACTION_NAME.FLIP_VERTICAL)">
            <Icon name="flip-vertical" class="h-3.5 w-3.5" />
            垂直翻转
          </button>
        </div>

        <PropertyPanelHost v-if="props.editor && propertyPanelContext" :editor="props.editor"
          :context="propertyPanelContext" :panel-state="panelState" :panels="visiblePanels" />
      </template>
    </div>
  </PanelShell>
</template>
