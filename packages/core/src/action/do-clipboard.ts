import type Editor from "../editor";

function selectedIds(editor: Editor) {
    return (editor.app.editor.list ?? []).map((item) => editor.renderer.getId(item));
}

function selectRendered(editor: Editor, ids: string[]) {
    const nodes = ids.flatMap((id) => {
        const node = editor.renderer.getNode(id);
        return node ? [node] : [];
    });
    if (nodes.length) editor.app.editor.select(nodes);
}

export function doCopy(editor: Editor): { success: boolean; message: string } {
    const ids = selectedIds(editor);
    if (!ids.length) return { success: false, message: "未选择元素" };
    try {
        const count = editor.documentCommands.copyElements(ids);
        return { success: true, message: `已复制 ${count} 个元素` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "复制失败" };
    }
}

export function doCut(editor: Editor): { success: boolean; message: string } {
    const ids = selectedIds(editor);
    if (!ids.length) return { success: false, message: "未选择元素" };
    try {
        const count = editor.documentCommands.cutElements(ids);
        editor.app.editor.cancel();
        return { success: true, message: `已剪切 ${count} 个元素` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "剪切失败" };
    }
}

export function doPaste(editor: Editor): { success: boolean; message: string } {
    try {
        const ids = editor.documentCommands.pasteElements();
        if (!ids.length) return { success: false, message: "剪贴板为空" };
        selectRendered(editor, ids);
        return { success: true, message: `已粘贴 ${ids.length} 个元素` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "粘贴失败" };
    }
}

export function doDuplicate(editor: Editor): { success: boolean; message: string } {
    const ids = selectedIds(editor);
    if (!ids.length) return { success: false, message: "未选择元素" };
    try {
        const copies = editor.documentCommands.duplicateElements(ids);
        selectRendered(editor, copies);
        return { success: true, message: `已复制 ${copies.length} 个元素` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "复制失败" };
    }
}

/** Repeat-duplicate the selection with an incremental offset (e.g. a row of nodes). */
export function doRepeatDuplicate(
    editor: Editor,
    count = 3,
    step = 20,
): { success: boolean; message: string } {
    const ids = selectedIds(editor);
    if (!ids.length) return { success: false, message: "未选择元素" };
    const times = Math.max(2, Math.min(20, Math.floor(count)));
    const distance = Math.max(1, Math.floor(step));
    try {
        const allCopies: string[] = [];
        let sourceIds = ids;
        for (let index = 1; index <= times; index++) {
            // Copy the previous round's copies with a fixed step so each new
            // batch lands further along, forming a row instead of overlapping.
            const copies = editor.documentCommands.duplicateElements(sourceIds, distance);
            if (!copies.length) break;
            allCopies.push(...copies);
            sourceIds = copies;
        }
        selectRendered(editor, allCopies);
        return { success: true, message: `已递增复制 ${times} 份` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "递增复制失败" };
    }
}

/** Paste clipboard content so its bounding box centers on a world-space point. */
export function doPasteAt(editor: Editor, x: number, y: number): { success: boolean; message: string } {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { success: false, message: "无效的粘贴位置" };
    }
    try {
        const ids = editor.documentCommands.pasteElements(0);
        if (!ids.length) return { success: false, message: "剪贴板为空" };

        const after = editor.document.snapshot();
        const index = new Map<string, { x: number; y: number; width: number; height: number }>();
        const collect = (nodes: typeof after.nodes, dx = 0, dy = 0) => {
            for (const node of nodes) {
                index.set(node.id, {
                    x: Number(node.data.x ?? 0) + dx,
                    y: Number(node.data.y ?? 0) + dy,
                    width: Number(node.data.width ?? 0),
                    height: Number(node.data.height ?? 0),
                });
                collect(node.children, dx + Number(node.data.x ?? 0), dy + Number(node.data.y ?? 0));
            }
        };
        collect(after.nodes);
        const boxes = ids.map((id) => index.get(id)).filter((box): box is NonNullable<typeof box> => Boolean(box));
        if (boxes.length) {
            const minX = Math.min(...boxes.map((box) => box.x));
            const minY = Math.min(...boxes.map((box) => box.y));
            const maxX = Math.max(...boxes.map((box) => box.x + box.width));
            const maxY = Math.max(...boxes.map((box) => box.y + box.height));
            editor.documentCommands.moveElements(ids, x - (minX + maxX) / 2, y - (minY + maxY) / 2);
        }
        selectRendered(editor, ids);
        return { success: true, message: `已粘贴 ${ids.length} 个元素到指定位置` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "粘贴失败" };
    }
}
