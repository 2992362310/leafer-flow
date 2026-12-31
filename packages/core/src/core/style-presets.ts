import type Editor from "../editor";
import { WHITEBOARD } from "./whiteboard-palette";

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

/** Restrained modern tints: semantic presets stay soft and readable on white cards. */
export const stylePresets: StylePreset[] = [
  {
    id: "default",
    label: "默认",
    fill: WHITEBOARD.paper,
    stroke: WHITEBOARD.border,
    text: WHITEBOARD.ink,
    strokeWidth: WHITEBOARD.strokeWidth,
  },
  {
    id: "blue",
    label: "主流程",
    fill: WHITEBOARD.accentSoft,
    stroke: "#a5b4fc",
    text: "#312e81",
    strokeWidth: WHITEBOARD.strokeWidth,
    connectorStroke: WHITEBOARD.accent,
  },
  {
    id: "success",
    label: "完成",
    fill: "#f0fdf4",
    stroke: "#86efac",
    text: "#166534",
    strokeWidth: WHITEBOARD.strokeWidth,
    connectorStroke: "#4ade80",
  },
  {
    id: "warning",
    label: "注意",
    fill: "#fffbeb",
    stroke: "#fcd34d",
    text: "#92400e",
    strokeWidth: WHITEBOARD.strokeWidth,
    connectorStroke: "#fbbf24",
    dashPattern: [6, 4],
  },
  {
    id: "danger",
    label: "强调",
    fill: "#fef2f2",
    stroke: "#fca5a5",
    text: "#991b1b",
    strokeWidth: WHITEBOARD.strokeWidth + 0.5,
    connectorStroke: "#f87171",
  },
  {
    id: "data",
    label: "数据",
    fill: WHITEBOARD.surface,
    stroke: "#94a3b8",
    text: "#334155",
    strokeWidth: WHITEBOARD.strokeWidth,
    connectorStroke: "#94a3b8",
  },
  {
    id: "note",
    label: "注释",
    fill: WHITEBOARD.surface,
    stroke: WHITEBOARD.border,
    text: WHITEBOARD.inkMuted,
    strokeWidth: 1,
    connectorStroke: WHITEBOARD.borderStrong,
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
