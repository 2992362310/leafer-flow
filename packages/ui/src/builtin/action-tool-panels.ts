import type { IconName } from "../assets/icons";
import { ACTION_NAME } from "@leafer-flow/core/constants";

export interface ActionToolPanelItem {
  id: string;
  label: string;
  command: string;
  icon?: IconName;
  danger?: boolean;
}

export interface ActionToolPanelSection {
  title?: string;
  items: ActionToolPanelItem[];
}

export const ALIGN_PANEL_SECTIONS: ActionToolPanelSection[] = [
  {
    title: "对齐",
    items: [
      { id: "align-left", command: ACTION_NAME.ALIGN_LEFT, icon: "align_left", label: "左对齐" },
      {
        id: "align-center",
        command: ACTION_NAME.ALIGN_CENTER,
        icon: "align_center",
        label: "水平居中",
      },
      { id: "align-right", command: ACTION_NAME.ALIGN_RIGHT, icon: "align_right", label: "右对齐" },
      { id: "align-top", command: ACTION_NAME.ALIGN_TOP, icon: "align_top", label: "顶部对齐" },
      {
        id: "align-middle",
        command: ACTION_NAME.ALIGN_MIDDLE,
        icon: "align_middle",
        label: "垂直居中",
      },
      {
        id: "align-bottom",
        command: ACTION_NAME.ALIGN_BOTTOM,
        icon: "align_bottom",
        label: "底部对齐",
      },
      {
        id: "align-canvas-center",
        command: ACTION_NAME.ALIGN_CANVAS_CENTER,
        icon: "align_center",
        label: "相对画布水平居中",
      },
      {
        id: "align-canvas-middle",
        command: ACTION_NAME.ALIGN_CANVAS_MIDDLE,
        icon: "align_middle",
        label: "相对画布垂直居中",
      },
    ],
  },
  {
    title: "分布",
    items: [
      {
        id: "distribute-horizontal",
        command: ACTION_NAME.DISTRIBUTE_HORIZONTAL,
        icon: "distribute_horizontal",
        label: "水平分布",
      },
      {
        id: "distribute-vertical",
        command: ACTION_NAME.DISTRIBUTE_VERTICAL,
        icon: "distribute_vertical",
        label: "垂直分布",
      },
      {
        id: "distribute-horizontal-even",
        command: ACTION_NAME.DISTRIBUTE_HORIZONTAL_EVEN,
        icon: "distribute_horizontal",
        label: "水平等间距",
      },
      {
        id: "distribute-vertical-even",
        command: ACTION_NAME.DISTRIBUTE_VERTICAL_EVEN,
        icon: "distribute_vertical",
        label: "垂直等间距",
      },
    ],
  },
  {
    title: "尺寸匹配",
    items: [
      { id: "match-width", command: ACTION_NAME.MATCH_WIDTH, icon: "align_horizontal", label: "匹配宽度" },
      { id: "match-height", command: ACTION_NAME.MATCH_HEIGHT, icon: "align_vertical", label: "匹配高度" },
    ],
  },
];

