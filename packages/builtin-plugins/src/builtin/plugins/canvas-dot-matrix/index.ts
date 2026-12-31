import { DotMatrix } from "leafer-x-dot-matrix";
import type { EditorPluginModule } from "@leafer-flow/core/api/plugin";
import type Editor from "@leafer-flow/core/editor";

const instances = new WeakMap<Editor, DotMatrix>();

export const canvasDotMatrixPlugin: EditorPluginModule = {
  manifest: {
    id: "leafer-flow.canvas-dot-matrix",
    name: "点阵背景",
    version: "1.0.0",
    description: "可选的点阵背景辅助线（默认关闭，以保持纯墨线稿画布）。",
    category: "utility",
    capabilities: ["canvas-overlay"],
    enabledByDefault: false,
  },
  contributes: {
    canvasOverlays: ["点阵背景"],
  },
  activate(ctx) {
    // Gap steps grow with zoom-out so screen spacing stays near targetDotMatrixPixel.
    const dotMatrix = new DotMatrix(ctx.editor.app, {
      targetDotMatrixPixel: 48,
      dotMatrixGapMap: [12, 24, 48, 96, 192, 384, 768, 1536, 3072],
    });
    dotMatrix.enableDotMatrix(true);
    instances.set(ctx.editor, dotMatrix);
  },
  deactivate(ctx) {
    instances.get(ctx.editor)?.destroy();
    instances.delete(ctx.editor);
  },
};
