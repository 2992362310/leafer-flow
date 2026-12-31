import type Editor from "../editor";
import { WHITEBOARD } from "./whiteboard-palette";

const { ink, inkMuted, accent, strokeWidth } = WHITEBOARD;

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

/** Presets vary by line weight and emphasis, not by pastel fills or rainbow strokes. */
export const stylePresets: StylePreset[] = [
  {
    id: "default",
    label: "默认",
    fill: WHITEBOARD.paper,
    stroke: ink,
    text: ink,
    strokeWidth,
  },
  {
    id: "blue",
    label: "主流程",
    fill: WHITEBOARD.paper,
    stroke: ink,
    text: ink,
    strokeWidth: strokeWidth + 0.5,
    connectorStroke: ink,
  },
  {
    id: "success",
    label: "完成",
    fill: WHITEBOARD.paper,
    stroke: inkMuted,
    text: ink,
    strokeWidth,
    connectorStroke: inkMuted,
  },
  {
    id: "warning",
    label: "注意",
    fill: WHITEBOARD.paper,
    stroke: ink,
    text: ink,
    strokeWidth,
    connectorStroke: inkMuted,
    dashPattern: [6, 4],
  },
  {
    id: "danger",
    label: "强调",
    fill: WHITEBOARD.paper,
    stroke: accent,
    text: ink,
    strokeWidth: strokeWidth + 0.5,
    connectorStroke: accent,
  },
  {
    id: "data",
    label: "数据",
    fill: WHITEBOARD.paper,
    stroke: inkMuted,
    text: ink,
    strokeWidth: strokeWidth + 0.5,
    connectorStroke: inkMuted,
  },
  {
    id: "note",
    label: "注释",
    fill: WHITEBOARD.paper,
    stroke: inkMuted,
    text: inkMuted,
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
