import type Editor from "@leafer-flow/core/editor";
import type { PropertyPanelContext, PropertyPanelContribution } from "@leafer-flow/core/api/property-panel";
import { IMAGE_FILTERS, normalizeImageFilterSettings } from "@leafer-flow/core";
import ConnectorPropertyPanel from "../../components/EditorPanel/builtin/ConnectorPropertyPanel.vue";
import GeometryPanel from "../../components/EditorPanel/builtin/GeometryPropertyPanel.vue";
import ImageFilterPropertyPanel from "../../components/EditorPanel/builtin/ImageFilterPropertyPanel.vue";
import ShapeStylePanel from "../../components/EditorPanel/builtin/ShapeStylePropertyPanel.vue";
import StylePresetPanel from "../../components/EditorPanel/builtin/StylePresetPropertyPanel.vue";
import TextPropertyPanel from "../../components/EditorPanel/builtin/TextPropertyPanel.vue";
import MediaPropertyPanel from "../../components/EditorPanel/builtin/MediaPropertyPanel.vue";

const PLUGIN_ID = "leafer-flow.builtin-core";

function isSingleImage(context: PropertyPanelContext) {
  if (!context.selectedElement || context.isMultiSelection) return false;
  const node = context.editor.document.getNode(context.editor.renderer.getId(context.selectedElement));
  return node?.type === "Image";
}

function isSingleMedia(context: PropertyPanelContext) {
  if (!context.selectedElement || context.isMultiSelection) return false;
  const node = context.editor.document.getNode(context.editor.renderer.getId(context.selectedElement));
  return node?.type === "Video" || node?.type === "Audio";
}

export function registerDefaultPropertyPanels(editor: Editor) {
  const panels: PropertyPanelContribution[] = [
    {
      id: "builtin.style-presets",
      title: "样式预设",
      pluginId: PLUGIN_ID,
      order: 10,
      component: StylePresetPanel,
      hideTitle: true,
      match: (context) => context.hasSelection,
    },
    {
      id: "builtin.geometry",
      title: "位置尺寸",
      pluginId: PLUGIN_ID,
      order: 20,
      component: GeometryPanel,
      match: (context) => context.hasSelection,
    },
    {
      id: "builtin.shape-style",
      title: "形状样式",
      pluginId: PLUGIN_ID,
      order: 30,
      component: ShapeStylePanel,
      match: (context) => Boolean(context.selectedShape),
    },
    {
      id: "builtin.image-filters",
      title: "图片滤镜",
      pluginId: PLUGIN_ID,
      order: 35,
      component: ImageFilterPropertyPanel,
      match: isSingleImage,
    },
    {
      id: "builtin.media",
      title: "媒体播放",
      pluginId: PLUGIN_ID,
      order: 37,
      component: MediaPropertyPanel,
      match: isSingleMedia,
    },
    {
      id: "builtin.connector",
      title: "连接线",
      pluginId: PLUGIN_ID,
      order: 40,
      component: ConnectorPropertyPanel,
      match: (context) => context.hasSelectedConnector,
    },
    {
      id: "builtin.text",
      title: "文本",
      pluginId: PLUGIN_ID,
      order: 50,
      component: TextPropertyPanel,
      match: (context) => Boolean(context.selectedText),
    },
  ];

  panels.forEach((panel) => editor.propertyPanels.register(panel));

  editor.propertyPanels.registerFields({
    id: "builtin.curved-text",
    title: "弧形文字",
    pluginId: PLUGIN_ID,
    order: 55,
    match: (context) => {
      if (!context.selectedElement) return false;
      const id = context.editor.renderer.getId(context.selectedElement);
      return context.editor.document.getNode(id)?.type === "CurvedText";
    },
    fields: [
      {
        key: "text", label: "文字", type: "textarea", order: 10,
        getValue: (context) => String(getLayoutNode(context)?.data.text ?? "弧形文字"),
        setValue: (context, value) => updateLayoutNode(context, { text: String(value) }),
      },
      {
        key: "curvature", label: "弯曲度", type: "number", order: 20, min: -1, max: 1, step: 0.05,
        getValue: (context) => Number(getLayoutNode(context)?.data.curvature ?? 0.6),
        setValue: (context, value) => updateLayoutNode(context, { curvature: Math.min(1, Math.max(-1, Number(value) || 0)) }),
      },
      {
        key: "fontSize", label: "字号", type: "number", order: 30, min: 8, max: 72, step: 1,
        getValue: (context) => Number(getLayoutNode(context)?.data.fontSize ?? 20),
        setValue: (context, value) => updateLayoutNode(context, { fontSize: Math.min(72, Math.max(8, Number(value) || 20)) }),
      },
      {
        key: "letterSpacing", label: "字间距", type: "number", order: 40, min: -4, max: 24, step: 0.5,
        getValue: (context) => Number(getLayoutNode(context)?.data.letterSpacing ?? 0),
        setValue: (context, value) => updateLayoutNode(context, { letterSpacing: Number(value) || 0 }),
      },
      {
        key: "fill", label: "文字色", type: "color", order: 50,
        getValue: (context) => String(getLayoutNode(context)?.data.fill ?? "#1f2937"),
        setValue: (context, value) => updateLayoutNode(context, { fill: String(value) }),
      },
    ],
  });

  editor.propertyPanels.registerFields({
    id: "builtin.flow-container",
    title: "布局容器",
    pluginId: PLUGIN_ID,
    order: 56,
    match: (context) => getLayoutNode(context)?.type === "Flow",
    fields: [
      {
        key: "flow", label: "排列方向", type: "select", order: 10,
        options: [{ label: "纵向", value: "y" }, { label: "横向", value: "x" }],
        getValue: (context) => getLayoutNode(context)?.data.flow ?? "y",
        setValue: (context, value) => updateLayoutNode(context, { flow: value === "x" ? "x" : "y" }),
      },
      {
        key: "gap", label: "子项间距", type: "number", order: 20, min: 0, max: 120, step: 1,
        getValue: (context) => Number(getLayoutNode(context)?.data.gap ?? 12),
        setValue: (context, value) => updateLayoutNode(context, { gap: Math.max(0, Number(value) || 0) }),
      },
      {
        key: "padding", label: "内边距", type: "number", order: 30, min: 0, max: 120, step: 1,
        getValue: (context) => Number(getLayoutNode(context)?.data.padding ?? 16),
        setValue: (context, value) => updateLayoutNode(context, { padding: Math.max(0, Number(value) || 0) }),
      },
    ],
  });

  editor.propertyPanels.registerFields({
    id: "builtin.swimlane",
    title: "泳道",
    pluginId: PLUGIN_ID,
    order: 57,
    match: (context) => getLayoutNode(context)?.type === "Swimlane",
    fields: [
      {
        key: "swimlaneDirection", label: "泳道方向", type: "select", order: 10,
        options: [{ label: "横向泳道", value: "x" }, { label: "纵向泳道", value: "y" }],
        getValue: (context) => getLayoutNode(context)?.data.swimlaneDirection ?? "x",
        setValue: (context, value) => updateLayoutNode(context, { swimlaneDirection: value === "y" ? "y" : "x" }),
      },
      {
        key: "swimlaneLaneCount", label: "泳道数量", type: "number", order: 20, min: 1, max: 12, step: 1,
        getValue: (context) => Number(getLayoutNode(context)?.data.swimlaneLaneCount ?? 3),
        setValue: (context, value) => updateLayoutNode(context, { swimlaneLaneCount: Math.min(12, Math.max(1, Math.round(Number(value) || 1))) }),
      },
      {
        key: "swimlaneHeaderSize", label: "标题宽度", type: "number", order: 30, min: 16, max: 160, step: 1,
        getValue: (context) => Number(getLayoutNode(context)?.data.swimlaneHeaderSize ?? 32),
        setValue: (context, value) => updateLayoutNode(context, { swimlaneHeaderSize: Math.min(160, Math.max(16, Number(value) || 32)) }),
      },
    ],
  });

  function getLayoutNode(context: PropertyPanelContext) {
    const element = context.selectedElement;
    if (!element) return undefined;
    return context.editor.document.getNode(context.editor.renderer.getId(element));
  }

  function updateLayoutNode(context: PropertyPanelContext, patch: import("@leafer-flow/core").JsonObject) {
    const element = context.selectedElement;
    if (!element) return;
    const id = context.editor.renderer.getId(element);
    context.editor.documentCommands.updateNode(id, patch);
  }
}
