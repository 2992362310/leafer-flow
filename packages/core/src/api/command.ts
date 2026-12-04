import type Editor from "../editor";
import type { PanelId } from "./panel";

export interface CommandResult {
  success: boolean;
  message: string;
  warning?: boolean;
  refreshZoom?: boolean;
}

export interface CommandContribution<TPayload = unknown> {
  id: string;
  label: string;
  pluginId?: string;
  warning?: boolean;
  refreshZoom?: boolean;
  /** 该命令控制的面板；事件日志据此把日志条目关联回面板。 */
  panelId?: PanelId;
  match?(id: string): TPayload | null;
  run(editor: Editor, payload?: TPayload): CommandResult | Promise<CommandResult>;
}
