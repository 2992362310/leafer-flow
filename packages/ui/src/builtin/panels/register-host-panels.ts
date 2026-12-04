import { defineAsyncComponent, type Component } from "vue";
import type Editor from "@leafer-flow/core/editor";
import { BUILTIN_PLUGIN_ID } from "@leafer-flow/core/constants";

import { ALIGN_PANEL_SECTIONS } from "../action-tool-panels";

export function registerHostPanels(
  editor: Editor,
  marketPanels: { pluginMarket: Component; templateMarket: Component },
) {
  editor.panels.register({
    id: "canvas-search",
    label: "搜索",
    icon: "search",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/CanvasSearch.vue")),
    needsEditor: true,
    order: 10,
  });

  editor.panels.register({
    id: "history-panel",
    label: "历史",
    icon: "history",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/HistoryPanel.vue")),
    needsEditor: true,
    order: 20,
  });

  editor.panels.register({
    id: "plugin-market",
    label: "插件市场",
    icon: "plugin",
    pluginId: BUILTIN_PLUGIN_ID,
    component: marketPanels.pluginMarket,
    needsEditor: false,
    order: 30,
  });

  editor.panels.register({
    id: "shortcut-help",
    label: "快捷键",
    icon: "info",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/ShortcutHelp.vue")),
    needsEditor: false,
    order: 35,
  });

  editor.panels.register({
    id: "drawing-settings",
    label: "绘图设置",
    icon: "settings",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/DrawingSettingsPanel.vue")),
    needsEditor: false,
    order: 36,
  });

  editor.panels.register({
    id: "template-market",
    label: "模板市场",
    icon: "template",
    pluginId: BUILTIN_PLUGIN_ID,
    component: marketPanels.templateMarket,
    needsEditor: true,
    order: 37,
  });

  editor.panels.register({
    id: "align-panel",
    label: "对齐与分布",
    icon: "align_center",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/ActionToolPanel.vue")),
    needsEditor: true,
    order: 40,
    props: {
      panelId: "align-panel",
      title: "对齐与分布",
      icon: "align_center",
      layout: "grid",
      sections: ALIGN_PANEL_SECTIONS,
    },
  });

  editor.panels.register({
    id: "connector-panel",
    label: "连线中心",
    icon: "draw_arrow",
    pluginId: BUILTIN_PLUGIN_ID,
    component: defineAsyncComponent(() => import("../../components/ConnectorPanel.vue")),
    needsEditor: true,
    order: 39,
  });
}
