import type Editor from "../editor";
import { WHITEBOARD } from "./whiteboard-palette";

const { ink, inkMuted, strokeWidth, families } = WHITEBOARD;

export type StylePresetId = "default" | "blue" | "success" | "warning" | "danger" | "data" | "note";

export interface StylePreset {
  id: StylePresetId;
  label: string;
  fill: string;
  stroke: string;
  text: string;
  strokeWidth: number;
  connectorStroke?: string;
  dashPattern?: number[];
}

export const stylePresets: StylePreset[] = [
  {
    id: "default",
    label: "默认",
    fill: families.neutral.fill,
    stroke: families.neutral.stroke,
    text: ink,
    strokeWidth,
  },
  {
    id: "blue",
    label: "蓝色流程",
    fill: families.dustyBlue.fill,
    stroke: families.dustyBlue.stroke,
    text: ink,
    strokeWidth,
    connectorStroke: families.dustyBlue.stroke,
  },
  {
    id: "success",
    label: "成功",
    fill: families.sage.fill,
    stroke: families.sage.stroke,
    text: ink,
    strokeWidth,
    connectorStroke: families.sage.stroke,
  },
  {
    id: "warning",
    label: "警告",
    fill: families.honey.fill,
    stroke: families.honey.stroke,
    text: ink,
    strokeWidth,
    connectorStroke: families.honey.stroke,
  },
  {
    id: "danger",
    label: "危险",
    fill: families.terracotta.fill,
    stroke: families.terracotta.stroke,
    text: ink,
    strokeWidth,
    connectorStroke: families.terracotta.stroke,
  },
  {
    id: "data",
    label: "数据",
    fill: families.teal.fill,
    stroke: families.teal.stroke,
    text: ink,
    strokeWidth,
    connectorStroke: families.teal.stroke,
  },
  {
    id: "note",
    label: "注释",
    fill: families.neutral.fill,
    stroke: inkMuted,
    text: ink,
    strokeWidth: 1,
    connectorStroke: inkMuted,
    dashPattern: [8, 6],
  },
];

export function applyStylePreset(editor: Editor, presetId: StylePresetId) {
  const preset = stylePresets.find((item) => item.id === presetId);
  if (!preset) return { success: false, message: "未找到样式预设" };

  const selected = editor.app.editor.list || [];
  if (!selected.length) return { success: false, message: "请先选择元素" };

  editor.documentCommands.updatePresentation(selected.map((element) => editor.renderer.getId(element)), {
    fill: preset.fill,
    stroke: preset.connectorStroke ?? preset.stroke,
    stroke_width: preset.strokeWidth,
    opacity: 1,
    text_color: preset.text,
    ...(preset.dashPattern ? { dash_pattern: preset.dashPattern } : {}),
  });
  return { success: true, message: `已应用样式：${preset.label}` };
}
