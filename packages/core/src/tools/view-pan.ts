import type { Editor, IEditorTool, TCallback } from "../types";

/** Hand / pan tool: drag anywhere to move the viewport. */
export class ViewPanTool implements IEditorTool {
  private editor: Editor | null = null;
  private active = false;
  private previousDrag: boolean | "auto" = false;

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
    const move = this.editor.app.config.move ?? (this.editor.app.config.move = {});
    this.previousDrag = (move.drag as boolean | "auto" | undefined) ?? false;
    move.drag = true;
    this.active = true;
  }

  private deactivate() {
    if (!this.editor || !this.active) return;
    const move = this.editor.app.config.move ?? (this.editor.app.config.move = {});
    move.drag = this.previousDrag;
    this.active = false;
  }
}
