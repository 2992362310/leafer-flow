import type { Component } from "vue";

export type PanelId = string;

/**
 * 面板位置：浮动在画布上、停靠在右侧栏、或者完全不存在（未打开）。
 * 和「展开/收起」是两个正交维度，展开度见 `usePanelDock().isExpanded()`。
 */
export type PanelPlacement = "float" | "rail" | "closed";

/**
 * 渲染模式，由位置与展开度派生，供面板判断"当前该显示成什么样"：
 * - `float`：浮动卡片（含折叠成条的状态）
 * - `flyout`：右侧栏弹出的浮层
 * - `hidden`：当前不渲染（未打开，或只在栏里留一个图标）
 */
export type PanelMode = "float" | "flyout" | "hidden";

export interface PanelContribution {
  id: PanelId;
  label: string;
  icon?: string;
  pluginId?: string;
  component: Component;
  needsEditor?: boolean;
  order?: number;
  props?: Record<string, unknown>;
}
