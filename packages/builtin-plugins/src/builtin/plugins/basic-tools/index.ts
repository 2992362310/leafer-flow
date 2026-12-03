import type { EditorPluginModule } from "@leafer-flow/core/api/plugin";
import { toolDefinitions } from "@leafer-flow/core/tool-definitions";
import { createToolContribution } from "../../tools/create-tool-contribution";
import { listBasicToolLabels } from "../../tools/tool-preview";

const PLUGIN_ID = "leafer-flow.basic-tools";

export const basicToolsPlugin: EditorPluginModule = {
  manifest: {
    id: PLUGIN_ID,
    name: "基础绘制工具",
    version: "1.0.0",
    description: "提供选择外的基础绘制工具，如矩形、圆形、文本、连接线、自由绘制与布局容器/弧形文字/泳道。",
    category: "tool",
    capabilities: ["tool"],
    enabledByDefault: true,
  },
  contributes: {
    tools: listBasicToolLabels(),
  },
  activate(ctx) {
    toolDefinitions
      .filter((definition) =>
        definition.library?.groupId === "basic" ||
        definition.library?.groupId === "layout" ||
        !definition.library,
      )
      .forEach((definition, index) => {
        ctx.editor.registerTool(createToolContribution(definition, PLUGIN_ID, index));
      });
  },
};
