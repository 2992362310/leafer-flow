import type Editor from "../editor";
import { ACTION_NAME } from "../constants";
import type { AlignAction as DocumentAlignAction } from "../document/element-operations";
import { getSelectedDocumentIds } from "./do-delete";
import { worldToPagePoint } from "../utils/selection";

type AlignAction =
    | typeof ACTION_NAME.ALIGN_LEFT
    | typeof ACTION_NAME.ALIGN_CENTER
    | typeof ACTION_NAME.ALIGN_RIGHT
    | typeof ACTION_NAME.ALIGN_TOP
    | typeof ACTION_NAME.ALIGN_MIDDLE
    | typeof ACTION_NAME.ALIGN_BOTTOM
    | typeof ACTION_NAME.DISTRIBUTE_HORIZONTAL
    | typeof ACTION_NAME.DISTRIBUTE_VERTICAL
    | typeof ACTION_NAME.ALIGN_CANVAS_CENTER
    | typeof ACTION_NAME.ALIGN_CANVAS_MIDDLE
    | typeof ACTION_NAME.DISTRIBUTE_HORIZONTAL_EVEN
    | typeof ACTION_NAME.DISTRIBUTE_VERTICAL_EVEN
    | typeof ACTION_NAME.MATCH_WIDTH
    | typeof ACTION_NAME.MATCH_HEIGHT;

const ACTION_MAP: Record<AlignAction, DocumentAlignAction> = {
    [ACTION_NAME.ALIGN_LEFT]: "alignLeft",
    [ACTION_NAME.ALIGN_CENTER]: "alignCenter",
    [ACTION_NAME.ALIGN_RIGHT]: "alignRight",
    [ACTION_NAME.ALIGN_TOP]: "alignTop",
    [ACTION_NAME.ALIGN_MIDDLE]: "alignMiddle",
    [ACTION_NAME.ALIGN_BOTTOM]: "alignBottom",
    [ACTION_NAME.DISTRIBUTE_HORIZONTAL]: "distributeHorizontal",
    [ACTION_NAME.DISTRIBUTE_VERTICAL]: "distributeVertical",
    [ACTION_NAME.ALIGN_CANVAS_CENTER]: "alignCanvasCenter",
    [ACTION_NAME.ALIGN_CANVAS_MIDDLE]: "alignCanvasMiddle",
    [ACTION_NAME.DISTRIBUTE_HORIZONTAL_EVEN]: "distributeHorizontalEven",
    [ACTION_NAME.DISTRIBUTE_VERTICAL_EVEN]: "distributeVerticalEven",
    [ACTION_NAME.MATCH_WIDTH]: "matchWidth",
    [ACTION_NAME.MATCH_HEIGHT]: "matchHeight",
};

const CANVAS_ACTIONS = new Set<string>([
    ACTION_NAME.ALIGN_CANVAS_CENTER,
    ACTION_NAME.ALIGN_CANVAS_MIDDLE,
]);

export function doAlign(editor: Editor, action: AlignAction): { success: boolean; message: string } {
    const selected = editor.app.editor.list ?? [];
    const canvasOnly = CANVAS_ACTIONS.has(action);
    if (selected.length < (canvasOnly ? 1 : 2)) {
        return { success: false, message: canvasOnly ? "请选择元素" : "请至少选择两个元素" };
    }
    try {
        // Convert the visible canvas rectangle into page coordinates so
        // "relative to canvas" alignment works at any zoom/pan position.
        const bounds = editor.app.canvas.bounds;
        const from = worldToPagePoint(editor.app, { x: bounds.x, y: bounds.y });
        const to = worldToPagePoint(editor.app, { x: bounds.x + bounds.width, y: bounds.y + bounds.height });
        const canvasBounds = {
            x: from.x,
            y: from.y,
            width: to.x - from.x,
            height: to.y - from.y,
        };
        const count = editor.documentCommands.alignElements(
            getSelectedDocumentIds(editor),
            ACTION_MAP[action],
            canvasBounds,
        );
        return { success: count > 0, message: count ? "已调整选中元素" : "选中元素无需调整" };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "对齐失败" };
    }
}
