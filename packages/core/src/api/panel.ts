import type { Component } from "vue";

export type PanelId = string;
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
