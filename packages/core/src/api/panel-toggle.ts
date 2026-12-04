import type Editor from "../editor";
import type { PanelId } from "./panel";

export interface PanelRequest {
  id: PanelId;
  action: "open" | "close" | "toggle";
  detail?: unknown;
}

export function dispatchPanelToggle(editor: Editor, id: PanelId, detail?: unknown) {
  editor.panels.request(id, "toggle", detail);
}
