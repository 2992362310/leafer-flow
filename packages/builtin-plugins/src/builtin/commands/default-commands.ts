import { ACTION_NAME, BUILTIN_PLUGIN_ID } from "@leafer-flow/core/constants";
import { clientToPagePoint } from "@leafer-flow/core/utils/selection";
import type { CommandContribution } from "@leafer-flow/core/api/command";
import type Editor from "@leafer-flow/core/editor";
import { type IUI } from "leafer";
import { Connector } from "@leafer-flow/core/core/connector";
import { doAlign } from "@leafer-flow/core/action/do-align";
import { doClear } from "@leafer-flow/core/action/do-clear";
import {
  doCopy,
  doCut,
  doPaste,
  doDuplicate,
  doPasteAt,
  doRepeatDuplicate,
} from "@leafer-flow/core/action/do-clipboard";
import { doAddConnectorLabel } from "@leafer-flow/core/action/do-connector-label";
import { doConnectorToFront } from "@leafer-flow/core/action/do-connector-layer";
import { doRemoveConnectorWaypoint, doRemoveConnectorWaypoints } from "@leafer-flow/core/action/do-connector-waypoint";
import { doDelete } from "@leafer-flow/core/action/do-delete";
import { doFlip } from "@leafer-flow/core/action/do-flip";
import { doFormatPainterCopy, doFormatPainterApply } from "@leafer-flow/core/action/do-format-painter";
import { doGroup } from "@leafer-flow/core/action/do-group";
import { doImage, doVideo, doAudio } from "@leafer-flow/core/action/do-media";
import { doImportSVG } from "@leafer-flow/core/action/do-svg-import";
import { doLayer, doToggleLock, doToggleVisible, doUnlockAll, doUnlockAtCursor } from "@leafer-flow/core/action/do-layer";
import { doMoveLayer, type MoveLayerPayload } from "@leafer-flow/core/action/do-move-layer";
import { doNudge } from "@leafer-flow/core/action/do-nudge";
import { doRedo } from "@leafer-flow/core/action/do-redo";
import { doSelectAll } from "@leafer-flow/core/action/do-select-all";
import { doSelectByType } from "@leafer-flow/core/action/do-select-by-type";
import { doUndo } from "@leafer-flow/core/action/do-undo";
import { doUnGroup } from "@leafer-flow/core/action/do-ungroup";
import {
  CONNECTOR_ROUTE_OPTIONS,
  getSnapEnabled,
  setSnapEnabled,
  type ConnectorRouteType,
} from "@leafer-flow/core/core/drawing-settings";
import { normalizeConnectorPortGridStep } from "@leafer-flow/core/core/connector-workbench-settings";
import { dispatchPanelToggle } from "@leafer-flow/core/api/panel-toggle";

function getSelectedConnectors(editor: Editor): Connector[] {
  return ((editor.app.editor.list as IUI[] | undefined) ?? []).filter(
    (item): item is Connector => item instanceof Connector,
  );
}

function collectAllConnectors(nodes: IUI[] | undefined, output: Connector[] = []): Connector[] {
  for (const node of nodes ?? []) {
    if (node instanceof Connector) output.push(node);
    else collectAllConnectors((node as IUI & { children?: IUI[] }).children, output);
  }
  return output;
}

function applyRouteTypeToSelection(editor: Editor, routeType: ConnectorRouteType) {
  editor.documentCommands.updateSettings({ connectorRouteType: routeType });
  const selectedConnectors = getSelectedConnectors(editor);
  if (selectedConnectors.length === 0) return 0;
  editor.documentCommands.updatePresentation(
    selectedConnectors.map((connector) => editor.renderer.getId(connector)),
    { route_type: routeType },
  );
  return selectedConnectors.length;
}

const ROUTE_LABELS = new Map(
  CONNECTOR_ROUTE_OPTIONS.map((option) => [option.value, option.label] as const),
);

const ROUTE_COMMANDS: Array<{
  id: string;
  label: string;
  type: ConnectorRouteType;
}> = [
  { id: ACTION_NAME.CONNECTOR_ROUTE_ORTHOGONAL, label: "连线样式-直角", type: "orthogonal" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_BEZIER, label: "连线样式-曲线", type: "bezier" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_STRAIGHT, label: "连线样式-直线", type: "straight" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_ELBOW, label: "连线样式-肘形", type: "elbow" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_ARC, label: "连线样式-圆弧", type: "arc" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_SMOOTH, label: "连线样式-平滑", type: "smooth" },
  { id: ACTION_NAME.CONNECTOR_ROUTE_CUSTOM, label: "连线样式-自定义", type: "custom" },
];

const ROUTE_COMMAND_CONTRIBUTIONS: CommandContribution[] = ROUTE_COMMANDS.map((entry) => ({
  id: entry.id,
  label: entry.label,
  pluginId: BUILTIN_PLUGIN_ID,
  warning: false,
  run: (editor) => {
    const affected = applyRouteTypeToSelection(editor, entry.type);
    const base = `连线样式已切换为${ROUTE_LABELS.get(entry.type) ?? entry.type}`;
    return {
      success: true,
      message: affected > 0 ? `${base}（已应用 ${affected} 条选中连线）` : base,
    };
  },
}));

const PORT_GRID_COMMAND: CommandContribution = {
  id: ACTION_NAME.SET_CONNECTOR_PORT_GRID,
  label: "设置连线端点网格",
  pluginId: BUILTIN_PLUGIN_ID,
  warning: false,
  run: (editor, payload) => {
    const step = Number((payload as { step?: number } | undefined)?.step);
    if (!Number.isFinite(step)) return { success: false, message: "无效的端点网格" };
    const applied = normalizeConnectorPortGridStep(step);
    editor.documentCommands.updateSettings({ connectorPortGridStep: applied });
    return { success: true, message: `端点网格已设为 ${applied.toFixed(3)}` };
  },
};

const CORE_COMMANDS: CommandContribution[] = [
  {
    id: ACTION_NAME.CLEAR_CANVAS,
    label: "清空画布",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    run: doClear,
  },
  { id: ACTION_NAME.UNDO, label: "撤销", pluginId: BUILTIN_PLUGIN_ID, run: doUndo },
  { id: ACTION_NAME.REDO, label: "重做", pluginId: BUILTIN_PLUGIN_ID, run: doRedo },
  { id: ACTION_NAME.DELETE, label: "删除", pluginId: BUILTIN_PLUGIN_ID, run: doDelete },
  { id: ACTION_NAME.GROUP, label: "组合", pluginId: BUILTIN_PLUGIN_ID, run: doGroup },
  {
    id: ACTION_NAME.UNGROUP,
    label: "取消组合",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doUnGroup,
  },
  { id: ACTION_NAME.COPY, label: "复制", pluginId: BUILTIN_PLUGIN_ID, run: doCopy },
  { id: ACTION_NAME.CUT, label: "剪切", pluginId: BUILTIN_PLUGIN_ID, run: doCut },
  { id: ACTION_NAME.PASTE, label: "粘贴", pluginId: BUILTIN_PLUGIN_ID, run: doPaste },
  {
    id: ACTION_NAME.PASTE_AT_CURSOR,
    label: "粘贴到指定位置",
    pluginId: BUILTIN_PLUGIN_ID,
    match: parsePasteAtCursor,
    run: (currentEditor, payload) => {
      const point = payload as { x: number; y: number } | undefined;
      if (!point) return { success: false, message: "无效的粘贴位置" };
      // Context menu supplies browser client coordinates; convert to page/document coordinates.
      const target = clientToPagePoint(currentEditor.app, point.x, point.y);
      return doPasteAt(currentEditor, target.x, target.y);
    },
  },
  { id: ACTION_NAME.DUPLICATE, label: "原位复制", pluginId: BUILTIN_PLUGIN_ID, run: doDuplicate },
  {
    id: ACTION_NAME.REPEAT_DUPLICATE,
    label: "递增复制（排成一排）",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (currentEditor) => doRepeatDuplicate(currentEditor),
  },
  {
    id: ACTION_NAME.ADD_CONNECTOR_LABEL,
    label: "添加连接线标签",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doAddConnectorLabel,
  },
  {
    id: ACTION_NAME.ADD_CONNECTOR_WAYPOINT,
    label: "添加连接线中间点",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    run: (currentEditor) => {
      // 默认在连接线中点添加 waypoint
      const selected = currentEditor.app.editor.list as IUI[];
      const connector = selected.find((el) => el instanceof Connector) as Connector | undefined;
      if (!connector) return { success: false, message: "请先选择一条连接线" };
      const points = connector.getPoints();
      if (!points?.from || !points?.to) return { success: false, message: "无法获取连接线端点" };
      const mid = { x: (points.from.x + points.to.x) / 2, y: (points.from.y + points.to.y) / 2 };
      currentEditor.documentCommands.addConnectorWaypoint(currentEditor.renderer.getId(connector), mid);
      return { success: true, message: "已添加中间点" };
    },
  },
  {
    id: ACTION_NAME.REMOVE_CONNECTOR_WAYPOINTS,
    label: "移除连接线中间点",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    run: doRemoveConnectorWaypoints,
  },
  {
    id: ACTION_NAME.REMOVE_CONNECTOR_WAYPOINT,
    label: "移除最后一个连接线中间点",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    run: (currentEditor, payload) => {
      const index = (payload as { index?: number } | undefined)?.index;
      return doRemoveConnectorWaypoint(currentEditor, index);
    },
  },
  {
    id: ACTION_NAME.SELECT_ALL,
    label: "全选",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doSelectAll,
  },
  {
    id: ACTION_NAME.CONNECTORS_TO_FRONT,
    label: "连接线置顶",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doConnectorToFront,
  },
  {
    id: ACTION_NAME.FIND,
    label: "搜索",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "canvas-search",
    run: (editor) => {
      dispatchPanelToggle(editor, "canvas-search");
      return { success: true, message: "已打开搜索" };
    },
  },
  {
    id: "toggleLayerPanel",
    label: "元素面板",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "layer-panel",
    run: (editor) => {
      dispatchPanelToggle(editor, "layer-panel");
      return { success: true, message: "已切换元素面板" };
    },
  },
  {
    id: "togglePluginMarket",
    label: "插件市场",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "plugin-market",
    run: (editor) => {
      dispatchPanelToggle(editor, "plugin-market");
      return { success: true, message: "已切换插件市场" };
    },
  },
  {
    id: "toggleTemplateMarket",
    label: "模板市场",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "template-market",
    run: (editor) => {
      dispatchPanelToggle(editor, "template-market");
      return { success: true, message: "已切换模板市场" };
    },
  },
  {
    id: "toggleHistoryPanel",
    label: "历史面板",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "history-panel",
    run: (editor) => {
      dispatchPanelToggle(editor, "history-panel");
      return { success: true, message: "已切换历史面板" };
    },
  },
  {
    id: "toggleShortcutHelp",
    label: "快捷键帮助",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "shortcut-help",
    run: (editor) => {
      dispatchPanelToggle(editor, "shortcut-help");
      return { success: true, message: "" };
    },
  },
  {
    id: "toggleAlignPanel",
    label: "对齐与分布",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "align-panel",
    run: (editor) => {
      dispatchPanelToggle(editor, "align-panel");
      return { success: true, message: "已切换对齐与分布" };
    },
  },
  {
    id: "toggleConnectorPanel",
    label: "连线中心",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "connector-panel",
    run: (editor) => {
      dispatchPanelToggle(editor, "connector-panel");
      return { success: true, message: "已切换连线中心" };
    },
  },
  {
    id: "openConnectorPanel",
    label: "打开连线中心",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    panelId: "connector-panel",
    run: (editor) => {
      editor.panels.request("connector-panel", "open");
      return { success: true, message: "已打开连线中心" };
    },
  },
  ...ROUTE_COMMAND_CONTRIBUTIONS,
  PORT_GRID_COMMAND,
  {
    id: ACTION_NAME.INSERT_IMAGE,
    label: "插入图片",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doImage,
  },
  {
    id: ACTION_NAME.INSERT_VIDEO,
    label: "插入视频",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doVideo,
  },
  {
    id: ACTION_NAME.INSERT_AUDIO,
    label: "插入音频",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doAudio,
  },
  {
    id: ACTION_NAME.IMPORT_SVG,
    label: "导入 SVG",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doImportSVG,
  },
  {
    id: ACTION_NAME.FLIP_HORIZONTAL,
    label: "水平翻转",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (editor) => doFlip(editor, "x"),
  },
  {
    id: ACTION_NAME.FLIP_VERTICAL,
    label: "垂直翻转",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (editor) => doFlip(editor, "y"),
  },
  {
    id: ACTION_NAME.SELECT_BY_TYPE,
    label: "选择同类型元素",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doSelectByType,
  },
  {
    id: ACTION_NAME.FORMAT_PAINTER_COPY,
    label: "复制样式",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doFormatPainterCopy,
  },
  {
    id: ACTION_NAME.FORMAT_PAINTER_APPLY,
    label: "应用样式",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doFormatPainterApply,
  },
  {
    id: ACTION_NAME.SELECT_ALL_CONNECTORS,
    label: "选中全部连线",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    run: (editor) => {
      const connectors = collectAllConnectors(editor.app.tree.children as IUI[] | undefined);
      if (connectors.length === 0) {
        return { success: false, message: "画布中没有连线" };
      }
      editor.app.editor.select(connectors);
      return { success: true, message: `已选中 ${connectors.length} 条连线` };
    },
  },
];

const ALIGN_ACTIONS = [
  ACTION_NAME.ALIGN_LEFT,
  ACTION_NAME.ALIGN_CENTER,
  ACTION_NAME.ALIGN_RIGHT,
  ACTION_NAME.ALIGN_TOP,
  ACTION_NAME.ALIGN_MIDDLE,
  ACTION_NAME.ALIGN_BOTTOM,
  ACTION_NAME.DISTRIBUTE_HORIZONTAL,
  ACTION_NAME.DISTRIBUTE_VERTICAL,
  ACTION_NAME.ALIGN_CANVAS_CENTER,
  ACTION_NAME.ALIGN_CANVAS_MIDDLE,
  ACTION_NAME.DISTRIBUTE_HORIZONTAL_EVEN,
  ACTION_NAME.DISTRIBUTE_VERTICAL_EVEN,
  ACTION_NAME.MATCH_WIDTH,
  ACTION_NAME.MATCH_HEIGHT,
] as const;

const LAYER_ACTIONS = {
  [ACTION_NAME.BRING_FORWARD]: "bringForward",
  [ACTION_NAME.SEND_BACKWARD]: "sendBackward",
  [ACTION_NAME.BRING_TO_FRONT]: "bringToFront",
  [ACTION_NAME.SEND_TO_BACK]: "sendToBack",
} as const;

type NudgePayload = {
  x: number;
  y: number;
};

type UnlockAtCursorPayload = {
  x: number;
  y: number;
};

export function registerDefaultCommands(editor: Editor) {
  CORE_COMMANDS.forEach((command) => editor.commands.register(command));

  ALIGN_ACTIONS.forEach((action) => {
    editor.commands.register({
      id: action,
      label: action,
      pluginId: BUILTIN_PLUGIN_ID,
      run: (currentEditor) => doAlign(currentEditor, action),
    });
  });

  Object.entries(LAYER_ACTIONS).forEach(([id, layerAction]) => {
    editor.commands.register({
      id,
      label: id,
      pluginId: BUILTIN_PLUGIN_ID,
      run: (currentEditor) => doLayer(currentEditor, layerAction),
    });
  });

  editor.commands.register({
    id: ACTION_NAME.LOCK_SELECTED,
    label: "锁定选中元素",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (currentEditor) => doToggleLock(currentEditor, true),
  });

  editor.commands.register({
    id: ACTION_NAME.UNLOCK_SELECTED,
    label: "解锁选中元素",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (currentEditor) => doToggleLock(currentEditor, false),
  });

  editor.commands.register({
    id: ACTION_NAME.UNLOCK_ALL,
    label: "解锁所有元素",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doUnlockAll,
  });

  editor.commands.register<UnlockAtCursorPayload>({
    id: ACTION_NAME.UNLOCK_AT_CURSOR,
    label: "解锁此元素",
    pluginId: BUILTIN_PLUGIN_ID,
    match: parseUnlockAtCursor,
    run: (currentEditor, payload) =>
      doUnlockAtCursor(currentEditor, payload?.x ?? 0, payload?.y ?? 0),
  });

  editor.commands.register({
    id: ACTION_NAME.TOGGLE_VISIBLE,
    label: "切换可见性",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (currentEditor) => {
      const selected = currentEditor.app.editor.list || [];
      return doToggleVisible(
        currentEditor,
        selected.some((item) => !item.visible),
      );
    },
  });

  editor.commands.register<MoveLayerPayload>({
    id: ACTION_NAME.MOVE_LAYER,
    label: "移动图层",
    pluginId: BUILTIN_PLUGIN_ID,
    run: doMoveLayer,
  });

  editor.commands.register<boolean>({
    id: ACTION_NAME.TOGGLE_SNAP,
    label: "切换吸附",
    pluginId: BUILTIN_PLUGIN_ID,
    warning: false,
    match: (action) => {
      const match = /^toggleSnap:(true|false)$/.exec(action);
      return match ? match[1] === "true" : null;
    },
    run: (currentEditor, payload) => {
      const next = typeof payload === "boolean" ? payload : !getSnapEnabled();
      setSnapEnabled(next);
      currentEditor.snap?.enable(next);
      return { success: true, message: next ? "已开启吸附" : "已关闭吸附" };
    },
  });

  editor.commands.register<NudgePayload>({
    id: "nudge",
    label: "微移选中元素",
    pluginId: BUILTIN_PLUGIN_ID,
    match: parseNudgeAction,
    run: (currentEditor, payload) => doNudge(currentEditor, payload?.x ?? 0, payload?.y ?? 0),
  });

  editor.commands.register<{
    commands: Array<{ id: string; payload?: unknown }>;
    atomic?: boolean;
    stopOnError?: boolean;
  }>({
    id: "batch.execute",
    label: "批量执行命令",
    pluginId: BUILTIN_PLUGIN_ID,
    run: (currentEditor, payload) => {
      if (!payload || !Array.isArray(payload.commands)) {
        return { success: false, message: "无效的批处理命令" };
      }
      return currentEditor.commands.executeBatch(payload.commands, {
        atomic: payload.atomic,
        stopOnError: payload.stopOnError,
      });
    },
  });
}

function parseNudgeAction(action: string): NudgePayload | null {
  const match = /^(nudgeLeft|nudgeRight|nudgeUp|nudgeDown)(?::(\d+))?$/.exec(action);
  if (!match) return null;

  const direction = match[1];
  const step = Number(match[2] || 1);
  return {
    x: direction === "nudgeLeft" ? -step : direction === "nudgeRight" ? step : 0,
    y: direction === "nudgeUp" ? -step : direction === "nudgeDown" ? step : 0,
  };
}

function parsePasteAtCursor(action: string): { x: number; y: number } | null {
  const match = /^pasteAtCursor:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(action);
  if (!match) return null;
  return { x: Number(match[1]), y: Number(match[2]) };
}

function parseUnlockAtCursor(action: string): UnlockAtCursorPayload | null {
  const match = /^unlockAtCursor:(\d+),(\d+)$/.exec(action);
  if (!match) return null;
  return { x: Number(match[1]), y: Number(match[2]) };
}
