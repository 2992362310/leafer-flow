import { ACTION_NAME, TOOL_NAME } from "@leafer-flow/core/constants";
import type { CommandContribution } from "@leafer-flow/core/api/command";
import type { EditorPluginModule } from "@leafer-flow/core/api/plugin";
import type { ToolContribution } from "@leafer-flow/core/api/tool";
import type { ViewControlContribution } from "@leafer-flow/core/api/view-control";
import { doViewAction } from "@leafer-flow/core/action/do-view";
import { getToolShortcutLabel } from "@leafer-flow/core/core/tool-shortcuts";
import { ViewPanTool } from "@leafer-flow/core/tools/view-pan";
import { ViewZoomTool } from "@leafer-flow/core/tools/view-zoom";

const PLUGIN_ID = "leafer-flow.view-controls";

const VIEW_TOOLS: ToolContribution[] = [
  {
    id: TOOL_NAME.PAN,
    label: "自由移动",
    pluginId: PLUGIN_ID,
    order: 1,
    createTool: () => new ViewPanTool(),
    toolbar: {
      groupId: "view",
      groupTitle: "视图工具",
      icon: "pan",
      tip: "自由移动",
      shortcut: getToolShortcutLabel(TOOL_NAME.PAN),
      order: 1,
    },
  },
  {
    id: TOOL_NAME.ZOOM,
    label: "鼠标缩放",
    pluginId: PLUGIN_ID,
    order: 2,
    createTool: () => new ViewZoomTool(),
    toolbar: {
      groupId: "view",
      groupTitle: "视图工具",
      icon: "zoom",
      tip: "鼠标缩放",
      shortcut: getToolShortcutLabel(TOOL_NAME.ZOOM),
      order: 2,
    },
  },
];

const VIEW_ACTIONS = {
  [ACTION_NAME.VIEW_FIT]: "fit",
  [ACTION_NAME.VIEW_CENTER]: "center",
  [ACTION_NAME.ZOOM_IN]: "zoomIn",
  [ACTION_NAME.ZOOM_OUT]: "zoomOut",
  [ACTION_NAME.ZOOM_RESET]: "reset",
} as const;

const VIEW_COMMANDS: CommandContribution[] = Object.entries(VIEW_ACTIONS).map(([id, viewAction]) => ({
  id,
  label: id,
  pluginId: PLUGIN_ID,
  refreshZoom: true,
  run: (editor) => doViewAction(editor, viewAction),
}));

const VIEW_CONTROLS: ViewControlContribution[] = [
  {
    id: "zoom-out",
    label: "缩小",
    command: ACTION_NAME.ZOOM_OUT,
    pluginId: PLUGIN_ID,
    text: "-",
    order: 10,
  },
  {
    id: "zoom-reset",
    label: "恢复 100%",
    command: ACTION_NAME.ZOOM_RESET,
    pluginId: PLUGIN_ID,
    zoomLabel: true,
    order: 20,
  },
  {
    id: "zoom-in",
    label: "放大",
    command: ACTION_NAME.ZOOM_IN,
    pluginId: PLUGIN_ID,
    text: "+",
    order: 30,
  },
  {
    id: "view-fit",
    label: "适应内容",
    command: ACTION_NAME.VIEW_FIT,
    pluginId: PLUGIN_ID,
    icon: "fit",
    order: 40,
  },
  {
    id: "view-center",
    label: "居中内容",
    command: ACTION_NAME.VIEW_CENTER,
    pluginId: PLUGIN_ID,
    icon: "center",
    order: 50,
  },
];

export const viewControlsPlugin: EditorPluginModule = {
  manifest: {
    id: PLUGIN_ID,
    name: "视图控件",
    version: "1.0.0",
    description: "提供自由移动、鼠标缩放，以及缩放、适应内容和居中内容等底部视图控件。",
    category: "panel",
    capabilities: ["tool", "command", "view-control"],
    enabledByDefault: true,
  },
  contributes: {
    tools: ["自由移动", "鼠标缩放"],
    commands: ["缩小", "恢复 100%", "放大", "适应内容", "居中内容"],
    viewControls: ["缩小", "恢复 100%", "放大", "适应内容", "居中内容"],
  },
  activate(ctx) {
    VIEW_TOOLS.forEach((tool) => ctx.editor.registerTool(tool));
    VIEW_COMMANDS.forEach((command) => ctx.editor.commands.register(command));
    VIEW_CONTROLS.forEach((control) => ctx.editor.viewControls.register(control));
  },
};
