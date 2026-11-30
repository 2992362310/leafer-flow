import type { Editor, IEditorTool, TCallback } from "../types";

/** Mouse-zoom tool: wheel zooms the viewport directly. */
export class ViewZoomTool implements IEditorTool {
  private editor: Editor | null = null;
  private active = false;
  private previousZoomMode: boolean | "mouse" = false;

  init(editor: Editor) {
    this.editor = editor;
  }

  execute(_callback: TCallback) {
    this.activate();
  }

  cancel(callback: TCallback) {
    this.deactivate();
    callback({});
  }

  private activate() {
    if (!this.editor || this.active) return;
    const wheel = this.editor.app.config.wheel ?? (this.editor.app.config.wheel = {});
    this.previousZoomMode = (wheel.zoomMode as boolean | "mouse" | undefined) ?? false;
    wheel.zoomMode = true;
    this.active = true;
  }

  private deactivate() {
    if (!this.editor || !this.active) return;
    const wheel = this.editor.app.config.wheel ?? (this.editor.app.config.wheel = {});
    wheel.zoomMode = this.previousZoomMode;
    this.active = false;
  }
}
